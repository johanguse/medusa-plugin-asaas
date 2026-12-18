import { defineConfig, Modules } from "@medusajs/framework/utils"
import path from "path"

const provider = path.resolve(__dirname, "../../.medusa/server/src/providers/asaas")

const ASAAS_OPTIONS = {
  apiKey: "$aact_hmlg_integration_test_key",
  environment: "sandbox",
  webhookToken: "integration_test_webhook_token_at_least_32_characters",
  remoteIpSecret: "integration_test_remote_ip_secret_32_characters",
}

/** A Medusa application with the built plugin installed, the way the README explains. */
module.exports = defineConfig({
  projectConfig: {
    http: {
      storeCors: "*",
      adminCors: "*",
      authCors: "*",
      jwtSecret: "test",
      cookieSecret: "test",
    },
  },
  plugins: [{ resolve: "../..", options: {} }],
  modules: [
    {
      resolve: "@medusajs/medusa/payment",
      key: Modules.PAYMENT,
      options: {
        providers: [
          { resolve: provider, id: "asaas", options: ASAAS_OPTIONS },
          { resolve: provider, id: "preauth", options: { ...ASAAS_OPTIONS, capture: false } },
        ],
      },
    },
  ],
})
