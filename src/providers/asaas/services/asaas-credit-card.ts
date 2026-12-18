import {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
} from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import {
  AsaasCreatePaymentRequest,
  AsaasPaymentResponse,
  AsaasRequestBillingType,
} from "../types/asaas-api"
import { AsaasCheckoutInputData, AsaasSessionData } from "../types/session-data"
import { AsaasBaseProvider } from "../core/asaas-base"
import { mapAsaasErrorToMedusaError } from "../core/error-mapper"
import { extractCheckoutInputData, toSessionData } from "../core/session-mapper"
import { mapAsaasStatusToMedusa } from "../core/status-mapper"
import { toAsaasAmount } from "../utils/amounts"
import { isValidCardSessionSignature } from "../utils/card-session"
import { formatDueDate } from "../utils/dates"
import { isValidRemoteIp } from "../utils/remote-ip"

/**
 * How long charging the card may take. Medusa's cart completion lock expires after 2 minutes, and
 * a completion retried after that would charge the card again while the first charge is pending.
 */
const AUTHORIZE_BUDGET_MS = 95_000

/** Limits of the lookup for an existing charge, so the charge itself keeps most of the budget. */
const CHARGE_LOOKUP_LIMITS = { maxTimeoutMs: 10_000, maxAttempts: 2 }

/**
 * Transparent Credit Card payment provider (`pp_asaas-credit-card_asaas`).
 *
 * 1. The storefront tokenizes the card with `POST /store/asaas/credit-cards`
 * 2. `initiatePayment` stores the token in the payment session. Nothing is charged yet.
 * 3. `authorizePayment`, which Medusa calls last when completing the cart, charges the card
 *    (`capture: true`) or holds its limit (`capture: false`, captured later from the Admin)
 *
 * Charging any earlier would leave shoppers charged without an order if they change the cart,
 * switch payment methods, or leave.
 */
export class AsaasCreditCardProviderService extends AsaasBaseProvider {
  static identifier = "asaas-credit-card"

  get billingType(): AsaasRequestBillingType {
    return "CREDIT_CARD"
  }

  /** @returns the number of installments, or `undefined` for a single payment. */
  protected validateInstallments(amount: number, installmentCount?: number): number | undefined {
    if (installmentCount === undefined) {
      return undefined
    }

    if (!Number.isInteger(installmentCount) || installmentCount < 1) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `installment_count` must be a positive integer."
      )
    }

    if (installmentCount === 1) {
      // Asaas rule: omit installmentCount / totalValue / installmentValue on single-payment charges
      return undefined
    }

    if (installmentCount > this.options_.maxInstallments) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Requested ${installmentCount} installments exceeds configured maximum of ${this.options_.maxInstallments}.`
      )
    }

    const perInstallment = amount / installmentCount
    if (perInstallment < this.options_.minInstallmentValue) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Installment value (${perInstallment.toFixed(2)} BRL) is below minimum allowed (${this.options_.minInstallmentValue.toFixed(2)} BRL).`
      )
    }

    return installmentCount
  }

  protected override buildPaymentCreatePayload(
    customerId: string,
    amount: number,
    inputData: AsaasCheckoutInputData,
    sessionId: string
  ): AsaasCreatePaymentRequest {
    const payload = super.buildPaymentCreatePayload(customerId, amount, inputData, sessionId)
    payload.dueDate = formatDueDate(0)
    payload.creditCardToken = inputData.credit_card_token
    payload.remoteIp = inputData.remote_ip

    const installments = this.validateInstallments(amount, inputData.installment_count)
    if (installments) {
      delete payload.value
      payload.installmentCount = installments
      payload.totalValue = amount
    }

    if (!this.options_.capture) {
      payload.authorizeOnly = true
    }

    return payload
  }

  override async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    try {
      this.assertNoRawCardData(input.data)
      this.assertBrl(input.currency_code)

      const amount = toAsaasAmount(input.amount)
      const checkoutData = extractCheckoutInputData(input.data)
      const sessionId = this.resolveSessionId(input)
      const installments = this.validateInstallments(amount, checkoutData.installment_count)

      let customerId: string | null = null
      if (checkoutData.credit_card_token) {
        if (!isValidRemoteIp(checkoutData.remote_ip)) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            "The payer's public IP is required in `remote_ip` (never a server, private, or loopback address)."
          )
        }
        this.assertSignedCard(checkoutData)
        customerId = checkoutData.asaas_customer_id!
      }

      // Medusa stores the shopper's input along with this, so every field that decides what is
      // charged is set explicitly, even when empty
      const data: AsaasSessionData = {
        id: null,
        environment: this.options_.environment,
        customer_id: customerId,
        billing_type: this.billingType,
        status: "PENDING",
        value: amount,
        due_date: formatDueDate(0),
        external_reference: sessionId,
        credit_card_token: checkoutData.credit_card_token ?? null,
        asaas_customer_id: customerId,
        remote_ip: checkoutData.remote_ip?.trim() ?? null,
        card_signature: checkoutData.card_signature ?? null,
        installment_count: installments ?? null,
        credit_card: {
          installment_count: installments,
          authorized_only: !this.options_.capture,
        },
      }

      return { id: sessionId, status: "pending", data }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  override async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    try {
      const existing = (input.data ?? {}) as Partial<AsaasSessionData>
      const sessionId = existing.external_reference
      if (!sessionId) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Missing the Medusa payment session ID in payment session data."
        )
      }

      const deadline = Date.now() + AUTHORIZE_BUDGET_MS
      const payment =
        (await this.charges_.find(sessionId, CHARGE_LOOKUP_LIMITS)) ??
        (await this.chargeCard(existing, sessionId, deadline))

      return {
        status: mapAsaasStatusToMedusa(payment.status),
        data: {
          ...toSessionData(payment, { environment: this.options_.environment, existing }),
          credit_card_token: null,
          asaas_customer_id: null,
          remote_ip: null,
          card_signature: null,
        },
      }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  /** The card fields must be the ones `POST /store/asaas/credit-cards` returned, unchanged. */
  protected assertSignedCard(data: AsaasCheckoutInputData): void {
    if (!isValidCardSessionSignature(this.options_.apiKey, data, data.card_signature)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "The card's `credit_card_token`, `asaas_customer_id`, `remote_ip`, and `card_signature` must be the `session_data` returned by POST /store/asaas/credit-cards, unchanged."
      )
    }
  }

  protected async chargeCard(
    data: Partial<AsaasSessionData>,
    sessionId: string,
    deadline: number
  ): Promise<AsaasPaymentResponse> {
    const checkoutData = extractCheckoutInputData(data)
    if (!checkoutData.credit_card_token || !checkoutData.asaas_customer_id || !data.value) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "No card to charge. Tokenize it with POST /store/asaas/credit-cards and create the payment session again with its `credit_card_token`."
      )
    }
    this.assertSignedCard(checkoutData)

    return this.charges_.create(
      this.buildPaymentCreatePayload(
        checkoutData.asaas_customer_id,
        data.value,
        checkoutData,
        sessionId
      ),
      sessionId,
      { isCardTransaction: true, deadline }
    )
  }

  /** The session only learns the charge ID if charging the card didn't fail halfway. */
  protected override async findSessionCharge(
    data?: Partial<AsaasSessionData>
  ): Promise<AsaasPaymentResponse | undefined> {
    if (!data?.id && data?.credit_card_token && data.external_reference) {
      return this.charges_.find(data.external_reference)
    }
    return super.findSessionCharge(data)
  }
}

export default AsaasCreditCardProviderService
