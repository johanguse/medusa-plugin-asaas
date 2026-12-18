import {
  AsaasCreditCardHolderInfoInput,
  AsaasCreditCardInput,
} from "./asaas-api"
import { AsaasEnvironment } from "./options"

/**
 * Sanitized provider payload persisted in Medusa `PaymentSession.data` and `Payment.data`.
 * NEVER store raw card PAN (`number`), CVV (`ccv`), or full `creditCardHolderInfo` here.
 *
 * Medusa deep-merges this into the stored data, so a field is only cleared by setting it to `null`.
 */
export interface AsaasSessionData {
  id: string | null
  environment: AsaasEnvironment
  customer_id: string | null
  billing_type: string
  status: string
  value: number
  net_value?: number
  due_date: string
  confirmed_date?: string
  payment_date?: string
  credit_date?: string
  invoice_url?: string
  invoice_number?: string
  transaction_receipt_url?: string
  external_reference: string
  expires_at?: string
  pix?: {
    encoded_image: string
    payload: string
    expiration_date: string
  }
  boleto?: {
    bank_slip_url: string
    identification_field?: string
    nosso_numero?: string
    bar_code?: string
    refund_request_url?: string
  }
  credit_card?: {
    brand?: string
    last4?: string
    installment_id?: string
    installment_count?: number
    installment_value?: number
    authorized_only?: boolean
  }
  credit_card_token?: string | null
  asaas_customer_id?: string | null
  remote_ip?: string | null
  card_signature?: string | null
  refunds?: Array<{
    value: number
    status: string
    description?: string
    date_created?: string
    effective_date?: string
    end_to_end_identifier?: string
    transaction_receipt_url?: string
  }>
  chargeback?: {
    id?: string
    status?: string
    reason?: string
    dispute_status?: string
    deadline_to_send_dispute_documents?: string
  }
  [key: string]: unknown
}

/**
 * Whitelisted input fields accepted in `initiatePayment` / `updatePayment` / `authorizePayment`.
 * Explicitly extracted so Medusa workflow compensation retries that re-pass previous
 * `PaymentSession.data` never leak stale properties into Asaas API requests.
 */
export interface AsaasCheckoutInputData {
  session_id?: string
  cpf_cnpj?: string
  customer_name?: string
  customer_email?: string
  customer_phone?: string
  due_date?: string
  description?: string
  installment_count?: number
  credit_card_token?: string
  asaas_customer_id?: string
  remote_ip?: string
  /** Signs the card token, customer, and IP together. See `utils/card-session.ts`. */
  card_signature?: string
  callback_success_url?: string
  callback_auto_redirect?: boolean
}

/**
 * Input of `savePaymentMethod`, the only place that handles raw card data. It goes straight to
 * Asaas to be tokenized and is never stored, logged, or sent through a workflow.
 */
export interface AsaasCardTokenizationInput extends AsaasCheckoutInputData {
  credit_card: AsaasCreditCardInput
  credit_card_holder_info: AsaasCreditCardHolderInfoInput
}
