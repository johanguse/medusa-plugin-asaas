import { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  Modules,
  OrderStatus,
  PaymentActions,
  PaymentSessionStatus,
} from "@medusajs/framework/utils"
import { processPaymentWorkflow } from "@medusajs/medusa/core-flows"
import { reportAttention } from "../providers/asaas/core/attention"
import { PAYMENT_SESSION_ALREADY_PAID } from "../providers/asaas/core/charges"
import { AsaasSessionData } from "../providers/asaas/types/session-data"
import { getAsaasProviderOptions } from "../utils/asaas-provider-options"
import { expireAsaasPaymentSessionWorkflow } from "../workflows/expire-asaas-payment-session"

const PAGE_SIZE = 200

type Session = {
  id: string
  amount: number
  payment_collection_id: string
  data?: Partial<AsaasSessionData>
}

/**
 * Expires unpaid PIX, Boleto, and Hosted Invoice payments: deletes the charge in Asaas and
 * cancels the order, releasing its inventory.
 *
 * It's a job rather than a reaction to the `PAYMENT_OVERDUE` webhook because an overdue charge can
 * still be paid (PIX QR codes last 12 months), and Boletos paid on the due date can take days to
 * be confirmed. `data.expires_at` is only set when the provider's `expireUnpaidPayments` is on.
 */
export default async function expireAsaasPaymentsJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const eventBus = container.resolve(Modules.EVENT_BUS)

  for (const session of await listExpiredSessions(container)) {
    try {
      await expireSession(container, session)
    } catch (error) {
      // Retried on every run, but only notified once
      await reportAttention(
        { logger, eventBus },
        {
          key: `asaas:expire-failed:${session.id}`,
          title: "Unpaid Asaas payment not expired",
          description: `Asaas payment session '${session.id}' expired, but its charge couldn't be deleted or its order canceled (${error}). It will be retried every 5 minutes. Until then the shopper can still pay it.`,
          payment_session_id: session.id,
          asaas_payment_id: session.data?.id ?? undefined,
        }
      )
    }
  }
}

async function listExpiredSessions(container: MedusaContainer): Promise<Session[]> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const configModule = container.resolve(ContainerRegistrationKeys.CONFIG_MODULE)

  const providers = await container.resolve(Modules.PAYMENT).listPaymentProviders({})
  const providerIds = providers
    .map(({ id }) => id)
    // Cards are only charged when the cart is completed, so they leave nothing open in Asaas
    .filter((id) => id.startsWith("pp_asaas") && !id.startsWith("pp_asaas-credit-card"))
    // Their sessions never get an `expires_at`, and would be read on every run for nothing
    .filter((id) => getAsaasProviderOptions(configModule, id)?.expireUnpaidPayments !== false)
  if (!providerIds.length) {
    return []
  }

  const expired: Session[] = []
  for (let skip = 0; ; skip += PAGE_SIZE) {
    const { data } = await query.graph({
      entity: "payment_session",
      fields: ["id", "amount", "payment_collection_id", "data"],
      filters: {
        provider_id: providerIds,
        status: [
          PaymentSessionStatus.PENDING,
          PaymentSessionStatus.PENDING_AUTHORIZATION,
          PaymentSessionStatus.ERROR,
        ],
      },
      pagination: { take: PAGE_SIZE, skip, order: { created_at: "ASC" } },
    })
    const sessions = data as unknown as Session[]

    expired.push(
      ...sessions.filter(
        ({ data }) => data?.expires_at && new Date(data.expires_at).getTime() <= Date.now()
      )
    )
    if (sessions.length < PAGE_SIZE) {
      return expired
    }
  }
}

async function expireSession(container: MedusaContainer, session: Session): Promise<void> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data: links } = await query.graph({
    entity: "order_payment_collection",
    fields: ["order.id", "order.status", "order.fulfillments.id", "order.fulfillments.canceled_at"],
    filters: { payment_collection_id: session.payment_collection_id },
  })
  const order = links[0]?.order as
    | { id: string; status: string; fulfillments?: { canceled_at: Date | null }[] }
    | undefined

  // The merchant chose to go ahead with the order without the payment, so keep the charge payable
  const isFulfilled = order?.fulfillments?.some((f) => !f.canceled_at)
  if (isFulfilled || order?.status === OrderStatus.COMPLETED) {
    return
  }

  const orderId = order && order.status !== OrderStatus.CANCELED ? order.id : undefined
  try {
    await expireAsaasPaymentSessionWorkflow(container).run({
      input: { session_id: session.id, order_id: orderId },
    })
    logger.info(
      `Expired unpaid Asaas payment session '${session.id}'${orderId ? ` and canceled order '${orderId}'` : ""}.`
    )
  } catch (error) {
    if ((error as { code?: string }).code !== PAYMENT_SESSION_ALREADY_PAID) {
      throw error
    }
    // The shopper paid but the webhook never arrived or failed: process the payment now
    logger.warn(`Asaas payment session '${session.id}' was paid without a processed webhook.`)
    await processPaymentWorkflow(container).run({
      input: {
        action: PaymentActions.SUCCESSFUL,
        data: { session_id: session.id, amount: session.amount },
      },
    })
  }
}

export const config = {
  name: "expire-asaas-payments",
  schedule: "*/5 * * * *",
}
