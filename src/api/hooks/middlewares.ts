import {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { constantTimeEqual } from "../../providers/asaas/core/webhooks"

type PaymentProviderConfig = { id?: string; options?: { webhookToken?: unknown } }

/**
 * Replies `401` to Asaas webhooks with an invalid `asaas-access-token`.
 *
 * Medusa replies `200` to webhooks before the provider verifies them. Without this, a token that
 * doesn't match would make Asaas consider every event delivered, and all of them would be lost.
 * With a `401`, Asaas keeps the events, pauses the webhook, and emails the account owner.
 */
async function verifyAsaasWebhookToken(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const provider = req.params.provider.replace(/^pp_/, "")
  if (!/^asaas[-_]/.test(provider)) {
    return next()
  }

  const { modules } = req.scope.resolve(ContainerRegistrationKeys.CONFIG_MODULE)
  const paymentModule = modules?.[Modules.PAYMENT] as
    | { options?: { providers?: PaymentProviderConfig[] } }
    | undefined
  const config = paymentModule?.options?.providers?.find(
    ({ id, options }) => id && provider.endsWith(`_${id}`) && options?.webhookToken
  )
  if (!config) {
    // Medusa replies with an error when the provider doesn't exist
    return next()
  }

  const token = req.headers["asaas-access-token"]
  if (typeof token === "string" && constantTimeEqual(token, String(config.options?.webhookToken))) {
    return next()
  }

  req.scope
    .resolve(ContainerRegistrationKeys.LOGGER)
    .warn("Rejected an Asaas webhook: missing or invalid asaas-access-token header.")
  return res.status(401).json({ message: "Invalid Asaas webhook token" })
}

export const asaasWebhookMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/hooks/payment/:provider",
    method: ["POST"],
    middlewares: [verifyAsaasWebhookToken],
  },
]
