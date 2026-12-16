import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules, ProductStatus } from "@medusajs/framework/utils"
import {
  createInventoryLevelsWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/medusa/core-flows"

/** Seeds a store selling one R$ 100 product, with 10 units in stock, to Brazil. */
export async function seedStore(container: MedusaContainer) {
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const providers = await container.resolve(Modules.PAYMENT).listPaymentProviders({})
  const {
    result: [region],
  } = await createRegionsWorkflow(container).run({
    input: {
      regions: [
        {
          name: "Brasil",
          currency_code: "brl",
          countries: ["br"],
          payment_providers: providers.map((p) => p.id).filter((id) => id.startsWith("pp_asaas")),
        },
      ],
    },
  })

  const salesChannel = await container
    .resolve(Modules.SALES_CHANNEL)
    .createSalesChannels({ name: "Loja" })
  const apiKeys = container.resolve(Modules.API_KEY)
  const publishableKey = await apiKeys.createApiKeys({
    title: "store",
    type: "publishable",
    created_by: "test",
  })
  const secretKey = await apiKeys.createApiKeys({
    title: "admin",
    type: "secret",
    created_by: "test",
  })
  await linkSalesChannelsToApiKeyWorkflow(container).run({
    input: { id: publishableKey.id, add: [salesChannel.id] },
  })

  const {
    result: [product],
  } = await createProductsWorkflow(container).run({
    input: {
      products: [
        {
          title: "Camiseta",
          status: ProductStatus.PUBLISHED,
          options: [{ title: "Tamanho", values: ["M"] }],
          variants: [
            {
              title: "M",
              options: { Tamanho: "M" },
              manage_inventory: true,
              prices: [{ currency_code: "brl", amount: 100 }],
            },
          ],
          sales_channels: [{ id: salesChannel.id }],
        },
      ],
    },
  })

  const location = await container
    .resolve(Modules.STOCK_LOCATION)
    .createStockLocations({ name: "Estoque" })
  await link.create({
    [Modules.SALES_CHANNEL]: { sales_channel_id: salesChannel.id },
    [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
  })
  const { data: items } = await query.graph({ entity: "inventory_item", fields: ["id"] })
  await container
    .resolve(Modules.INVENTORY)
    .updateInventoryItems({ id: items[0].id, requires_shipping: false })
  await createInventoryLevelsWorkflow(container).run({
    input: {
      inventory_levels: [
        { inventory_item_id: items[0].id, location_id: location.id, stocked_quantity: 10 },
      ],
    },
  })

  return {
    regionId: region.id,
    variantId: product.variants[0].id,
    storeHeaders: { "x-publishable-api-key": publishableKey.token },
    adminHeaders: { Authorization: `Basic ${Buffer.from(`${secretKey.token}:`).toString("base64")}` },
  }
}
