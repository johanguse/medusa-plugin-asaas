/**
 * Detection of raw card data in payment session input.
 *
 * Medusa writes the `data` of a payment session to Postgres BEFORE calling the payment provider,
 * and returns it from the Store API. So raw card data must be rejected before it reaches Medusa,
 * which `src/api/store/payment-collections/middlewares.ts` does, and the provider never accepts it.
 */

const SECURITY_CODE_KEYS = new Set(["ccv", "cvv", "cvc", "securitycode"])
const CARD_NUMBER_KEYS = new Set(["number", "cardnumber", "creditcardnumber", "pan"])
const HOLDER_INFO_KEYS = new Set(["creditcardholderinfo"])

/**
 * Whether `value` holds a full card number, a security code, or the card holder's personal data,
 * at any depth. Masked summaries (brand, last 4 digits) and tokens are not raw card data.
 */
export function containsRawCardData(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(containsRawCardData)
  }
  if (!value || typeof value !== "object") {
    return false
  }

  return Object.entries(value).some(([key, item]) => {
    const normalizedKey = key.toLowerCase().replace(/[_-]/g, "")
    const text = typeof item === "string" || typeof item === "number" ? String(item).trim() : ""

    if (SECURITY_CODE_KEYS.has(normalizedKey) && text) {
      return true
    }
    if (CARD_NUMBER_KEYS.has(normalizedKey) && /^\d{13,19}$/.test(text.replace(/[\s-]/g, ""))) {
      return true
    }
    if (HOLDER_INFO_KEYS.has(normalizedKey) && item) {
      return true
    }
    return containsRawCardData(item)
  })
}
