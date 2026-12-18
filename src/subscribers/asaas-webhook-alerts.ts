import { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ProviderWebhookPayload, UpdatePaymentDTO } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  Modules,
  PaymentWebhookEvents,
} from "@medusajs/framework/utils"
import { reportAttention } from "../providers/asaas/core/attention"
import { toChargebackData } from "../providers/asaas/core/session-mapper"
import { hasValidWebhookToken } from "../providers/asaas/core/webhooks"
import { AsaasWebhookPayload } from "../providers/asaas/types/asaas-api"
import { getAsaasProviderOptions } from "../utils/asaas-provider-options"

type WebhookReceived = { provider: string; payload: ProviderWebhookPayload["payload"] }

type Session = {
  id: string
  payment_collection_id: string
  payment?: { id: string; data?: Record<string, unknown> | null } | null
}

/**
 * Reports chargebacks and refused refunds, which Medusa has no payment action for, and stores the
 * chargeback in the payment so the Admin widget shows it.
 */
export default async function asaasWebhookAlertsHandler({
  event,
  container,
}: SubscriberArgs<WebhookReceived>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const { provider, payload } = event.data

  const options = getAsaasProviderOptions(
    container.resolve(ContainerRegistrationKeys.CONFIG_MODULE),
    provider
  )
  // The webhook middleware already rejected invalid tokens, but this runs on any emitted event
  if (!options?.webhookToken || !hasValidWebhookToken(payload?.headers, options.webhookToken)) {
    return
  }

  const body = (payload.data ?? {}) as AsaasWebhookPayload
  const eventName = typeof body.event === "string" ? body.event : ""
  const isChargeback = eventName.startsWith("PAYMENT_CHARGEBACK_")
  const charge = body.payment && typeof body.payment === "object" ? body.payment : undefined
  const sessionId = charge?.externalReference?.trim() ?? ""
  if ((!isChargeback && eventName !== "PAYMENT_REFUND_DENIED") || !sessionId.startsWith("payses_")) {
    return
  }

  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data: sessions } = await query.graph({
      entity: "payment_session",
      fields: ["id", "payment_collection_id", "payment.id", "payment.data"],
      filters: { id: sessionId },
    })
    const session = sessions[0] as unknown as Session | undefined

    const { data: links } = session
      ? await query.graph({
          entity: "order_payment_collection",
          fields: ["order.id"],
          filters: { payment_collection_id: session.payment_collection_id },
        })
      : { data: [] }
    const orderId = (links[0]?.order as { id?: string } | undefined)?.id

    if (isChargeback && charge?.chargeback && session?.payment) {
      await container.resolve(Modules.PAYMENT).updatePayment({
        id: session.payment.id,
        data: { ...session.payment.data, chargeback: toChargebackData(charge.chargeback) },
      } as UpdatePaymentDTO)
    }

    const subject = `Asaas charge '${charge?.id}'${orderId ? ` of order '${orderId}'` : ""}`
    const deadline = charge?.chargeback?.deadlineToSendDisputeDocuments
    await reportAttention(
      { logger, eventBus: container.resolve(Modules.EVENT_BUS) },
      {
        key: `asaas:webhook:${body.id ?? `${eventName}:${charge?.id}`}`,
        title: isChargeback ? "Asaas chargeback" : "Asaas refused a refund",
        description: isChargeback
          ? `${subject} has a chargeback (${eventName}, reason: ${charge?.chargeback?.reason ?? "not informed"}).${deadline ? ` Send the dispute documents in the Asaas dashboard by ${deadline}.` : ""}`
          : `Asaas refused to refund ${subject}. Check the reason in the Asaas dashboard and refund the shopper another way.`,
        order_id: orderId,
        payment_session_id: sessionId,
        asaas_payment_id: charge?.id,
      }
    )
  } catch (error) {
    logger.error(`Could not report Asaas webhook '${eventName}' for '${sessionId}': ${error}`)
  }
}

export const config: SubscriberConfig = {
  event: PaymentWebhookEvents.WebhookReceived,
}
