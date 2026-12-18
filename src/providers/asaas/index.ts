import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import { AsaasBoletoProviderService } from "./services/asaas-boleto"
import { AsaasCreditCardProviderService } from "./services/asaas-credit-card"
import { AsaasPixProviderService } from "./services/asaas-pix"
import { AsaasHostedProviderService } from "./services/asaas-hosted"

export default ModuleProvider(Modules.PAYMENT, {
  services: [
    AsaasHostedProviderService,
    AsaasPixProviderService,
    AsaasBoletoProviderService,
    AsaasCreditCardProviderService,
  ],
})

export {
  AsaasHostedProviderService,
  AsaasPixProviderService,
  AsaasBoletoProviderService,
  AsaasCreditCardProviderService,
}
export * from "./types/options"
export * from "./types/asaas-api"
export * from "./types/session-data"
export { AsaasApiError, AsaasClient, AsaasUnknownOutcomeError } from "./core/asaas-client"
export { ASAAS_ATTENTION_REQUIRED } from "./core/attention"
export type { AsaasAttentionRequired } from "./core/attention"
export {
  isValidCnpj,
  isValidCpf,
  isValidCpfCnpj,
  maskCpfCnpj,
  normalizeCpfCnpj,
  stripCpfCnpj,
} from "./utils/cpf-cnpj"
