import { defineMiddlewares } from "@medusajs/framework/http"
import { asaasWebhookMiddlewares } from "./hooks/middlewares"
import { storeCreditCardMiddlewares } from "./store/asaas/credit-cards/middlewares"
import { storePaymentCollectionMiddlewares } from "./store/payment-collections/middlewares"

export default defineMiddlewares({
  routes: [
    ...storeCreditCardMiddlewares,
    ...storePaymentCollectionMiddlewares,
    ...asaasWebhookMiddlewares,
  ],
})
