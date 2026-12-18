import { MedusaError } from "@medusajs/framework/utils"
import {
  ASAAS_BASE_URLS,
  AsaasEnvironment,
  AsaasOptions,
  ResolvedAsaasOptions,
} from "../types/options"

export function resolveAsaasOptions(options: AsaasOptions): ResolvedAsaasOptions {
  const environment: AsaasEnvironment = options.environment ?? "sandbox"
  return {
    apiKey: options.apiKey,
    environment,
    baseUrl: ASAAS_BASE_URLS[environment],
    webhookToken: options.webhookToken,
    userAgent: options.userAgent ?? "medusa-plugin-asaas/0.1.0",
    capture: options.capture ?? true,
    asyncOrderPlacement: options.asyncOrderPlacement ?? true,
    boletoDueDays: options.boletoDueDays ?? 3,
    pixExpirationSeconds: options.pixExpirationSeconds ?? 3600,
    expireUnpaidPayments: options.expireUnpaidPayments ?? true,
    unpaidGraceDays: options.unpaidGraceDays ?? 4,
    maxInstallments: options.maxInstallments ?? 12,
    minInstallmentValue: options.minInstallmentValue ?? 5,
    defaultTimeoutMs: options.defaultTimeoutMs ?? 15_000,
    cardTimeoutMs: Math.max(options.cardTimeoutMs ?? 60_000, 60_000),
    notificationDisabled: options.notificationDisabled ?? false,
  }
}

export function validateAsaasOptions(options: Record<string, unknown>): void {
  const apiKey = options.apiKey
  if (typeof apiKey !== "string" || apiKey.trim().length < 10) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Asaas provider requires a valid non-empty `apiKey`."
    )
  }

  // Medusa loads .env files with variable expansion, so an unescaped "$aact_..." key silently
  // becomes an empty or truncated string
  if (!apiKey.startsWith("$aact_")) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Asaas `apiKey` must start with '$aact_'. In .env files, escape every '$' in the key: ASAAS_API_KEY=\\$aact_..."
    )
  }

  const environment = (options.environment ?? "sandbox") as string
  if (environment !== "sandbox" && environment !== "production") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Asaas `environment` must be either 'sandbox' or 'production'."
    )
  }

  // Boot guard: prevent deploying sandbox keys to production (or vice versa)
  if (environment === "production" && apiKey.startsWith("$aact_hmlg_")) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Asaas sandbox API key ($aact_hmlg_) cannot be used with environment='production'."
    )
  }
  if (environment === "sandbox" && apiKey.startsWith("$aact_prod_")) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Asaas production API key ($aact_prod_) cannot be used with environment='sandbox'."
    )
  }

  const webhookToken = options.webhookToken
  if (
    typeof webhookToken !== "string" ||
    webhookToken.length < 32 ||
    webhookToken.length > 255 ||
    /\s/.test(webhookToken)
  ) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Asaas `webhookToken` is required, must be 32-255 characters long, and contain no whitespace."
    )
  }

  if (webhookToken === apiKey) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Asaas `webhookToken` must NOT be equal to `apiKey`."
    )
  }

  const remoteIpSecret = options.remoteIpSecret
  if (remoteIpSecret !== undefined) {
    if (
      typeof remoteIpSecret !== "string" ||
      remoteIpSecret.length < 32 ||
      remoteIpSecret.length > 255 ||
      /\s/.test(remoteIpSecret)
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `remoteIpSecret` must be 32-255 characters long and contain no whitespace."
      )
    }
    if (remoteIpSecret === apiKey || remoteIpSecret === webhookToken) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `remoteIpSecret` must NOT be equal to `apiKey` or `webhookToken`."
      )
    }
  }

  if (options.cardTimeoutMs !== undefined) {
    if (typeof options.cardTimeoutMs !== "number" || options.cardTimeoutMs < 60_000) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `cardTimeoutMs` must be at least 60000ms (60 seconds)."
      )
    }
  }

  if (options.defaultTimeoutMs !== undefined) {
    if (
      typeof options.defaultTimeoutMs !== "number" ||
      options.defaultTimeoutMs < 1_000 ||
      options.defaultTimeoutMs > 60_000
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `defaultTimeoutMs` must be between 1000 and 60000ms."
      )
    }
  }

  if (options.boletoDueDays !== undefined) {
    if (
      typeof options.boletoDueDays !== "number" ||
      !Number.isInteger(options.boletoDueDays) ||
      options.boletoDueDays < 0 ||
      options.boletoDueDays > 90
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `boletoDueDays` must be an integer between 0 and 90."
      )
    }
  }

  if (options.pixExpirationSeconds !== undefined) {
    if (
      typeof options.pixExpirationSeconds !== "number" ||
      !Number.isInteger(options.pixExpirationSeconds) ||
      options.pixExpirationSeconds < 60
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `pixExpirationSeconds` must be an integer >= 60."
      )
    }
  }

  if (options.unpaidGraceDays !== undefined) {
    if (
      typeof options.unpaidGraceDays !== "number" ||
      !Number.isInteger(options.unpaidGraceDays) ||
      options.unpaidGraceDays < 0 ||
      options.unpaidGraceDays > 30
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `unpaidGraceDays` must be an integer between 0 and 30."
      )
    }
  }

  if (options.maxInstallments !== undefined) {
    if (
      typeof options.maxInstallments !== "number" ||
      !Number.isInteger(options.maxInstallments) ||
      options.maxInstallments < 1 ||
      options.maxInstallments > 21
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `maxInstallments` must be an integer between 1 and 21."
      )
    }
  }

  if (options.minInstallmentValue !== undefined) {
    if (typeof options.minInstallmentValue !== "number" || options.minInstallmentValue < 5) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Asaas `minInstallmentValue` must be at least 5 (BRL)."
      )
    }
  }
}
