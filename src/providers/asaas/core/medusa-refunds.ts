import { BigNumberInput } from "@medusajs/framework/types"
import { BigNumber } from "@medusajs/framework/utils"

type RefundRecord = {
  id: string
  payment_id?: string
  amount: BigNumberInput
  raw_amount?: BigNumberInput
  status?: string
  idempotency_key?: string | null
}

export type RefundService = {
  list(filters: Record<string, unknown>, config?: Record<string, unknown>): Promise<RefundRecord[]>
}

/**
 * Medusa's records of a payment's refunds, which tell a refund that's still pending in Medusa from
 * one Medusa gave up on (soft-deleted as failed) but Asaas applied anyway.
 *
 * Payment providers are built from the Payment Module's container, so they can read the module's
 * refunds. Medusa records a refund before calling the provider, and commits it, so a concurrent
 * refund is always visible here. Every method returns `undefined` when the records can't be read
 * (older Medusa versions), so callers fall back to the refunds in the payment's data.
 */
export class MedusaRefunds {
  /** @param resolveService resolved on use, since it may not exist when the provider is built. */
  constructor(private readonly resolveService: () => RefundService | undefined) {}

  /** The refund Medusa sent with this idempotency key: its ID, or its explicit key. */
  private async find(key: string): Promise<RefundRecord | undefined | null> {
    const service = this.resolveService()
    if (!service) {
      return undefined
    }
    try {
      const [byId] = await service.list({ id: key })
      if (byId) {
        return byId
      }
      const [byKey] = await service.list({ idempotency_key: key })
      return byKey ?? null
    } catch {
      return undefined
    }
  }

  private static isLive(refund: RefundRecord): boolean {
    // Failed refunds are also soft-deleted, which `list` leaves out
    return refund.status?.toLowerCase() !== "failed"
  }

  /** Whether the Medusa refund with this key is pending or succeeded. */
  async isLive(key: string): Promise<boolean | undefined> {
    const refund = await this.find(key)
    return refund === undefined ? undefined : Boolean(refund && MedusaRefunds.isLive(refund))
  }

  /** The total of the other pending or succeeded refunds of the payment of the refund `ownKey`. */
  async othersTotal(ownKey: string): Promise<number | undefined> {
    const own = await this.find(ownKey)
    if (!own?.payment_id) {
      return undefined
    }
    try {
      const refunds = await this.resolveService()!.list({ payment_id: own.payment_id })
      return refunds
        .filter((r) => r.id !== own.id && MedusaRefunds.isLive(r))
        .reduce((sum, r) => sum + new BigNumber(r.raw_amount ?? r.amount).numeric, 0)
    } catch {
      return undefined
    }
  }
}
