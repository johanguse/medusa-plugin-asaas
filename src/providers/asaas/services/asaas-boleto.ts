import { AsaasRequestBillingType } from "../types/asaas-api"
import { AsaasBaseProvider } from "../core/asaas-base"

/**
 * Native Boleto Bancário payment provider (`pp_asaas-boleto_asaas`).
 *
 * Creates an Asaas `BOLETO` charge with `boletoDueDays` and fetches the digitable line
 * (`identificationField`), `nossoNumero`, and `barCode` via `GET /v3/payments/{id}/identificationField`.
 */
export class AsaasBoletoProviderService extends AsaasBaseProvider {
  static identifier = "asaas-boleto"

  get billingType(): AsaasRequestBillingType {
    return "BOLETO"
  }
}

export default AsaasBoletoProviderService
