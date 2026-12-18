import { ConfigModule } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { getAsaasProviderOptions } from "../asaas-provider-options"

const configModule = {
  modules: {
    [Modules.PAYMENT]: {
      options: {
        providers: [
          { id: "stripe", options: { apiKey: "sk_test" } },
          { id: "asaas", options: { webhookToken: "default" } },
          { id: "preauth", options: { webhookToken: "preauth" } },
        ],
      },
    },
  },
} as unknown as ConfigModule

describe("getAsaasProviderOptions", () => {
  it("finds the options of every Asaas provider, with or without the pp_ prefix", () => {
    expect(getAsaasProviderOptions(configModule, "pp_asaas_asaas")?.webhookToken).toBe("default")
    expect(getAsaasProviderOptions(configModule, "asaas-pix_asaas")?.webhookToken).toBe("default")
    expect(
      getAsaasProviderOptions(configModule, "pp_asaas-credit-card_preauth")?.webhookToken
    ).toBe("preauth")
  })

  it("ignores other providers", () => {
    expect(getAsaasProviderOptions(configModule, "pp_stripe_stripe")).toBeUndefined()
    expect(getAsaasProviderOptions(configModule, "pp_asaas-other_asaas")).toBeUndefined()
    expect(getAsaasProviderOptions({ modules: {} } as ConfigModule, "pp_asaas_asaas")).toBeUndefined()
  })
})
