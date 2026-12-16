import { MedusaError } from "@medusajs/framework/utils"
import {
  AsaasCreatePaymentRequest,
  AsaasPaymentRefundItem,
  AsaasPaymentResponse,
} from "../types/asaas-api"
import { AMOUNT_EPSILON, sumRefunds } from "../utils/amounts"
import { AsaasApiError, AsaasClient, AsaasUnknownOutcomeError } from "./asaas-client"
import { isPaidStatus } from "./status-mapper"

/** `MedusaError.Codes.PAYMENT_SESSION_ALREADY_PAID`, as a literal since it only exists from Medusa v2.24. */
export const PAYMENT_SESSION_ALREADY_PAID = "payment_session_already_paid"

const RECONCILE_ATTEMPTS = 3

export type AsaasRefundResult = {
  payment: AsaasPaymentResponse
  refunds?: AsaasPaymentRefundItem[] | null
  boletoRefundUrl?: string
}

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
  private async reconcile<T>(check: () => Promise<T | undefined>): Promise<T | undefined> {
    for (let attempt = 1; ; attempt++) {
      const result = await check()
      if (result !== undefined || attempt === RECONCILE_ATTEMPTS) {
        return result
      }
      await new Promise((resolve) => setTimeout(resolve, this.reconcileDelayMs))
    }
  }

  /** Finds the charge created for a payment session (the first one, for installment plans). */
  async find(sessionId: string): Promise<AsaasPaymentResponse | undefined> {
    const { data = [] } = await this.client.listPayments({
      externalReference: sessionId,
      limit: 100,
    })
    return data
      .filter((p) => !p.deleted)
      .sort((a, b) => (a.installmentNumber ?? 1) - (b.installmentNumber ?? 1))[0]
  }

  async create(
    payload: AsaasCreatePaymentRequest,
    sessionId: string,
    isCardTransaction = false
  ): Promise<AsaasPaymentResponse> {
    try {
      return await this.client.createPayment(payload, isCardTransaction)
    } catch (err) {
      if (!(err instanceof AsaasUnknownOutcomeError)) {
        throw err
      }
      const created = await this.reconcile(() => this.find(sessionId))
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

  /** @param refundKey identifies the refund in Asaas, so sending it again has no effect. */
  async refund(id: string, amount: number, refundKey?: string): Promise<AsaasRefundResult> {
    const payment = await this.client.getPayment(id)
    const { value: total, refunds } = await this.getRefundable(payment)

    const alreadySent =
      refundKey &&
      refunds?.some(
        (r) => r.status.toUpperCase() !== "CANCELLED" && r.description?.includes(refundKey)
      )
    if (alreadySent) {
      return { payment, refunds }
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
        const plan = await this.client.refundInstallment(
          payment.installment,
          isFullRefund ? undefined : { value: amount }
        )
        return { payment, refunds: plan.refunds }
      }

      const refunded = await this.client.refundPayment(id, {
        ...(isFullRefund ? {} : { value: amount }),
        ...(refundKey ? { description: `Medusa refund ${refundKey}` } : {}),
      })
      return { payment: refunded, refunds: refunded.refunds }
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
          `Asaas did not confirm the refund of payment '${id}'. Check its refunds in the Asaas dashboard before trying again, to avoid refunding twice.`
        )
      }
      return { payment, refunds: applied.refunds }
    }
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
