export type AsaasEnvironment = "sandbox" | "production"

export interface AsaasOptions {
  /**
   * Asaas API key (`$aact_hmlg_...` for sandbox, `$aact_prod_...` for production).
   * Must match the configured `environment`. Never log or expose client-side.
   */
  apiKey: string

  /**
   * Target Asaas environment. Defaults to `"sandbox"`.
   * Sandbox (`https://api-sandbox.asaas.com/v3`) and Production (`https://api.asaas.com/v3`)
   * are completely isolated accounts, keys, and webhooks.
   */
  environment?: AsaasEnvironment

  /**
   * Shared secret configured in Asaas Webhooks and sent in the `asaas-access-token` header.
   * Must be 32–255 characters, contain no whitespace, and must NOT equal `apiKey`.
   */
  webhookToken: string

  /**
   * Application User-Agent header (`<AppName>/<semver>`).
   * Mandatory for Asaas root accounts created on/after 2024-06-13.
   */
  userAgent?: string

  /**
   * Credit Card only:
   * - `true` (default): immediate capture (`authorizeOnly: false`)
   * - `false`: pre-authorization (`authorizeOnly: true`), later captured via `capturePayment`
   */
  capture?: boolean

  /**
   * PIX / Boleto / Hosted Invoice behavior when the cart is completed before the payment:
   * - `true` (default): places the order with its payment in `pending_authorization`. Nothing is
   *   authorized or captured until Asaas confirms the payment via webhook.
   * - `false`: the cart can't be completed until Asaas confirms the payment via webhook.
   */
  asyncOrderPlacement?: boolean

  /**
   * Number of days until Boleto dueDate (0..90). Defaults to `3`.
   */
  boletoDueDays?: number

  /**
   * PIX expiration window in seconds (>= 60). Defaults to `3600` (1 hour).
   * Asaas QR codes stay payable for 12 months after the due date, so the window is enforced by
   * deleting the charge (see `expireUnpaidPayments`), up to 5 minutes after it ends.
   */
  pixExpirationSeconds?: number

  /**
   * Whether to delete unpaid PIX, Boleto, and Hosted Invoice charges once they expire, and cancel
   * the order if it was already placed (releasing its inventory). Defaults to `true`.
   */
  expireUnpaidPayments?: boolean

  /**
   * Days after the due date before an unpaid Boleto or Hosted Invoice expires (0..30).
   * Banks can take a few business days to report a Boleto paid on its due date. Defaults to `4`.
   */
  unpaidGraceDays?: number

  /**
   * Maximum allowed credit card installments (1..21).
   * Asaas allows up to 21x for Visa/Mastercard and 12x for other brands. Defaults to `12`.
   */
  maxInstallments?: number

  /**
   * Minimum value per installment in BRL (>= 5). Defaults to `5`.
   */
  minInstallmentValue?: number

  /**
   * Timeout in ms for GET, PIX, Boleto, and Customer calls (5000..60000). Defaults to `15000`.
   */
  defaultTimeoutMs?: number

  /**
   * Timeout in ms for Credit Card operations (`>= 60000` enforced per Asaas guidelines).
   * Defaults to `60000`.
   */
  cardTimeoutMs?: number

  /**
   * Passed on Asaas customer creation to disable Asaas's own email/SMS notifications
   * when your Medusa store handles transactional notifications. Defaults to `false`.
   */
  notificationDisabled?: boolean

  /**
   * Lets a storefront that tokenizes cards from its server (e.g. a Next.js server action) pass
   * the shopper's IP in `remote_ip`, by sending this secret in the `x-asaas-remote-ip-secret`
   * header. Without it, `POST /store/asaas/credit-cards` uses the IP of the request, so a bot
   * can't choose the IP Asaas uses for its fraud analysis. 32-255 characters, no whitespace.
   */
  remoteIpSecret?: string
}

export interface ResolvedAsaasOptions {
  apiKey: string
  environment: AsaasEnvironment
  baseUrl: string
  webhookToken: string
  userAgent: string
  capture: boolean
  asyncOrderPlacement: boolean
  boletoDueDays: number
  pixExpirationSeconds: number
  expireUnpaidPayments: boolean
  unpaidGraceDays: number
  maxInstallments: number
  minInstallmentValue: number
  defaultTimeoutMs: number
  cardTimeoutMs: number
  notificationDisabled: boolean
}

export const ASAAS_BASE_URLS: Record<AsaasEnvironment, string> = {
  sandbox: "https://api-sandbox.asaas.com/v3",
  production: "https://api.asaas.com/v3",
}
