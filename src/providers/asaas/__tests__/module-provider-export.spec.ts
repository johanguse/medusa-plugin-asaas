import { AbstractPaymentProvider } from "@medusajs/framework/utils"
import asaasModuleProvider, {
  AsaasBoletoProviderService,
  AsaasCreditCardProviderService,
  AsaasPixProviderService,
  AsaasHostedProviderService,
} from "../index"

describe("medusa-plugin-asaas ModuleProvider registration", () => {
  it("exports all 4 payment provider services with expected Medusa identifiers", () => {
    expect(asaasModuleProvider).toBeDefined()
    expect(asaasModuleProvider.services).toHaveLength(4)

    const identifiers = [
      AsaasHostedProviderService.identifier,
      AsaasPixProviderService.identifier,
      AsaasBoletoProviderService.identifier,
      AsaasCreditCardProviderService.identifier,
    ]

    expect(identifiers).toEqual([
      "asaas",
      "asaas-pix",
      "asaas-boleto",
      "asaas-credit-card",
    ])

    const validOptions = {
      apiKey: "$aact_hmlg_valid_sandbox_key_1234567890",
      environment: "sandbox" as const,
      webhookToken: "a_very_strong_random_webhook_token_with_32_plus_chars",
    }

    for (const ServiceClass of [
      AsaasHostedProviderService,
      AsaasPixProviderService,
      AsaasBoletoProviderService,
      AsaasCreditCardProviderService,
    ]) {
      const instance = new ServiceClass({}, validOptions)
      expect(AbstractPaymentProvider.isPaymentProvider(instance)).toBe(true)
      expect(instance.getIdentifier()).toBe(ServiceClass.identifier)
    }
  })
})
