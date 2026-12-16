/**
 * Brazilian CPF (11 digits) and CNPJ (14 characters) normalization, mod-11 checksum validation,
 * and log masking utilities.
 *
 * Since July 2026 the Receita Federal issues alphanumeric CNPJs: the first 12 characters may be
 * letters or digits, and the last 2 remain numeric check digits.
 */

/** Removes punctuation and whitespace, and upper-cases the letters of alphanumeric CNPJs. */
export function stripCpfCnpj(value: string): string {
  return value.replace(/[^0-9A-Za-z]/g, "").toUpperCase()
}

export function isValidCpf(raw: string): boolean {
  const digits = stripCpfCnpj(raw)
  if (!/^\d{11}$/.test(digits)) {
    return false
  }
  if (/^(\d)\1{10}$/.test(digits)) {
    return false
  }

  let sum = 0
  for (let i = 0; i < 9; i++) {
    sum += Number(digits[i]) * (10 - i)
  }
  let remainder = (sum * 10) % 11
  if (remainder === 10) {
    remainder = 0
  }
  if (remainder !== Number(digits[9])) {
    return false
  }

  sum = 0
  for (let i = 0; i < 10; i++) {
    sum += Number(digits[i]) * (11 - i)
  }
  remainder = (sum * 10) % 11
  if (remainder === 10) {
    remainder = 0
  }
  return remainder === Number(digits[10])
}

export function isValidCnpj(raw: string): boolean {
  const digits = stripCpfCnpj(raw)
  if (!/^[0-9A-Z]{12}\d{2}$/.test(digits)) {
    return false
  }
  if (/^(\d)\1{13}$/.test(digits)) {
    return false
  }

  const calcDigit = (slice: string, weights: number[]): number => {
    let sum = 0
    for (let i = 0; i < weights.length; i++) {
      // Official rule: each character is worth its ASCII code minus 48 ("0" = 0, "A" = 17)
      sum += (slice.charCodeAt(i) - 48) * weights[i]
    }
    const rem = sum % 11
    return rem < 2 ? 0 : 11 - rem
  }

  const d1 = calcDigit(digits.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  if (d1 !== Number(digits[12])) {
    return false
  }

  const d2 = calcDigit(digits.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return d2 === Number(digits[13])
}

export function isValidCpfCnpj(raw: string): boolean {
  const digits = stripCpfCnpj(raw)
  if (digits.length === 11) {
    return isValidCpf(digits)
  }
  if (digits.length === 14) {
    return isValidCnpj(digits)
  }
  return false
}

/**
 * Validates and returns the CPF or CNPJ without punctuation, or `null` if invalid.
 */
export function normalizeCpfCnpj(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") {
    return null
  }
  const digits = stripCpfCnpj(raw)
  return isValidCpfCnpj(digits) ? digits : null
}

/**
 * Masks CPF/CNPJ for safe logging (never logs raw Brazilian tax IDs).
 */
export function maskCpfCnpj(raw?: string | null): string {
  if (!raw) {
    return "[EMPTY]"
  }
  const digits = stripCpfCnpj(raw)
  if (digits.length === 11) {
    return `***.***.***-${digits.slice(-2)}`
  }
  if (digits.length === 14) {
    return `**.***.***/****-${digits.slice(-2)}`
  }
  return "[REDACTED]"
}
