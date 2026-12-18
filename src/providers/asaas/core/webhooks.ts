import crypto from "crypto"
import { Logger, ProviderWebhookPayload, WebhookActionResult } from "@medusajs/framework/types"
import { BigNumber, MedusaError, PaymentActions } from "@medusajs/framework/utils"
import { AsaasWebhookPayload } from "../types/asaas-api"
import { AsaasClient, redactSensitiveData } from "./asaas-client"
import { mapAsaasWebhookEventToAction } from "./status-mapper"

type WebhookDependencies = {
  client: AsaasClient
  webhookToken: string
  logger?: Logger
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) {
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

/** Whether the `asaas-access-token` header of a webhook (any casing) is `webhookToken`. */
export function hasValidWebhookToken(
  headers: Record<string, unknown> | undefined,
  webhookToken: string
): boolean {
  const entry = Object.entries(headers ?? {}).find(
    ([key]) => key.toLowerCase() === "asaas-access-token"
  )
  const value = Array.isArray(entry?.[1]) ? entry[1][0] : entry?.[1]
  return typeof value === "string" && constantTimeEqual(value, webhookToken)
}

/**
 * Processes incoming Asaas webhook events on `/hooks/payment/asaas_asaas`.
 *
 * Follows Asaas production webhook rules strictly:
 * - Constant-time verification of the `asaas-access-token` header
 * - Tolerant parsing (never throws on unknown/null fields or unmapped enums)
 * - Returns `NOT_SUPPORTED` for non-Medusa charges or informational events
 *
 * Medusa replies to Asaas BEFORE calling this, from an event subscriber. So errors thrown here
 * never reach Asaas: `src/api/hooks/middlewares.ts` is what replies `401` to an invalid token.
 */
export async function resolveWebhookAction(
  payload: ProviderWebhookPayload["payload"],
  { client, webhookToken, logger }: WebhookDependencies
): Promise<WebhookActionResult> {
  if (!hasValidWebhookToken(payload.headers, webhookToken)) {
    logger?.warn?.("Rejected Asaas webhook: missing or invalid asaas-access-token header.")
    throw new MedusaError(
      MedusaError.Types.UNAUTHORIZED,
      "Invalid Asaas webhook authentication token."
    )
  }

  const body = (payload.data ?? {}) as AsaasWebhookPayload
  const eventId = typeof body.id === "string" ? body.id : "unknown"
  const eventName = typeof body.event === "string" ? body.event : ""
  const payment = body.payment && typeof body.payment === "object" ? body.payment : undefined

  const sessionId =
    typeof payment?.externalReference === "string" ? payment.externalReference.trim() : ""

  // Gracefully accept (HTTP 200 / NOT_SUPPORTED) non-Medusa charges on the same Asaas account
  if (!sessionId.startsWith("payses_")) {
    logger?.info?.(
      `Ignoring Asaas webhook event=${eventName} id=${eventId}: externalReference is not a Medusa payment session.`
    )
    return { action: PaymentActions.NOT_SUPPORTED }
  }

  const action = mapAsaasWebhookEventToAction(eventName)

  if (eventName.startsWith("PAYMENT_CHARGEBACK_") || eventName === "PAYMENT_REFUND_DENIED") {
    logger?.warn?.(
      `Asaas webhook needs attention: ${JSON.stringify(
        redactSensitiveData({
          event_id: eventId,
          event: eventName,
          payment_id: payment?.id,
          session_id: sessionId,
          chargeback_status: payment?.chargeback?.status,
          chargeback_reason: payment?.chargeback?.reason,
        })
      )}`
    )
    return { action: PaymentActions.NOT_SUPPORTED }
  }

  logger?.info?.(
    `Asaas webhook event=${eventName} id=${eventId} payment=${payment?.id ?? "unknown"} session=${sessionId} -> action=${action}`
  )

  if (action === PaymentActions.NOT_SUPPORTED) {
    return { action: PaymentActions.NOT_SUPPORTED }
  }

  // Each installment has its own webhooks with its own value, but Medusa has a single payment for
  // the whole plan. `originalValue` is what was charged, without the interest of a late payment.
  const amount = payment?.installment
    ? (await client.getInstallment(payment.installment)).value
    : (payment?.originalValue ?? payment?.value ?? 0)

  return {
    action,
    data: {
      session_id: sessionId,
      amount: new BigNumber(amount),
    },
  }
}
