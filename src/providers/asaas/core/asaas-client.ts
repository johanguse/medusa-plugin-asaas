import {
  AsaasCreatePaymentRequest,
  AsaasCustomerRequest,
  AsaasCustomerResponse,
  AsaasCustomerUpdateRequest,
  AsaasDeleteResponse,
  AsaasErrorEnvelope,
  AsaasErrorItem,
  AsaasIdentificationFieldResponse,
  AsaasInstallmentResponse,
  AsaasListResponse,
  AsaasPaymentResponse,
  AsaasPaymentStatusResponse,
  AsaasPixQrCodeResponse,
  AsaasRefundBankSlipResponse,
  AsaasRefundPaymentRequest,
  AsaasTokenizeCreditCardRequest,
  AsaasTokenizeCreditCardResponse,
  AsaasUpdatePaymentRequest,
} from "../types/asaas-api"
import { maskCpfCnpj } from "../utils/cpf-cnpj"

export interface AsaasLogger {
  info?(message: string): void
  warn?(message: string): void
  error?(message: string): void
  debug?(message: string): void
}

export interface AsaasClientConfig {
  apiKey: string
  baseUrl: string
  userAgent: string
  defaultTimeoutMs: number
  cardTimeoutMs: number
  maxConcurrentGets?: number
  maxGetRetries?: number
  logger?: AsaasLogger
  fetchImpl?: typeof fetch
}

export class AsaasApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly errors: AsaasErrorItem[],
    public readonly rateLimitResetSeconds?: number
  ) {
    super(errors[0]?.description ?? `Asaas API request failed with HTTP ${status}`)
    this.name = "AsaasApiError"
  }

  get code(): string | undefined {
    return this.errors[0]?.code
  }
}

/**
 * Longest a request may sleep between GET retries. `RateLimit-Reset` can be minutes or hours away
 * (Asaas also enforces a 12h quota), and checkout calls run while Medusa holds the cart lock.
 */
const MAX_RETRY_WAIT_MS = 5_000

/**
 * Raised when a financial POST/PUT request fails with a timeout, network, or server (5xx) error.
 * In Asaas (no `Idempotency-Key` header), a timeout does NOT guarantee the charge was
 * not created — callers must reconcile via `externalReference` or `GET /v3/payments/{id}/status`
 * before attempting a retry.
 */
export class AsaasUnknownOutcomeError extends Error {
  constructor(
    public readonly operation: string,
    public readonly causeError: unknown
  ) {
    super(
      `Asaas unknown outcome for ${operation}: timeout, network, or server error. Reconcile before retrying.`
    )
    this.name = "AsaasUnknownOutcomeError"
  }
}

const SENSITIVE_KEYS = new Set([
  "access_token",
  "asaas-access-token",
  "apikey",
  "api_key",
  "webhooktoken",
  "webhook_token",
  "authtoken",
  "creditcard",
  "credit_card",
  "creditcardholderinfo",
  "credit_card_holder_info",
  "number",
  "ccv",
  "cvv",
  "holdername",
  "holder_name",
])

const TAX_ID_KEYS = new Set(["cpfcnpj", "cpf_cnpj", "tax_id"])

export function redactSensitiveData<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item)) as T
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = k.toLowerCase()
      if (SENSITIVE_KEYS.has(normalizedKey)) {
        out[k] = "[REDACTED]"
      } else if (TAX_ID_KEYS.has(normalizedKey) && typeof v === "string") {
        out[k] = maskCpfCnpj(v)
      } else {
        out[k] = redactSensitiveData(v)
      }
    }
    return out as T
  }
  return value
}

class ConcurrencySemaphore {
  private active = 0
  private readonly queue: Array<() => void> = []

  constructor(private readonly maxConcurrent: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve))
    }
    this.active += 1
    try {
      return await fn()
    } finally {
      this.active -= 1
      const next = this.queue.shift()
      if (next) {
        next()
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseRateLimitReset(headers: Headers): number | undefined {
  const raw = headers.get("RateLimit-Reset") ?? headers.get("ratelimit-reset")
  if (!raw) {
    return undefined
  }
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

async function safeParseJson(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text) {
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

type HttpMethod = "GET" | "POST" | "PUT" | "DELETE"

/** Limits for a single call, for callers that must finish within a deadline. */
export interface AsaasRequestLimits {
  /** Lowers the call's timeout, never raises it. */
  maxTimeoutMs?: number
  /** Overrides the number of attempts of a GET. */
  maxAttempts?: number
}

interface InternalRequestOptions extends AsaasRequestLimits {
  body?: unknown
  timeoutMs?: number
  retryable?: boolean
}

export class AsaasClient {
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly userAgent: string
  private readonly defaultTimeoutMs: number
  private readonly cardTimeoutMs: number
  private readonly maxGetRetries: number
  private readonly getSemaphore: ConcurrencySemaphore
  private readonly logger?: AsaasLogger
  private readonly fetchImpl: typeof fetch

  constructor(config: AsaasClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "")
    this.apiKey = config.apiKey
    this.userAgent = config.userAgent
    this.defaultTimeoutMs = config.defaultTimeoutMs
    this.cardTimeoutMs = Math.max(config.cardTimeoutMs, 60_000)
    this.maxGetRetries = config.maxGetRetries ?? 3
    // Cap well below Asaas's 50 concurrent GET limit
    this.getSemaphore = new ConcurrencySemaphore(config.maxConcurrentGets ?? 20)
    this.logger = config.logger
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch
  }

  private async request<T>(
    method: HttpMethod,
    path: string,
    options: InternalRequestOptions = {}
  ): Promise<T> {
    const isGet = method === "GET"
    const execute = () => this.executeRequest<T>(method, path, options)
    return isGet ? this.getSemaphore.run(execute) : execute()
  }

  private async executeRequest<T>(
    method: HttpMethod,
    path: string,
    options: InternalRequestOptions
  ): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`
    const timeoutMs = Math.min(
      options.timeoutMs ?? this.defaultTimeoutMs,
      options.maxTimeoutMs ?? Infinity
    )
    const canRetry = method === "GET" && (options.retryable ?? true)
    const maxAttempts = canRetry ? (options.maxAttempts ?? this.maxGetRetries) : 1

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // CRITICAL: Never send a body or Content-Type on GET/DELETE (Asaas returns 403 on GET with body)
      const headers: Record<string, string> = {
        access_token: this.apiKey,
        "User-Agent": this.userAgent,
      }

      const init: RequestInit = {
        method,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      }

      if ((method === "POST" || method === "PUT") && options.body !== undefined) {
        headers["Content-Type"] = "application/json"
        init.body = JSON.stringify(options.body)
      }

      let res: Response
      try {
        res = await this.fetchImpl(url, init)
      } catch (err) {
        if (canRetry && attempt < maxAttempts) {
          const backoffMs = 300 * 2 ** (attempt - 1) + Math.floor(Math.random() * 200)
          this.logger?.warn?.(
            `Asaas GET ${path} network error (attempt ${attempt}/${maxAttempts}), retrying in ${backoffMs}ms`
          )
          await sleep(backoffMs)
          continue
        }
        if (method === "POST" || method === "PUT") {
          throw new AsaasUnknownOutcomeError(`${method} ${path}`, err)
        }
        throw err
      }

      if (res.ok) {
        if (res.status === 204) {
          return undefined as T
        }
        const parsed = await safeParseJson(res)
        return parsed as T
      }

      const parsedErrorBody = (await safeParseJson(res)) as AsaasErrorEnvelope | undefined
      const errors = Array.isArray(parsedErrorBody?.errors) ? parsedErrorBody.errors : []
      const rateLimitReset = parseRateLimitReset(res.headers)

      const isTransientStatus =
        res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504

      if (canRetry && isTransientStatus && attempt < maxAttempts) {
        const expBackoffMs = 1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 500)
        const waitMs =
          res.status === 429 && rateLimitReset !== undefined
            ? Math.max(rateLimitReset * 1000, expBackoffMs)
            : expBackoffMs

        // Fail fast instead of retrying before the limit resets or blocking the shopper's request
        if (waitMs <= MAX_RETRY_WAIT_MS) {
          this.logger?.warn?.(
            `Asaas GET ${path} returned HTTP ${res.status} (attempt ${attempt}/${maxAttempts}), waiting ${waitMs}ms`
          )
          await sleep(waitMs)
          continue
        }
      }

      this.logger?.error?.(
        `Asaas ${method} ${path} failed with HTTP ${res.status}: ${JSON.stringify(
          redactSensitiveData({ errors })
        )}`
      )
      const apiError = new AsaasApiError(res.status, errors, rateLimitReset)
      // A server error on a write is as inconclusive as a timeout
      if (res.status >= 500 && (method === "POST" || method === "PUT")) {
        throw new AsaasUnknownOutcomeError(`${method} ${path}`, apiError)
      }
      throw apiError
    }

    throw new AsaasApiError(500, [
      { code: "exhausted_retries", description: `Exhausted retries for ${method} ${path}` },
    ])
  }

  // --- Customers ---

  async listCustomers(params: {
    cpfCnpj?: string
    externalReference?: string
    email?: string
    limit?: number
    offset?: number
  }): Promise<AsaasListResponse<AsaasCustomerResponse>> {
    const qs = new URLSearchParams()
    if (params.cpfCnpj) qs.set("cpfCnpj", params.cpfCnpj)
    if (params.externalReference) qs.set("externalReference", params.externalReference)
    if (params.email) qs.set("email", params.email)
    if (params.limit !== undefined) qs.set("limit", String(Math.min(params.limit, 100)))
    if (params.offset !== undefined) qs.set("offset", String(params.offset))
    const suffix = qs.toString() ? `?${qs.toString()}` : ""
    return this.request<AsaasListResponse<AsaasCustomerResponse>>("GET", `/customers${suffix}`)
  }

  async createCustomer(payload: AsaasCustomerRequest): Promise<AsaasCustomerResponse> {
    return this.request<AsaasCustomerResponse>("POST", "/customers", { body: payload })
  }

  async updateCustomer(
    id: string,
    payload: AsaasCustomerUpdateRequest
  ): Promise<AsaasCustomerResponse> {
    return this.request<AsaasCustomerResponse>("PUT", `/customers/${encodeURIComponent(id)}`, {
      body: payload,
    })
  }

  async deleteCustomer(id: string): Promise<AsaasDeleteResponse> {
    return this.request<AsaasDeleteResponse>("DELETE", `/customers/${encodeURIComponent(id)}`)
  }

  // --- Payments ---

  async createPayment(
    payload: AsaasCreatePaymentRequest,
    isCardTransaction = false,
    limits: AsaasRequestLimits = {}
  ): Promise<AsaasPaymentResponse> {
    return this.request<AsaasPaymentResponse>("POST", "/payments", {
      ...limits,
      body: payload,
      timeoutMs: isCardTransaction ? this.cardTimeoutMs : this.defaultTimeoutMs,
    })
  }

  async getPayment(id: string): Promise<AsaasPaymentResponse> {
    return this.request<AsaasPaymentResponse>("GET", `/payments/${encodeURIComponent(id)}`)
  }

  async getPaymentStatus(id: string): Promise<AsaasPaymentStatusResponse> {
    return this.request<AsaasPaymentStatusResponse>(
      "GET",
      `/payments/${encodeURIComponent(id)}/status`
    )
  }

  async listPayments(
    params: {
      externalReference?: string
      customer?: string
      status?: string
      limit?: number
      offset?: number
    },
    limits: AsaasRequestLimits = {}
  ): Promise<AsaasListResponse<AsaasPaymentResponse>> {
    const qs = new URLSearchParams()
    if (params.externalReference) qs.set("externalReference", params.externalReference)
    if (params.customer) qs.set("customer", params.customer)
    if (params.status) qs.set("status", params.status)
    if (params.limit !== undefined) qs.set("limit", String(Math.min(params.limit, 100)))
    if (params.offset !== undefined) qs.set("offset", String(params.offset))
    const suffix = qs.toString() ? `?${qs.toString()}` : ""
    return this.request<AsaasListResponse<AsaasPaymentResponse>>(
      "GET",
      `/payments${suffix}`,
      limits
    )
  }

  async updatePayment(
    id: string,
    payload: AsaasUpdatePaymentRequest
  ): Promise<AsaasPaymentResponse> {
    return this.request<AsaasPaymentResponse>("PUT", `/payments/${encodeURIComponent(id)}`, {
      body: payload,
    })
  }

  async deletePayment(id: string): Promise<AsaasDeleteResponse> {
    return this.request<AsaasDeleteResponse>("DELETE", `/payments/${encodeURIComponent(id)}`)
  }

  async captureAuthorizedPayment(id: string): Promise<AsaasPaymentResponse> {
    return this.request<AsaasPaymentResponse>(
      "POST",
      `/payments/${encodeURIComponent(id)}/captureAuthorizedPayment`,
      {
        timeoutMs: this.cardTimeoutMs,
      }
    )
  }

  async refundPayment(
    id: string,
    payload?: AsaasRefundPaymentRequest
  ): Promise<AsaasPaymentResponse> {
    return this.request<AsaasPaymentResponse>(
      "POST",
      `/payments/${encodeURIComponent(id)}/refund`,
      {
        body: payload && Object.keys(payload).length > 0 ? payload : undefined,
        timeoutMs: this.cardTimeoutMs,
      }
    )
  }

  /**
   * Starts a Boleto refund. The money only moves after the payer fills in their bank details at
   * the returned `requestUrl`. Asaas only supports full refunds here.
   */
  async refundBankSlip(id: string): Promise<AsaasRefundBankSlipResponse> {
    return this.request<AsaasRefundBankSlipResponse>(
      "POST",
      `/payments/${encodeURIComponent(id)}/bankSlip/refund`
    )
  }

  // --- Installment plans ---

  async getInstallment(id: string): Promise<AsaasInstallmentResponse> {
    return this.request<AsaasInstallmentResponse>("GET", `/installments/${encodeURIComponent(id)}`)
  }

  async listInstallmentPayments(id: string): Promise<AsaasListResponse<AsaasPaymentResponse>> {
    // Card plans have at most 21 installments, so one page always holds the whole plan
    return this.request<AsaasListResponse<AsaasPaymentResponse>>(
      "GET",
      `/installments/${encodeURIComponent(id)}/payments?limit=100`
    )
  }

  async refundInstallment(
    id: string,
    payload?: { value: number }
  ): Promise<AsaasInstallmentResponse> {
    return this.request<AsaasInstallmentResponse>(
      "POST",
      `/installments/${encodeURIComponent(id)}/refund`,
      {
        body: payload,
        timeoutMs: this.cardTimeoutMs,
      }
    )
  }

  async getPixQrCode(id: string): Promise<AsaasPixQrCodeResponse> {
    return this.request<AsaasPixQrCodeResponse>(
      "GET",
      `/payments/${encodeURIComponent(id)}/pixQrCode`
    )
  }

  async getIdentificationField(id: string): Promise<AsaasIdentificationFieldResponse> {
    return this.request<AsaasIdentificationFieldResponse>(
      "GET",
      `/payments/${encodeURIComponent(id)}/identificationField`
    )
  }

  async tokenizeCreditCard(
    payload: AsaasTokenizeCreditCardRequest
  ): Promise<AsaasTokenizeCreditCardResponse> {
    return this.request<AsaasTokenizeCreditCardResponse>(
      "POST",
      "/creditCard/tokenizeCreditCard",
      {
        body: payload,
        timeoutMs: this.cardTimeoutMs,
      }
    )
  }
}
