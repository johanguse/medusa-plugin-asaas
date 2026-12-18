import { MedusaError } from "@medusajs/framework/utils"
import { validateAsaasOptions } from "../core/provider-options"
import { AsaasOptions } from "../types/options"
import { VALID_OPTIONS } from "./mock-client"

describe("validateAsaasOptions", () => {
  const validate = (options: Partial<AsaasOptions>) => () =>
    validateAsaasOptions({ ...VALID_OPTIONS, ...options })

  it("accepts valid options", () => {
    expect(validate({})).not.toThrow()
  })

  it("rejects sandbox API key in production and production API key in sandbox", () => {
    expect(validate({ environment: "production" })).toThrow("cannot be used with")
    expect(validate({ apiKey: "$aact_prod_production_key_1234567890" })).toThrow(
      "cannot be used with"
    )
  })

  it("explains how to fix a key that .env expansion truncated", () => {
    // What ASAAS_API_KEY=$aact_hmlg_000Mzkw::1234-5678 becomes when '$' isn't escaped
    expect(validate({ apiKey: "::1234-5678-90ab" })).toThrow("escape every '$'")
    expect(validate({ apiKey: "" })).toThrow(MedusaError)
  })

  it("rejects weak webhookToken, whitespace, or webhookToken equal to apiKey", () => {
    expect(validate({ webhookToken: "too_short" })).toThrow(MedusaError)
    expect(
      validate({ webhookToken: "contains spaces and is longer than thirty two characters" })
    ).toThrow(MedusaError)
    expect(validate({ webhookToken: VALID_OPTIONS.apiKey })).toThrow(MedusaError)
  })

  it("accepts a strong remoteIpSecret, and nothing that reuses another secret", () => {
    expect(validate({ remoteIpSecret: "a_strong_random_remote_ip_secret_of_32_plus" })).not.toThrow()
    expect(validate({ remoteIpSecret: "too_short" })).toThrow(MedusaError)
    expect(validate({ remoteIpSecret: VALID_OPTIONS.webhookToken })).toThrow(MedusaError)
  })

  it("rejects out of range numbers", () => {
    expect(validate({ cardTimeoutMs: 30_000 })).toThrow(MedusaError)
    expect(validate({ unpaidGraceDays: -1 })).toThrow(MedusaError)
    expect(validate({ unpaidGraceDays: 31 })).toThrow(MedusaError)
  })
})
