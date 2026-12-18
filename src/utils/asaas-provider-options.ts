import { ConfigModule } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { AsaasBoletoProviderService } from "../providers/asaas/services/asaas-boleto"
import { AsaasCreditCardProviderService } from "../providers/asaas/services/asaas-credit-card"
import { AsaasHostedProviderService } from "../providers/asaas/services/asaas-hosted"
import { AsaasPixProviderService } from "../providers/asaas/services/asaas-pix"
import { AsaasOptions } from "../providers/asaas/types/options"

const IDENTIFIERS = [
  AsaasHostedProviderService,
  AsaasPixProviderService,
  AsaasBoletoProviderService,
  AsaasCreditCardProviderService,
].map(({ identifier }) => identifier)

type ProviderConfig = { id?: string; options?: AsaasOptions }

/**
 * The options an Asaas payment provider was registered with in `medusa-config`, for code outside
 * the provider (routes, jobs) that can't resolve it.
 *
 * @param providerId e.g. `pp_asaas-pix_asaas`, with or without the `pp_` prefix.
 */
export function getAsaasProviderOptions(
  configModule: ConfigModule,
  providerId: string
): AsaasOptions | undefined {
  const fullId = providerId.startsWith("pp_") ? providerId : `pp_${providerId}`
  const paymentModule = configModule.modules?.[Modules.PAYMENT] as
    | { options?: { providers?: ProviderConfig[] } }
    | undefined
  return paymentModule?.options?.providers?.find(
    ({ id }) => id && IDENTIFIERS.some((identifier) => fullId === `pp_${identifier}_${id}`)
  )?.options
}
