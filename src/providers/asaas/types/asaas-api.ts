/**
 * Asaas API v3 DTOs.
 *
 * Open string types are deliberately used for enums such as `status`, `billingType`,
 * `creditCardBrand`, and `chargeback.reason` so newly added or undocumented Asaas values
 * (e.g. `AUTHORIZED`, `MUNDIPAGG_CIELO`) never break runtime parsing.
 */

export type AsaasRequestBillingType =
  | "PIX"
  | "BOLETO"
  | "CREDIT_CARD"
  | "UNDEFINED"

export interface AsaasErrorItem {
  code: string
  description: string
}

export interface AsaasErrorEnvelope {
  errors?: AsaasErrorItem[]
}

export interface AsaasListResponse<T> {
  object: "list"
  hasMore: boolean
  totalCount: number
  limit: number
  offset: number
  data: T[]
}

export interface AsaasCustomerRequest {
  name: string
  cpfCnpj: string
  email?: string
  phone?: string
  mobilePhone?: string
  address?: string
  addressNumber?: string
  complement?: string
  province?: string
  postalCode?: string
  externalReference?: string
  notificationDisabled?: boolean
  observations?: string
  company?: string
}

export interface AsaasCustomerUpdateRequest {
  name?: string
  cpfCnpj?: string
  email?: string
  phone?: string
  mobilePhone?: string
  address?: string
  addressNumber?: string
  complement?: string
  province?: string
  postalCode?: string
  externalReference?: string
  notificationDisabled?: boolean
}

export interface AsaasCustomerResponse {
  object?: string
  id: string
  dateCreated?: string
  name: string
  email?: string | null
  phone?: string | null
  mobilePhone?: string | null
  address?: string | null
  addressNumber?: string | null
  complement?: string | null
  province?: string | null
  postalCode?: string | null
  cpfCnpj?: string | null
  personType?: string | null
  deleted?: boolean
  externalReference?: string | null
  notificationDisabled?: boolean
}

export interface AsaasCreditCardInput {
  holderName: string
  number: string
  expiryMonth: string
  expiryYear: string
  ccv: string
}

export interface AsaasCreditCardHolderInfoInput {
  name: string
  email: string
  cpfCnpj: string
  postalCode: string
  addressNumber: string
  addressComplement?: string
  phone: string
  mobilePhone?: string
}

export interface AsaasCreatePaymentRequest {
  customer: string
  billingType: AsaasRequestBillingType
  value?: number
  dueDate: string
  description?: string
  externalReference?: string
  installmentCount?: number
  totalValue?: number
  installmentValue?: number
  creditCardToken?: string
  authorizeOnly?: boolean
  remoteIp?: string
  callback?: {
    successUrl: string
    autoRedirect?: boolean
  }
}

export interface AsaasUpdatePaymentRequest {
  billingType?: AsaasRequestBillingType
  value?: number
  dueDate?: string
  description?: string
  externalReference?: string
}

export interface AsaasTokenizeCreditCardRequest {
  customer: string
  creditCard: AsaasCreditCardInput
  creditCardHolderInfo: AsaasCreditCardHolderInfoInput
  remoteIp: string
}

export interface AsaasTokenizeCreditCardResponse {
  creditCardNumber: string
  creditCardBrand: string
  creditCardToken: string
}

export interface AsaasPaymentRefundItem {
  dateCreated?: string
  status: string
  value: number
  description?: string | null
  endToEndIdentifier?: string | null
  effectiveDate?: string | null
  transactionReceiptUrl?: string | null
}

export interface AsaasPaymentChargeback {
  id?: string
  status?: string
  reason?: string
  disputeStatus?: string
  disputeStartDate?: string
  deadlineToSendDisputeDocuments?: string
  value?: number
}

export interface AsaasPaymentCreditCardInfo {
  creditCardNumber?: string
  creditCardBrand?: string
  creditCardToken?: string
}

export interface AsaasPaymentResponse {
  object?: string
  id: string
  dateCreated?: string
  customer: string
  subscription?: string | null
  installment?: string | null
  installmentNumber?: number | null
  value: number
  netValue?: number | null
  originalValue?: number | null
  billingType: string
  status: string
  dueDate: string
  originalDueDate?: string | null
  confirmedDate?: string | null
  paymentDate?: string | null
  clientPaymentDate?: string | null
  creditDate?: string | null
  estimatedCreditDate?: string | null
  invoiceUrl?: string | null
  invoiceNumber?: string | null
  bankSlipUrl?: string | null
  nossoNumero?: string | null
  transactionReceiptUrl?: string | null
  description?: string | null
  externalReference?: string | null
  deleted?: boolean
  creditCard?: AsaasPaymentCreditCardInfo | null
  refunds?: AsaasPaymentRefundItem[] | null
  chargeback?: AsaasPaymentChargeback | null
}

/** An installment plan. `value` is the total of the plan, `paymentValue` one installment. */
export interface AsaasInstallmentResponse {
  object?: string
  id: string
  value: number
  netValue?: number | null
  paymentValue?: number | null
  installmentCount?: number | null
  billingType?: string
  deleted?: boolean
  refunds?: AsaasPaymentRefundItem[] | null
}

export interface AsaasRefundBankSlipResponse {
  requestUrl: string
}

export interface AsaasPaymentStatusResponse {
  status: string
}

export interface AsaasPixQrCodeResponse {
  encodedImage: string
  payload: string
  expirationDate: string
}

export interface AsaasIdentificationFieldResponse {
  identificationField: string
  nossoNumero?: string
  barCode?: string
}

export interface AsaasRefundPaymentRequest {
  value?: number
  description?: string
}

export interface AsaasDeleteResponse {
  deleted: boolean
  id: string
}

export interface AsaasWebhookPayload {
  id?: string
  event?: string
  dateCreated?: string
  account?: {
    id?: string | null
    ownerId?: string | null
  } | null
  payment?: Partial<AsaasPaymentResponse> | null
  [key: string]: unknown
}
