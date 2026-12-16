import { MedusaError } from "@medusajs/framework/utils"
import { AsaasApiError, AsaasUnknownOutcomeError } from "./asaas-client"

/**
 * Maps Asaas client/API errors to structured `MedusaError` instances without leaking
 * internal tokens, raw card details, or unsafe refusal codes.
 */
export function mapAsaasErrorToMedusaError(err: unknown): MedusaError {
  if (err instanceof MedusaError) {
    return err
  }

  if (err instanceof AsaasUnknownOutcomeError) {
    return new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      err.message
    )
  }

  if (err instanceof AsaasApiError) {
    const code = err.code ?? "asaas_error"
    switch (err.status) {
      case 400:
      case 422: {
        // Asaas returns generic message for invalid_creditCard for security; preserve generic UX
        if (code === "invalid_creditCard") {
          return new MedusaError(
            MedusaError.Types.INVALID_DATA,
            "Credit card transaction was not authorized. Verify card details and try again."
          )
        }
        return new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Asaas validation error (${code}): ${err.message}`
        )
      }
      case 401:
        return new MedusaError(
          MedusaError.Types.UNAUTHORIZED,
          `Asaas authentication failed (${code}): verify API key and environment configuration.`
        )
      case 403:
        return new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Asaas access denied (${code}): check account permissions, tokenization enablement, or IP allowlist.`
        )
      case 404:
        return new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `Asaas resource not found (${code}): ${err.message}`
        )
      default:
        return new MedusaError(
          MedusaError.Types.UNEXPECTED_STATE,
          `Asaas gateway error (HTTP ${err.status}, ${code}): ${err.message}`
        )
    }
  }

  const message = err instanceof Error ? err.message : "Unexpected Asaas payment error"
  return new MedusaError(MedusaError.Types.UNEXPECTED_STATE, message)
}
