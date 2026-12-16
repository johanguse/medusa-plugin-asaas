import { BigNumberInput } from "@medusajs/framework/types"
import { BigNumber, MedusaError } from "@medusajs/framework/utils"
import { AsaasPaymentRefundItem } from "../types/asaas-api"

/** Tolerance for comparing BRL amounts held as floats. */
export const AMOUNT_EPSILON = 0.001

/**
 * Medusa v2 stores monetary amounts in major units as-is (e.g. R$ 149.90 = 149.90).
 * Asaas API v3 also expects major units. NEVER multiply or divide by 100.
 */
export function toAsaasAmount(amount: BigNumberInput): number {
  const numeric = new BigNumber(amount).numeric
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Payment amount must be a positive number."
    )
  }
  return Math.round(numeric * 100) / 100
}

export function sumRefunds(refunds?: AsaasPaymentRefundItem[] | null): number {
  return (refunds ?? [])
    .filter((r) => r.status.toUpperCase() !== "CANCELLED")
    .reduce((sum, r) => sum + r.value, 0)
}
