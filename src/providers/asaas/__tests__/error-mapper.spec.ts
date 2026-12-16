import { MedusaError } from "@medusajs/framework/utils"
import { AsaasApiError, AsaasUnknownOutcomeError } from "../core/asaas-client"
import { mapAsaasErrorToMedusaError } from "../core/error-mapper"

describe("error-mapper", () => {
  it("maps AsaasApiError statuses and AsaasUnknownOutcomeError cleanly", () => {
    const declined = mapAsaasErrorToMedusaError(
      new AsaasApiError(400, [{ code: "invalid_creditCard", description: "internal reason" }])
    )
    expect(declined).toBeInstanceOf(MedusaError)
    expect(declined.type).toBe(MedusaError.Types.INVALID_DATA)
    expect(declined.message).not.toContain("internal reason")

    const unauth = mapAsaasErrorToMedusaError(new AsaasApiError(401, []))
    expect(unauth.type).toBe(MedusaError.Types.UNAUTHORIZED)

    const forbidden = mapAsaasErrorToMedusaError(new AsaasApiError(403, []))
    expect(forbidden.type).toBe(MedusaError.Types.NOT_ALLOWED)

    const notFound = mapAsaasErrorToMedusaError(new AsaasApiError(404, []))
    expect(notFound.type).toBe(MedusaError.Types.NOT_FOUND)

    const unknown = mapAsaasErrorToMedusaError(
      new AsaasUnknownOutcomeError("POST /payments", new Error("timeout"))
    )
    expect(unknown.type).toBe(MedusaError.Types.UNEXPECTED_STATE)
  })
})
