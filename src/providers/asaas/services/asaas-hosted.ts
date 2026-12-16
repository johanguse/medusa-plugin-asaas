import { AsaasRequestBillingType } from "../types/asaas-api"
import { AsaasBaseProvider } from "../core/asaas-base"

/**
 * Unified / Hosted Asaas Invoice provider (`pp_asaas_asaas`).
 *
 * Uses `billingType: "UNDEFINED"` so the shopper can choose PIX, Boleto, or Credit Card
 * directly on the Asaas-hosted `invoiceUrl` page (keeping the merchant out of PAN scope).
 * Also serves as the canonical webhook receiver at `POST /hooks/payment/asaas_asaas`.
 */
export class AsaasHostedProviderService extends AsaasBaseProvider {
  static identifier = "asaas"

  get billingType(): AsaasRequestBillingType {
    return "UNDEFINED"
  }
}

export default AsaasHostedProviderService
