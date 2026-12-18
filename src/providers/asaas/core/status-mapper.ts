import { PaymentSessionStatus } from "@medusajs/framework/types"
import { PaymentActions } from "@medusajs/framework/utils"

/** Whether Asaas has the shopper's money, available or not. */
export function isPaidStatus(asaasStatus?: string | null): boolean {
  return ["CONFIRMED", "RECEIVED", "RECEIVED_IN_CASH"].includes((asaasStatus ?? "").toUpperCase())
}

/**
 * Maps Asaas payment status strings (treated as an open string set) to Medusa `PaymentSessionStatus`.
 * Note: Asaas's `AUTHORIZED` status is absent from its OpenAPI enum but returned on `authorizeOnly: true`.
 */
export function mapAsaasStatusToMedusa(asaasStatus?: string | null): PaymentSessionStatus {
  switch ((asaasStatus ?? "").toUpperCase()) {
    case "AUTHORIZED":
      return "authorized"
    case "CONFIRMED":
    case "RECEIVED":
    case "RECEIVED_IN_CASH":
      return "captured"
    case "DELETED":
    case "REFUNDED":
    case "REFUND_REQUESTED":
    case "REFUND_IN_PROGRESS":
    case "CHARGEBACK_REQUESTED":
    case "CHARGEBACK_DISPUTE":
      return "canceled"
    // An overdue charge can still be paid. The expiry job decides when to stop waiting.
    case "OVERDUE":
    case "PENDING":
    case "AWAITING_RISK_ANALYSIS":
    case "DUNNING_REQUESTED":
    case "DUNNING_RECEIVED":
    case "AWAITING_CHARGEBACK_REVERSAL":
    default:
      return "pending"
  }
}

/**
 * Maps Asaas webhook event names to Medusa `PaymentActions`.
 *
 * Credit Card payments trigger `PAYMENT_CONFIRMED` immediately (D+0) and `PAYMENT_RECEIVED`
 * roughly 32 days later (D+32). PIX triggers `PAYMENT_RECEIVED` immediately. Both map to
 * `PaymentActions.SUCCESSFUL` (`captured`) so orders are fulfilled idempotently on whichever
 * event arrives first.
 */
export function mapAsaasWebhookEventToAction(event?: string | null): PaymentActions {
  switch ((event ?? "").toUpperCase()) {
    case "PAYMENT_AUTHORIZED":
      return PaymentActions.AUTHORIZED
    case "PAYMENT_CONFIRMED":
    case "PAYMENT_RECEIVED":
      return PaymentActions.SUCCESSFUL
    case "PAYMENT_CREDIT_CARD_CAPTURE_REFUSED":
    case "PAYMENT_REPROVED_BY_RISK_ANALYSIS":
      return PaymentActions.FAILED
    case "PAYMENT_DELETED":
      return PaymentActions.CANCELED
    default:
      return PaymentActions.NOT_SUPPORTED
  }
}
