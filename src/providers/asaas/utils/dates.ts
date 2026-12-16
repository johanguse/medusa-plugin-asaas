/**
 * Asaas dates are Brazilian calendar dates. Brazil has had no daylight saving time since 2019,
 * so Brasília time is always UTC-3.
 */
const BRASILIA_OFFSET_MS = 3 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** `YYYY-MM-DD` of the given instant in Brasília. */
export function toBrazilianDate(instant: Date): string {
  return new Date(instant.getTime() - BRASILIA_OFFSET_MS).toISOString().slice(0, 10)
}

/** `YYYY-MM-DD` in Brasília, `daysFromNow` days from now. */
export function formatDueDate(daysFromNow: number): string {
  return toBrazilianDate(new Date(Date.now() + daysFromNow * DAY_MS))
}

/** The last second of a Brazilian calendar date, plus a number of days. */
export function endOfBrazilianDay(date: string, plusDays = 0): Date {
  return new Date(new Date(`${date}T23:59:59-03:00`).getTime() + plusDays * DAY_MS)
}

export function parseAsaasDateTime(value: string): Date | undefined {
  const date = new Date(`${value.trim().replace(" ", "T")}-03:00`)
  return Number.isNaN(date.getTime()) ? undefined : date
}
