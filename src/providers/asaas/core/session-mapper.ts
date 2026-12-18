import {
  AsaasPaymentRefundItem,
  AsaasPaymentResponse,
} from "../types/asaas-api"
import { AsaasEnvironment } from "../types/options"
import { AsaasCheckoutInputData, AsaasSessionData } from "../types/session-data"

/**
 * Explicitly whitelist checkout input fields so Medusa compensation retries that pass back
 * previous `PaymentSession.data` never forward stale properties into Asaas API payloads.
 */
export function extractCheckoutInputData(raw?: Record<string, unknown>): AsaasCheckoutInputData {
  if (!raw || typeof raw !== "object") {
    return {}
  }

  const out: AsaasCheckoutInputData = {}
  if (typeof raw.session_id === "string") out.session_id = raw.session_id
  if (typeof raw.cpf_cnpj === "string") out.cpf_cnpj = raw.cpf_cnpj
  if (typeof raw.cpfCnpj === "string" && !out.cpf_cnpj) out.cpf_cnpj = raw.cpfCnpj
  if (typeof raw.customer_name === "string") out.customer_name = raw.customer_name
  if (typeof raw.customer_email === "string") out.customer_email = raw.customer_email
  if (typeof raw.customer_phone === "string") out.customer_phone = raw.customer_phone
  if (typeof raw.due_date === "string") out.due_date = raw.due_date
  if (typeof raw.description === "string") out.description = raw.description
  if (typeof raw.installment_count === "number") out.installment_count = raw.installment_count
  if (typeof raw.credit_card_token === "string") out.credit_card_token = raw.credit_card_token
  if (typeof raw.asaas_customer_id === "string" && raw.asaas_customer_id.startsWith("cus_")) {
    out.asaas_customer_id = raw.asaas_customer_id
  }
  if (typeof raw.remote_ip === "string") out.remote_ip = raw.remote_ip
  if (typeof raw.card_signature === "string") out.card_signature = raw.card_signature
  if (typeof raw.callback_success_url === "string") {
    out.callback_success_url = raw.callback_success_url
  }
  if (typeof raw.callback_auto_redirect === "boolean") {
    out.callback_auto_redirect = raw.callback_auto_redirect
  }

  return out
}

export function toChargebackData(
  chargeback: NonNullable<AsaasPaymentResponse["chargeback"]>
): NonNullable<AsaasSessionData["chargeback"]> {
  return {
    id: chargeback.id,
    status: chargeback.status,
    reason: chargeback.reason,
    dispute_status: chargeback.disputeStatus,
    deadline_to_send_dispute_documents: chargeback.deadlineToSendDisputeDocuments,
  }
}

type SessionDataSources = {
  environment: AsaasEnvironment
  existing?: Partial<AsaasSessionData>
  refunds?: AsaasPaymentRefundItem[] | null
}

export function toSessionData(
  payment: AsaasPaymentResponse,
  { environment, existing, refunds = payment.refunds }: SessionDataSources
): AsaasSessionData {
  const data: AsaasSessionData = {
    id: payment.id,
    environment,
    customer_id: payment.customer,
    billing_type: payment.billingType,
    status: payment.status,
    value: (payment.installment ? existing?.value : undefined) ?? payment.value,
    net_value: payment.netValue ?? existing?.net_value,
    due_date: payment.dueDate,
    confirmed_date: payment.confirmedDate ?? existing?.confirmed_date,
    payment_date: payment.paymentDate ?? existing?.payment_date,
    credit_date: payment.creditDate ?? existing?.credit_date,
    invoice_url: payment.invoiceUrl ?? existing?.invoice_url,
    invoice_number: payment.invoiceNumber ?? existing?.invoice_number,
    transaction_receipt_url:
      payment.transactionReceiptUrl ?? existing?.transaction_receipt_url,
    external_reference: payment.externalReference ?? existing?.external_reference ?? "",
  }

  if (existing?.expires_at) {
    data.expires_at = existing.expires_at
  }

  if (existing?.pix) {
    data.pix = existing.pix
  }

  if (payment.bankSlipUrl || existing?.boleto) {
    data.boleto = {
      ...existing?.boleto,
      bank_slip_url: payment.bankSlipUrl ?? existing?.boleto?.bank_slip_url ?? "",
      nosso_numero: payment.nossoNumero ?? existing?.boleto?.nosso_numero,
    }
  }

  if (payment.creditCard || payment.installment || existing?.credit_card) {
    data.credit_card = {
      brand: payment.creditCard?.creditCardBrand ?? existing?.credit_card?.brand,
      last4: payment.creditCard?.creditCardNumber ?? existing?.credit_card?.last4,
      installment_id: payment.installment ?? existing?.credit_card?.installment_id,
      installment_count: existing?.credit_card?.installment_count,
      installment_value: payment.installment
        ? payment.value
        : existing?.credit_card?.installment_value,
      authorized_only: existing?.credit_card?.authorized_only,
    }
  }

  if (Array.isArray(refunds)) {
    data.refunds = refunds.map((r) => ({
      value: r.value,
      status: r.status,
      description: r.description ?? undefined,
      date_created: r.dateCreated,
      effective_date: r.effectiveDate ?? undefined,
      end_to_end_identifier: r.endToEndIdentifier ?? undefined,
      transaction_receipt_url: r.transactionReceiptUrl ?? undefined,
    }))
  } else if (existing?.refunds) {
    data.refunds = existing.refunds
  }

  if (payment.chargeback) {
    data.chargeback = toChargebackData(payment.chargeback)
  } else if (existing?.chargeback) {
    data.chargeback = existing.chargeback
  }

  return data
}
