import {
  createStep,
  createWorkflow,
  StepResponse,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { Modules } from "@medusajs/framework/utils"
import { cancelOrderWorkflow } from "@medusajs/medusa/core-flows"

export type ExpireAsaasPaymentSessionInput = {
  session_id: string
  /** The order to cancel, if the session's cart was already completed. */
  order_id?: string
}

/**
 * Deletes an unpaid payment session along with its charge in Asaas.
 *
 * It can't be undone, so it has no compensation. It fails with code `payment_session_already_paid`
 * if the shopper paid, which also keeps the order from being canceled.
 */
export const deleteAsaasPaymentSessionStep = createStep(
  "delete-asaas-payment-session",
  async (sessionId: string, { container }) => {
    await container.resolve(Modules.PAYMENT).deletePaymentSession(sessionId)
    return new StepResponse(sessionId)
  }
)

export const expireAsaasPaymentSessionWorkflow = createWorkflow(
  "expire-asaas-payment-session",
  function (input: ExpireAsaasPaymentSessionInput) {
    const sessionId = deleteAsaasPaymentSessionStep(input.session_id)

    when({ input }, ({ input }) => !!input.order_id).then(() => {
      cancelOrderWorkflow.runAsStep({
        input: { order_id: input.order_id! },
      })
    })

    return new WorkflowResponse(sessionId)
  }
)

export default expireAsaasPaymentSessionWorkflow
