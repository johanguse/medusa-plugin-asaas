import {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { constantTimeEqual } from "../../providers/asaas/core/webhooks"
import { getAsaasProviderOptions } from "../../utils/asaas-provider-options"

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
  const options = getAsaasProviderOptions(
    req.scope.resolve(ContainerRegistrationKeys.CONFIG_MODULE),
    req.params.provider
  )
  if (!options?.webhookToken) {
    // Not an Asaas provider, or one that doesn't exist, which Medusa replies to with an error
    return next()
  }

  const token = req.headers["asaas-access-token"]
  if (typeof token === "string" && constantTimeEqual(token, options.webhookToken)) {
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
