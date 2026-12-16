import { AsaasRequestBillingType } from "../types/asaas-api"
import { AsaasBaseProvider } from "../core/asaas-base"

/**
 * Native PIX payment provider (`pp_asaas-pix_asaas`).
 *
 * Creates an Asaas `PIX` charge and immediately fetches the dynamic QR Code (`encodedImage`),
 * Copy-and-Paste code (`payload`), and `expirationDate` via `GET /v3/payments/{id}/pixQrCode`.
 */
export class AsaasPixProviderService extends AsaasBaseProvider {
  static identifier = "asaas-pix"

  get billingType(): AsaasRequestBillingType {
    return "PIX"
  }
}

export default AsaasPixProviderService
