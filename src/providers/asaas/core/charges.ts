import { MedusaError } from "@medusajs/framework/utils"
import {
  AsaasCreatePaymentRequest,
  AsaasPaymentRefundItem,
  AsaasPaymentResponse,
} from "../types/asaas-api"
import { AMOUNT_EPSILON, sumRefunds } from "../utils/amounts"
import { AsaasSessionData } from "../types/session-data"
import {
  AsaasApiError,
  AsaasClient,
  AsaasRequestLimits,
  AsaasUnknownOutcomeError,
} from "./asaas-client"
import { MedusaRefunds } from "./medusa-refunds"
import { isPaidStatus } from "./status-mapper"

/** `MedusaError.Codes.PAYMENT_SESSION_ALREADY_PAID`, as a literal since it only exists from Medusa v2.24. */
export const PAYMENT_SESSION_ALREADY_PAID = "payment_session_already_paid"

const RECONCILE_ATTEMPTS = 3

/** Time kept after a charge request times out, to check whether it went through. */
const RECONCILE_RESERVE_MS = 15_000

/** Shortest timeout worth giving a charge request. Shorter ones risk an unknown outcome. */
const MIN_CHARGE_TIMEOUT_MS = 10_000

export type CreateChargeOptions = {
  isCardTransaction?: boolean
  /** When (epoch ms) `create` must have returned, including the check after a timeout. */
  deadline?: number
}

export type AsaasRefundResult = {
  payment: AsaasPaymentResponse
  refunds?: AsaasPaymentRefundItem[] | null
  boletoRefundUrl?: string
  /** Refunds already in Asaas were taken as this one, so nothing was sent. */
  recognizedExisting?: { value: number; dateCreated?: string }
}

export type RefundOptions = {
  /** Identifies the refund in Asaas, so sending it again has no effect. */
  key?: string
  /** The refunds in the payment's data, i.e. the ones Medusa knows of. */
  recorded?: AsaasSessionData["refunds"]
  /** Medusa's own refund records, to tell a pending refund from one it gave up on. */
  medusaRefunds?: MedusaRefunds
}

const REFUND_DESCRIPTION_PREFIX = "Medusa refund "

const isLive = (refund: { status: string }) => refund.status.toUpperCase() !== "CANCELLED"

/**
 * Operations on Asaas charges that stay correct when a request times out, the charge is an
 * installment plan, or its status changed since it was last read.
 */
export class AsaasCharges {
  constructor(
    private readonly client: AsaasClient,
    private readonly reconcileDelayMs = 1_000
  ) {}

  /**
   * Asaas has no idempotency keys, and a timeout doesn't mean the operation failed. Checks a few
   * times whether it went through, so it's neither reported as failed nor repeated.
   */
  private async reconcile<T>(
    check: (limits: AsaasRequestLimits) => Promise<T | undefined>,
    deadline = Infinity
  ): Promise<T | undefined> {
    for (let attempt = 1; ; attempt++) {
      const result = await check(
        deadline === Infinity ? {} : { maxTimeoutMs: deadline - Date.now(), maxAttempts: 1 }
      )
      if (
        result !== undefined ||
        attempt === RECONCILE_ATTEMPTS ||
        deadline - Date.now() <= this.reconcileDelayMs
      ) {
        return result
      }
      await new Promise((resolve) => setTimeout(resolve, this.reconcileDelayMs))
    }
  }

  /** Finds the charge created for a payment session (the first one, for installment plans). */
  async find(
    sessionId: string,
    limits: AsaasRequestLimits = {}
  ): Promise<AsaasPaymentResponse | undefined> {
    const { data = [] } = await this.client.listPayments(
      { externalReference: sessionId, limit: 100 },
      limits
    )
    return data
      .filter((p) => !p.deleted)
      .sort((a, b) => (a.installmentNumber ?? 1) - (b.installmentNumber ?? 1))[0]
  }

  /**
   * With a `deadline`, the request's timeout leaves time to check whether a timed-out charge went
   * through, and nothing is charged if there's too little time left for that.
   */
  async create(
    payload: AsaasCreatePaymentRequest,
    sessionId: string,
    { isCardTransaction = false, deadline = Infinity }: CreateChargeOptions = {}
  ): Promise<AsaasPaymentResponse> {
    const maxTimeoutMs = deadline - Date.now() - RECONCILE_RESERVE_MS
    if (maxTimeoutMs < MIN_CHARGE_TIMEOUT_MS) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "Asaas is responding too slowly to charge the payment safely. Nothing was charged, try again."
      )
    }

    try {
      return await this.client.createPayment(payload, isCardTransaction, { maxTimeoutMs })
    } catch (err) {
      if (!(err instanceof AsaasUnknownOutcomeError)) {
        throw err
      }
      const created = await this.reconcile(
        (limits) => this.find(sessionId, limits),
        deadline
      ).catch(() => undefined)
      if (!created) {
        throw err
      }
      return created
    }
  }

  /** @returns `undefined` if the charge no longer exists. */
  async retrieve(id: string): Promise<AsaasPaymentResponse | undefined> {
    try {
      return await this.client.getPayment(id)
    } catch (err) {
      if (err instanceof AsaasApiError && err.status === 404) {
        return undefined
      }
      throw err
    }
  }

  /**
   * Runs `action` on every charge of the payment that only holds the shopper's card limit. An
   * installment plan has one charge per installment, and acting on one may settle the others, so
   * each is re-read first.
   *
   * @returns whether there was any.
   */
  private async forEachAuthorized(
    payment: AsaasPaymentResponse,
    action: (chargeId: string) => Promise<unknown>
  ): Promise<boolean> {
    const charges = payment.installment
      ? (await this.client.listInstallmentPayments(payment.installment)).data
      : [payment]

    let found = false
    for (const charge of charges) {
      const live = payment.installment ? await this.client.getPayment(charge.id) : charge
      if (live.status.toUpperCase() === "AUTHORIZED") {
        await action(charge.id)
        found = true
      }
    }
    return found
  }

  async capture(id: string): Promise<AsaasPaymentResponse> {
    const current = await this.client.getPayment(id)

    const captured = await this.forEachAuthorized(current, (chargeId) =>
      this.client.captureAuthorizedPayment(chargeId)
    )
    if (captured) {
      return this.client.getPayment(id)
    }

    if (isPaidStatus(current.status)) {
      // Idempotent no-op when already captured/confirmed
      return current
    }

    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      `Cannot manually capture Asaas payment '${id}' in status '${current.status}'. PIX and Boleto payments are captured automatically when Asaas delivers the payment webhook.`
    )
  }

  /** The total and refunds of a payment, which Asaas keeps on the plan for installments. */
  private async getRefundable(
    payment: AsaasPaymentResponse
  ): Promise<{ value: number; refunds?: AsaasPaymentRefundItem[] | null }> {
    return payment.installment ? this.client.getInstallment(payment.installment) : payment
  }

  /**
   * Refunds of `amount` that Medusa sent to Asaas but considers failed.
   *
   * Medusa marks a refund failed when it times out, but Asaas may still apply it. Retrying it
   * creates a new Medusa refund, with a new idempotency key, so only this check catches it.
   * Refunds carry their key in the description, except those of installment plans, which Asaas
   * also splits across the installments, so for those the totals are compared.
   */
  private async findUnrecordedRefund(
    refunds: AsaasPaymentRefundItem[] | null | undefined,
    amount: number,
    isInstallment: boolean,
    { key, recorded, medusaRefunds }: RefundOptions
  ): Promise<AsaasRefundResult["recognizedExisting"]> {
    if (medusaRefunds && key) {
      if (isInstallment) {
        const others = await medusaRefunds.othersTotal(key)
        if (others !== undefined) {
          const unaccounted = sumRefunds(refunds) - others
          return unaccounted >= amount - AMOUNT_EPSILON ? { value: amount } : undefined
        }
      } else {
        const verdict = await this.findRefundMedusaGaveUpOn(refunds, amount, key, medusaRefunds)
        if (verdict !== "unknown") {
          return verdict
        }
      }
    }
    return this.findUnrecordedInData(refunds, recorded, amount, isInstallment)
  }

  private async findRefundMedusaGaveUpOn(
    refunds: AsaasPaymentRefundItem[] | null | undefined,
    amount: number,
    ownKey: string,
    medusaRefunds: MedusaRefunds
  ): Promise<AsaasPaymentRefundItem | undefined | "unknown"> {
    for (const refund of (refunds ?? []).filter(isLive)) {
      const key = refund.description?.startsWith(REFUND_DESCRIPTION_PREFIX)
        ? refund.description.slice(REFUND_DESCRIPTION_PREFIX.length)
        : undefined
      if (!key || key === ownKey || Math.abs(refund.value - amount) >= AMOUNT_EPSILON) {
        continue
      }
      // A refund that's still pending in Medusa is a concurrent one, not a lost one
      const isLiveInMedusa = await medusaRefunds.isLive(key)
      if (isLiveInMedusa === undefined) {
        return "unknown"
      }
      if (!isLiveInMedusa) {
        return refund
      }
    }
    return undefined
  }

  /**
   * Without Medusa's records, a refund in Asaas missing from the payment's data. A concurrent
   * refund that isn't recorded yet is indistinguishable from a lost one here.
   */
  private findUnrecordedInData(
    refunds: AsaasPaymentRefundItem[] | null | undefined,
    recorded: RefundOptions["recorded"],
    amount: number,
    isInstallment: boolean
  ): AsaasPaymentRefundItem | undefined {
    const unmatched = (recorded ?? []).filter(isLive)
    return (refunds ?? []).filter(isLive).find((refund) => {
      // Refunds recorded before descriptions were stored are matched by value and date
      const index = unmatched.findIndex((r) =>
        r.description && refund.description
          ? r.description === refund.description
          : Math.abs(r.value - refund.value) < AMOUNT_EPSILON &&
            r.date_created === refund.dateCreated
      )
      if (index >= 0) {
        unmatched.splice(index, 1)
        return false
      }
      const sentByMedusa =
        isInstallment || refund.description?.startsWith(REFUND_DESCRIPTION_PREFIX)
      return sentByMedusa && Math.abs(refund.value - amount) < AMOUNT_EPSILON
    })
  }

  async refund(
    id: string,
    amount: number,
    options: RefundOptions = {}
  ): Promise<AsaasRefundResult> {
    const refundKey = options.key
    const payment = await this.client.getPayment(id)
    const { value: total, refunds } = await this.getRefundable(payment)

    const alreadySent =
      refundKey && refunds?.some((r) => isLive(r) && r.description?.includes(refundKey))
    if (alreadySent) {
      return { payment, refunds }
    }

    const unrecorded = await this.findUnrecordedRefund(
      refunds,
      amount,
      Boolean(payment.installment),
      options
    )
    if (unrecorded) {
      return { payment, refunds, recognizedExisting: unrecorded }
    }

    const refundedBefore = sumRefunds(refunds)
    const remaining = Math.round((total - refundedBefore) * 100) / 100
    if (amount > remaining + AMOUNT_EPSILON) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Requested refund amount (${amount}) exceeds remaining refundable balance (${remaining}) for Asaas payment '${id}'.`
      )
    }
    const isFullRefund = refundedBefore === 0 && Math.abs(amount - total) < AMOUNT_EPSILON

    if (payment.billingType.toUpperCase() === "BOLETO") {
      return this.refundBoleto(payment, isFullRefund)
    }

    try {
      if (payment.installment) {
        await this.client.refundInstallment(
          payment.installment,
          isFullRefund ? undefined : { value: amount }
        )
      } else {
        await this.client.refundPayment(id, {
          ...(isFullRefund ? {} : { value: amount }),
          ...(refundKey ? { description: `${REFUND_DESCRIPTION_PREFIX}${refundKey}` } : {}),
        })
      }
    } catch (err) {
      if (!(err instanceof AsaasUnknownOutcomeError)) {
        throw err
      }
      // Reporting a refund that went through as failed invites the admin to send it twice
      const applied = await this.reconcile(async () => {
        const live = await this.getRefundable(await this.client.getPayment(id))
        const wasApplied = sumRefunds(live.refunds) >= refundedBefore + amount - AMOUNT_EPSILON
        return wasApplied ? live : undefined
      })
      if (!applied) {
        throw new MedusaError(
          MedusaError.Types.UNEXPECTED_STATE,
          `Asaas did not confirm the refund of payment '${id}' yet. Retrying the same amount won't refund twice: a refund Asaas applied in the meantime is recognized.`
        )
      }
      return { payment, refunds: applied.refunds }
    }

    // Read back rather than trusting the response, since the payment's data must list every
    // refund for `findUnrecordedRefund` to tell them apart
    const refunded = await this.client.getPayment(id)
    return { payment: refunded, refunds: (await this.getRefundable(refunded)).refunds }
  }

  /**
   * Asaas refunds a Boleto to a bank account the payer must inform at a page it generates, so the
   * refund is only requested here. The Admin widget shows the link to send to the shopper.
   */
  private async refundBoleto(
    payment: AsaasPaymentResponse,
    isFullRefund: boolean
  ): Promise<AsaasRefundResult> {
    if (!isFullRefund) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Asaas only supports refunding the full amount of a Boleto. Process partial refunds manually."
      )
    }
    const { requestUrl } = await this.client.refundBankSlip(payment.id)
    return { payment, refunds: payment.refunds, boletoRefundUrl: requestUrl }
  }

  /**
   * Makes sure a charge no longer takes the shopper's money: deletes it while unpaid, or releases
   * the card hold. Always decides on the live status, since the stored one may be outdated.
   *
   * @returns the resulting Asaas status.
   * @throws with code `payment_session_already_paid` if it was paid and not refunded.
   */
  async release(payment: AsaasPaymentResponse): Promise<string> {
    let live = payment
    const isOpen = () => ["PENDING", "OVERDUE"].includes(live.status.toUpperCase())

    if (live.deleted || live.status.toUpperCase() === "DELETED") {
      return "DELETED"
    }

    if (isOpen()) {
      try {
        await this.client.deletePayment(live.id)
        return "DELETED"
      } catch (err) {
        if (!(err instanceof AsaasApiError)) {
          throw err
        }
        if (err.status === 404) {
          return "DELETED"
        }
        // Asaas refuses to delete a charge that was paid in the meantime
        live = await this.client.getPayment(live.id)
        if (isOpen()) {
          throw err
        }
      }
    }

    // CRITICAL Asaas rule: pre-authorized card holds are released via /refund, NOT DELETE
    if (await this.forEachAuthorized(live, (id) => this.client.refundPayment(id))) {
      return "REFUNDED"
    }

    if (live.status.toUpperCase() !== "REFUNDED") {
      const { value, refunds } = await this.getRefundable(live)
      if (sumRefunds(refunds) < value - AMOUNT_EPSILON) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Asaas payment '${live.id}' is '${live.status}' and wasn't refunded, so it can't be canceled or replaced. Issue a refund instead.`,
          PAYMENT_SESSION_ALREADY_PAID
        )
      }
    }
    return "REFUNDED"
  }
}
