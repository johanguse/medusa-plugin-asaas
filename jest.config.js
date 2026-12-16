const isIntegration = process.env.TEST_TYPE === "integration:http"

/** @type {import('jest').Config} */
module.exports = {
  // Resolves and compiles the ESM-only dependencies of a running Medusa application
  ...(isIntegration ? { preset: "@medusajs/test-utils" } : {}),
  testEnvironment: "node",
  roots: isIntegration ? ["<rootDir>/integration-tests"] : ["<rootDir>/src"],
  testMatch: ["**/*.spec.ts", "**/*.smoke.ts"],
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json"],
  transform: {
    "^.+\\.[tj]sx?$": [
      "@swc/jest",
      {
        jsc: {
          parser: { syntax: "typescript", decorators: true },
          target: "es2021",
        },
      },
    ],
  },
  clearMocks: true,
  collectCoverageFrom: [
    "src/**/*.ts",
    "!src/admin/**",
    "!src/**/__tests__/**",
    "!src/providers/asaas/types/**",
  ],
}
