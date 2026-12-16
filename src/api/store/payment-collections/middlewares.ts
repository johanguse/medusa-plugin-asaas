import {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { containsRawCardData } from "../../../providers/asaas/utils/card-data"

type PaymentSessionBody = {
  provider_id?: string
  data?: Record<string, unknown>
  client_data?: Record<string, unknown>
}

/**
 * Rejects raw card data sent to Medusa's own payment session routes.
 *
 * Medusa stores the session data in Postgres before calling the payment provider, so by the time
 * the provider could reject it, the card number and security code would already be in the database.
 */
async function rejectRawCardData(
  req: MedusaRequest<PaymentSessionBody>,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  const body = (req.body ?? {}) as PaymentSessionBody
  if (!containsRawCardData(body.data) && !containsRawCardData(body.client_data)) {
    return next()
  }

  let providerId = body.provider_id
  if (!providerId) {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data: sessions } = await query.graph({
      entity: "payment_session",
      fields: ["provider_id"],
      filters: { id: req.params.session_id },
    })
    providerId = sessions[0]?.provider_id
  }

  if (!providerId?.startsWith("pp_asaas")) {
    return next()
  }

  return next(
    new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Raw card data is not allowed in payment sessions. Tokenize the card with POST /store/asaas/credit-cards and pass the returned `session_data` instead."
    )
  )
}

export const storePaymentCollectionMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/payment-collections/:id/payment-sessions",
    method: ["POST"],
    middlewares: [rejectRawCardData],
  },
  {
    matcher: "/store/payment-collections/:id/payment-sessions/:session_id",
    method: ["POST"],
    middlewares: [rejectRawCardData],
  },
]
