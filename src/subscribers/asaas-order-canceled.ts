import { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys, Modules, OrderWorkflowEvents } from "@medusajs/framework/utils"
import { reportAttention } from "../providers/asaas/core/attention"
import { expireAsaasPaymentSessionWorkflow } from "../workflows/expire-asaas-payment-session"

type PaymentCollection = {
  payment_sessions?: { id: string; provider_id: string; payment?: { id: string } | null }[]
}

/**
 * Deletes the unpaid Asaas charge of a canceled order, so the shopper can't pay for it anymore.
 *
 * When canceling an order, Medusa only cancels its payments, and an order waiting for a PIX,
 * Boleto, or Hosted Invoice only has a payment session until it's paid.
 */
export default async function asaasOrderCanceledHandler({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data: orders } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "payment_collections.payment_sessions.id",
      "payment_collections.payment_sessions.provider_id",
      "payment_collections.payment_sessions.payment.id",
    ],
    filters: { id: event.data.id },
  })

  const collections = (orders[0]?.payment_collections ?? []) as PaymentCollection[]
  const sessions = collections.flatMap((collection) => collection.payment_sessions ?? [])

  for (const session of sessions) {
    if (!session.provider_id.startsWith("pp_asaas") || session.payment) {
      continue
    }
    try {
      await expireAsaasPaymentSessionWorkflow(container).run({ input: { session_id: session.id } })
    } catch (error) {
      await reportAttention(
        { logger, eventBus: container.resolve(Modules.EVENT_BUS) },
        {
          key: `asaas:delete-failed:${session.id}`,
          title: "Asaas charge of a canceled order not deleted",
          description: `The Asaas charge of canceled order '${event.data.id}' couldn't be deleted, so the shopper may still pay it (${error}). Check in the Asaas dashboard whether it was paid and needs a refund.`,
          order_id: event.data.id,
          payment_session_id: session.id,
        }
      )
    }
  }
}

export const config: SubscriberConfig = {
  event: OrderWorkflowEvents.CANCELED,
}
