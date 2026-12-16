import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { PaymentProviderContext } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { StoreTokenizeAsaasCreditCard } from "./middlewares"

/**
 * Tokenizes a card in Asaas and returns what the storefront must pass as the payment session
 * `data`.
 *
 * This deliberately calls the Payment Module directly instead of running a workflow: workflow
 * engines persist the input of their executions, and the card data must never be stored.
 */
export async function POST(
  req: AuthenticatedMedusaRequest<StoreTokenizeAsaasCreditCard>,
  res: MedusaResponse
) {
  const { cart_id, provider_id, remote_ip, ...cardData } = req.validatedBody
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: carts } = await query.graph({
    entity: "cart",
    fields: ["id", "email", "completed_at"],
    filters: { id: cart_id },
  })
  const cart = carts[0]
  if (!cart) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Cart with id '${cart_id}' was not found.`)
  }
  if (cart.completed_at) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "The cart is already completed.")
  }

  // Behind a proxy, Express reads the payer's IP from X-Forwarded-For
  const payerIp = remote_ip ?? req.ip?.replace(/^::ffff:/, "")

  const paymentMethod = await req.scope
    .resolve(Modules.PAYMENT)
    .createPaymentMethods({
      provider_id,
      data: {
        ...cardData,
        customer_email: cardData.customer_email ?? cart.email ?? undefined,
        remote_ip: payerIp,
      },
      context: await getCustomerContext(req, provider_id),
    })
    .catch((error: Error) => {
      // The Payment Module rethrows provider errors as plain errors, which would reach the
      // shopper as an unknown server error. The provider only throws messages that are safe to show.
      throw new MedusaError(MedusaError.Types.INVALID_DATA, error.message)
    })

  const token = paymentMethod.data as Record<string, string>

  res.json({
    session_data: {
      credit_card_token: token.creditCardToken,
      asaas_customer_id: token.customer,
      remote_ip: payerIp,
    },
    card: {
      brand: token.creditCardBrand,
      last4: token.creditCardNumber,
    },
  })
}

async function getCustomerContext(
  req: AuthenticatedMedusaRequest,
  providerId: string
): Promise<PaymentProviderContext> {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    return {}
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: customers } = await query.graph({
    entity: "customer",
    fields: [
      "id",
      "email",
      "company_name",
      "first_name",
      "last_name",
      "phone",
      "metadata",
      "account_holders.*",
    ],
    filters: { id: customerId },
  })
  const customer = customers[0] as
    | (PaymentProviderContext["customer"] & {
        account_holders?: (PaymentProviderContext["account_holder"] & { provider_id?: string })[]
      })
    | undefined

  return {
    customer,
    account_holder: customer?.account_holders?.find((h) => h?.provider_id === providerId),
  }
}
