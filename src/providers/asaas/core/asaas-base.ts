import {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  CreateAccountHolderInput,
  CreateAccountHolderOutput,
  DeleteAccountHolderInput,
  DeleteAccountHolderOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  IEventBusModuleService,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  ListPaymentMethodsInput,
  ListPaymentMethodsOutput,
  Logger,
  PaymentSessionStatus,
  ProviderWebhookPayload,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrieveAccountHolderInput,
  RetrieveAccountHolderOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  SavePaymentMethodInput,
  SavePaymentMethodOutput,
  UpdateAccountHolderInput,
  UpdateAccountHolderOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types"
import { AbstractPaymentProvider, MedusaError, Modules } from "@medusajs/framework/utils"
import {
  AsaasCreatePaymentRequest,
  AsaasPaymentResponse,
  AsaasRequestBillingType,
  AsaasUpdatePaymentRequest,
} from "../types/asaas-api"
import { AsaasOptions, ResolvedAsaasOptions } from "../types/options"
import { AsaasCheckoutInputData, AsaasSessionData } from "../types/session-data"
import { toAsaasAmount } from "../utils/amounts"
import { containsRawCardData } from "../utils/card-data"
import { endOfBrazilianDay, formatDueDate, parseAsaasDateTime, toBrazilianDate } from "../utils/dates"
import { AsaasAccountHolders } from "./account-holders"
import { reportAttention } from "./attention"
import { AsaasClient } from "./asaas-client"
import { AsaasCharges } from "./charges"
import { resolveOrCreateAsaasCustomer } from "./customer-resolver"
import { mapAsaasErrorToMedusaError } from "./error-mapper"
import { MedusaRefunds, RefundService } from "./medusa-refunds"
import { resolveAsaasOptions, validateAsaasOptions } from "./provider-options"
import { extractCheckoutInputData, toSessionData } from "./session-mapper"
import { isPaidStatus, mapAsaasStatusToMedusa } from "./status-mapper"
import { resolveWebhookAction } from "./webhooks"

type InjectedDependencies = {
  logger?: Logger
  [Modules.EVENT_BUS]?: IEventBusModuleService
  /** The Payment Module's internal refund records. */
  refundService?: RefundService
}

/** A dependency of the Payment Module's container, which throws when resolving a missing one. */
function optional<K extends keyof InjectedDependencies>(
  container: InjectedDependencies | undefined,
  key: K
): InjectedDependencies[K] | undefined {
  try {
    return container?.[key]
  } catch {
    return undefined
  }
}

export abstract class AsaasBaseProvider extends AbstractPaymentProvider<AsaasOptions> {
  protected readonly logger_?: Logger
  protected readonly eventBus_?: IEventBusModuleService
  protected readonly medusaRefunds_: MedusaRefunds
  protected readonly options_: ResolvedAsaasOptions
  protected readonly client_: AsaasClient
  protected readonly charges_: AsaasCharges
  protected readonly accountHolders_: AsaasAccountHolders

  abstract get billingType(): AsaasRequestBillingType

  static validateOptions(options: Record<string, unknown>): void {
    validateAsaasOptions(options)
  }

  constructor(container: InjectedDependencies, options: AsaasOptions, client?: AsaasClient) {
    super(container, options)
    validateAsaasOptions(options as unknown as Record<string, unknown>)
    this.logger_ = optional(container, "logger")
    this.eventBus_ = optional(container, Modules.EVENT_BUS)
    this.medusaRefunds_ = new MedusaRefunds(() => optional(container, "refundService"))
    this.options_ = resolveAsaasOptions(options)
    this.client_ =
      client ??
      new AsaasClient({
        apiKey: this.options_.apiKey,
        baseUrl: this.options_.baseUrl,
        userAgent: this.options_.userAgent,
        defaultTimeoutMs: this.options_.defaultTimeoutMs,
        cardTimeoutMs: this.options_.cardTimeoutMs,
        logger: this.logger_,
      })
    this.charges_ = new AsaasCharges(this.client_)
    this.accountHolders_ = new AsaasAccountHolders(this.client_, this.options_)
  }

  /**
   * PCI guardrail for code that creates sessions without going through the Store API, where
   * `src/api/store/payment-collections/middlewares.ts` already rejects raw card data before Medusa
   * stores it.
   */
  protected assertNoRawCardData(raw?: Record<string, unknown>): void {
    if (containsRawCardData(raw)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Raw card data is not allowed in payment sessions, because Medusa stores it. Tokenize the card with POST /store/asaas/credit-cards and pass its `credit_card_token` instead."
      )
    }
  }

  protected assertBrl(currencyCode: string): void {
    if (currencyCode.toLowerCase() !== "brl") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Asaas only supports BRL currency (received '${currencyCode}').`
      )
    }
  }

  /** The Medusa payment session ID, sent to Asaas as `externalReference` to match webhooks. */
  protected resolveSessionId(input: InitiatePaymentInput): string {
    const sessionId =
      input.data?.session_id ?? input.context?.idempotency_key ?? input.data?.external_reference
    if (typeof sessionId !== "string" || !sessionId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Missing the Medusa payment session ID to reference in Asaas."
      )
    }
    return sessionId
  }

  protected requirePaymentId(data: Partial<AsaasSessionData> | undefined, action: string): string {
    if (!data?.id) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `Missing Asaas payment ID to ${action}.`)
    }
    return data.id
  }

  protected computeDefaultDueDate(): string {
    if (this.billingType === "BOLETO") {
      return formatDueDate(this.options_.boletoDueDays)
    }
    if (this.billingType === "PIX") {
      return toBrazilianDate(new Date(Date.now() + this.options_.pixExpirationSeconds * 1000))
    }
    return formatDueDate(0)
  }

  /** The shopper controls `data.due_date`, so it can only bring the due date forward. */
  protected resolveDueDate(requested?: string): string {
    const latest = this.computeDefaultDueDate()
    const isAcceptable =
      requested &&
      /^\d{4}-\d{2}-\d{2}$/.test(requested) &&
      requested >= formatDueDate(0) &&
      requested < latest
    return isAcceptable ? requested : latest
  }

  /** When the expiry job deletes the charge if it's still unpaid. */
  protected computeExpiresAt(dueDate: string): string | undefined {
    if (!this.options_.expireUnpaidPayments) {
      return undefined
    }
    return this.billingType === "PIX"
      ? new Date(Date.now() + this.options_.pixExpirationSeconds * 1000).toISOString()
      : endOfBrazilianDay(dueDate, this.options_.unpaidGraceDays).toISOString()
  }

  protected async enrichPaymentArtifacts(
    payment: AsaasPaymentResponse,
    sessionData: AsaasSessionData
  ): Promise<void> {
    if (this.billingType === "PIX") {
      const qr = await this.client_.getPixQrCode(payment.id)
      // Accounts without a PIX key get a QR code that stops working before our own deadline
      const deadlines = [
        parseAsaasDateTime(qr.expirationDate),
        sessionData.expires_at ? new Date(sessionData.expires_at) : undefined,
      ].filter((d): d is Date => Boolean(d))

      sessionData.pix = {
        encoded_image: qr.encodedImage,
        payload: qr.payload,
        expiration_date: deadlines.length
          ? new Date(Math.min(...deadlines.map((d) => d.getTime()))).toISOString()
          : qr.expirationDate,
      }
    } else if (this.billingType === "BOLETO") {
      const line = await this.client_.getIdentificationField(payment.id)
      sessionData.boleto = {
        bank_slip_url: payment.bankSlipUrl ?? sessionData.boleto?.bank_slip_url ?? "",
        identification_field: line.identificationField,
        nosso_numero: line.nossoNumero ?? payment.nossoNumero ?? undefined,
        bar_code: line.barCode,
      }
    }
  }

  protected buildPaymentCreatePayload(
    customerId: string,
    amount: number,
    inputData: AsaasCheckoutInputData,
    sessionId: string
  ): AsaasCreatePaymentRequest {
    const payload: AsaasCreatePaymentRequest = {
      customer: customerId,
      billingType: this.billingType,
      value: amount,
      dueDate: this.resolveDueDate(inputData.due_date),
      externalReference: sessionId,
    }

    if (inputData.description) {
      payload.description = inputData.description.slice(0, 500)
    }

    if (inputData.callback_success_url) {
      payload.callback = {
        successUrl: inputData.callback_success_url.slice(0, 255),
        autoRedirect: inputData.callback_auto_redirect ?? true,
      }
    }

    return payload
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    try {
      this.assertNoRawCardData(input.data)
      this.assertBrl(input.currency_code)

      const amount = toAsaasAmount(input.amount)
      const checkoutData = extractCheckoutInputData(input.data)
      const sessionId = this.resolveSessionId(input)

      const customer = await resolveOrCreateAsaasCustomer({
        client: this.client_,
        context: input.context,
        inputData: checkoutData,
        notificationDisabled: this.options_.notificationDisabled,
      })

      const payment = await this.charges_.create(
        this.buildPaymentCreatePayload(customer.id, amount, checkoutData, sessionId),
        sessionId
      )

      const sessionData = toSessionData(payment, {
        environment: this.options_.environment,
        existing: {
          external_reference: sessionId,
          expires_at: this.computeExpiresAt(payment.dueDate),
        },
      })

      try {
        await this.enrichPaymentArtifacts(payment, sessionData)
      } catch (err) {
        // Medusa discards the session when this fails, so nothing would track the charge, and
        // Asaas would still email it to the shopper
        await this.client_.deletePayment(payment.id).catch((cleanupError) =>
          reportAttention(
            { logger: this.logger_, eventBus: this.eventBus_ },
            {
              key: `asaas:orphan-charge:${payment.id}`,
              title: "Asaas charge left behind",
              description: `Asaas charge '${payment.id}' was created for payment session '${sessionId}', which was then discarded, and it couldn't be deleted (${cleanupError}). Delete it in the Asaas dashboard, or refund it if the shopper pays.`,
              payment_session_id: sessionId,
              asaas_payment_id: payment.id,
            }
          )
        )
        throw err
      }

      return {
        id: payment.id,
        status: mapAsaasStatusToMedusa(payment.status),
        data: sessionData,
      }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    try {
      this.assertNoRawCardData(input.data)
      this.assertBrl(input.currency_code)

      const existing = input.data as Partial<AsaasSessionData> | undefined
      const paymentId = existing?.id
      if (!paymentId) {
        const initiated = await this.initiatePayment(input)
        return { status: initiated.status, data: initiated.data }
      }

      const currentStatus = (existing?.status ?? "").toUpperCase()
      if (isPaidStatus(currentStatus) || currentStatus === "AUTHORIZED") {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Cannot update Asaas payment '${paymentId}' in status '${currentStatus}'.`
        )
      }

      const checkoutData = extractCheckoutInputData(input.data)

      // CRITICAL: Omit split, interest, and fine in PUT so Asaas account defaults are not overwritten
      const updatePayload: AsaasUpdatePaymentRequest = {
        value: toAsaasAmount(input.amount),
      }
      if (checkoutData.description) {
        updatePayload.description = checkoutData.description.slice(0, 500)
      }

      const updated = await this.client_.updatePayment(paymentId, updatePayload)
      const sessionData = toSessionData(updated, {
        environment: this.options_.environment,
        existing,
      })
      await this.enrichPaymentArtifacts(updated, sessionData)

      return {
        status: mapAsaasStatusToMedusa(updated.status),
        data: sessionData,
      }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    try {
      const existing = input.data as Partial<AsaasSessionData> | undefined
      const payment = await this.client_.getPayment(this.requirePaymentId(existing, "authorize"))

      let status: PaymentSessionStatus = mapAsaasStatusToMedusa(payment.status)
      if (payment.status.toUpperCase() === "PENDING" && this.options_.asyncOrderPlacement) {
        // Places the order without a payment. Medusa creates it when the webhook confirms it.
        status = "pending_authorization"
      }

      return {
        status,
        data: toSessionData(payment, { environment: this.options_.environment, existing }),
      }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    try {
      const existing = input.data as Partial<AsaasSessionData> | undefined
      const payment = await this.charges_.capture(this.requirePaymentId(existing, "capture"))
      return { data: toSessionData(payment, { environment: this.options_.environment, existing }) }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    try {
      const existing = input.data as Partial<AsaasSessionData> | undefined
      const { payment, refunds, boletoRefundUrl, recognizedExisting } = await this.charges_.refund(
        this.requirePaymentId(existing, "refund"),
        toAsaasAmount(input.amount),
        {
          key: input.context?.idempotency_key,
          recorded: existing?.refunds,
          medusaRefunds: this.medusaRefunds_,
        }
      )
      if (recognizedExisting) {
        await reportAttention(
          { logger: this.logger_, eventBus: this.eventBus_ },
          {
            key: `asaas:refund-recognized:${input.context?.idempotency_key ?? payment.id}`,
            title: "Asaas refund recorded without refunding again",
            description: `Asaas payment '${payment.id}' already had ${recognizedExisting.value} BRL refunded that Medusa had no record of, typically a refund that timed out and went through later. It was recorded as this refund, so nothing was refunded again. Check the refunds in the Asaas dashboard if this wasn't a retry.`,
            asaas_payment_id: payment.id,
          }
        )
      }

      const data = toSessionData(payment, {
        environment: this.options_.environment,
        existing,
        refunds,
      })
      if (boletoRefundUrl) {
        data.boleto = { bank_slip_url: "", ...data.boleto, refund_request_url: boletoRefundUrl }
        this.logger_?.warn?.(
          `Boleto refund requested for Asaas payment '${payment.id}'. It is only paid after the shopper informs their bank account at the link shown on the order page.`
        )
      }
      return { data }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  /** The live charge of a payment session, if it has one. */
  protected async findSessionCharge(
    data?: Partial<AsaasSessionData>
  ): Promise<AsaasPaymentResponse | undefined> {
    return data?.id ? this.charges_.retrieve(data.id) : undefined
  }

  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    try {
      const existing = input.data as Partial<AsaasSessionData> | undefined
      const payment = await this.findSessionCharge(existing)
      const status = payment ? await this.charges_.release(payment) : "DELETED"
      return { data: { ...existing, status } }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  /**
   * Called when Medusa discards a payment session, e.g. when the shopper picks another payment
   * method or the cart total changes. Fails if the shopper already paid, so Medusa keeps the
   * session, which is the only link to the money.
   */
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    return this.cancelPayment(input)
  }

  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    try {
      const existing = input.data as Partial<AsaasSessionData> | undefined
      const payment = await this.client_.getPayment(this.requirePaymentId(existing, "retrieve"))
      return { data: toSessionData(payment, { environment: this.options_.environment, existing }) }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    try {
      const existing = input.data as Partial<AsaasSessionData> | undefined
      const paymentId = existing?.id
      if (!paymentId) {
        return { status: "pending", data: existing }
      }

      // Uses Asaas's lightweight status-only endpoint to minimize payload & quota usage
      const { status } = await this.client_.getPaymentStatus(paymentId)
      return {
        status: mapAsaasStatusToMedusa(status),
        data: {
          ...existing,
          status,
        },
      }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  async getWebhookActionAndData(
    payload: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    return resolveWebhookAction(payload, {
      client: this.client_,
      webhookToken: this.options_.webhookToken,
      logger: this.logger_,
    })
  }

  async retrieveAccountHolder(
    input: RetrieveAccountHolderInput
  ): Promise<RetrieveAccountHolderOutput> {
    return this.accountHolders_.retrieve(input)
  }

  async createAccountHolder(input: CreateAccountHolderInput): Promise<CreateAccountHolderOutput> {
    return this.accountHolders_.create(input)
  }

  async updateAccountHolder(input: UpdateAccountHolderInput): Promise<UpdateAccountHolderOutput> {
    return this.accountHolders_.update(input)
  }

  async deleteAccountHolder(input: DeleteAccountHolderInput): Promise<DeleteAccountHolderOutput> {
    return this.accountHolders_.delete(input)
  }

  async savePaymentMethod(input: SavePaymentMethodInput): Promise<SavePaymentMethodOutput> {
    return this.accountHolders_.savePaymentMethod(input)
  }

  async listPaymentMethods(input: ListPaymentMethodsInput): Promise<ListPaymentMethodsOutput> {
    return this.accountHolders_.listPaymentMethods(input)
  }
}
