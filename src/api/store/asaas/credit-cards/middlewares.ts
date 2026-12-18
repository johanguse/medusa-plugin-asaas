import { MiddlewareRoute, validateAndTransformBody } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"

export const StoreTokenizeAsaasCreditCard = z.strictObject({
  /** An open cart, so the route can't be used on its own to test stolen cards. */
  cart_id: z.string(),
  provider_id: z
    .string()
    .startsWith("pp_asaas-credit-card")
    .default("pp_asaas-credit-card_asaas"),
  cpf_cnpj: z.string().optional(),
  customer_name: z.string().optional(),
  customer_email: z.string().optional(),
  customer_phone: z.string().optional(),
  /**
   * Only for storefronts that call this from their server, with the provider's `remoteIpSecret`
   * in the `x-asaas-remote-ip-secret` header. Defaults to the IP of the request.
   */
  remote_ip: z.string().optional(),
  credit_card: z.strictObject({
    holderName: z.string().min(1),
    number: z.string().min(13),
    expiryMonth: z.string().min(1).max(2),
    expiryYear: z.string().length(4),
    ccv: z.string().min(3).max(4),
  }),
  credit_card_holder_info: z.strictObject({
    name: z.string().min(1),
    email: z.string().min(1),
    cpfCnpj: z.string().min(1),
    postalCode: z.string().min(1),
    addressNumber: z.string().min(1),
    addressComplement: z.string().optional(),
    phone: z.string().min(1),
    mobilePhone: z.string().optional(),
  }),
})

export type StoreTokenizeAsaasCreditCard = z.infer<typeof StoreTokenizeAsaasCreditCard>

export const storeCreditCardMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/asaas/credit-cards",
    method: ["POST"],
    middlewares: [validateAndTransformBody(StoreTokenizeAsaasCreditCard)],
  },
]
