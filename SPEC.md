# Technical Specification: MedusaJS v2 Asaas Payment Plugin (`medusa-plugin-asaas`)

- **Status:** v1.3 — revised after running v1.2 in a real Medusa application (see [Revision 1.3](#revision-13))
- **Target Framework:** MedusaJS `>=2.18.0` (`@medusajs/framework`, `@medusajs/medusa`)
- **External Provider:** Asaas API v3 (`https://api.asaas.com/v3` / `https://api-sandbox.asaas.com/v3`)
- **Distribution:** Public unscoped npm package (`medusa-plugin-asaas`)
- **Package Manager:** `npm` (compatible with `bun`)
- **Skills Referenced:** `building-with-medusa`, `building-admin-dashboard-customizations`, `building-storefronts`, `medusa-payments`, `medusa-plugins`, `medusa-testing`, `codee-spec-review-medusa`, `asaas-payments`

---

## Revision 1.3

v1.2 was designed and tested against the provider interface alone. Running it inside Medusa 2.24 showed that some of its assumptions about Medusa and Asaas were wrong. This is what changed and why:

| v1.2 assumption | What really happens | v1.3 |
| :--- | :--- | :--- |
| The provider can keep card data out of the database by not returning it | Medusa stores the session `data` **before** calling the provider, and deep-merges what it returns | Cards are tokenized by `POST /store/asaas/credit-cards`. A middleware rejects raw card data in payment sessions |
| Cards can be charged by `initiatePayment` | Sessions are discarded when the cart total or payment method changes, leaving the shopper charged without an order | Cards are charged by `authorizePayment`, the last step of completing a cart |
| `deletePayment` can trust the stored status and ignore paid charges | Medusa then deletes the only link to the money | It reads the live status and throws `payment_session_already_paid`, as Medusa's Stripe provider does |
| `createAccountHolder` receives the CPF | Medusa calls it without the checkout `data`, so logged-in customers couldn't pay | Returns no account holder while the CPF is unknown |
| `payment.value` is the total of an installment plan | It's the value of one installment | Totals and refunds come from `/v3/installments/{id}` |
| Returning `authorized` for unpaid PIX/Boleto is harmless | Unpaid orders look authorized | Returns `pending_authorization` (Medusa 2.18+) |
| `PAYMENT_OVERDUE` → `CANCELED` cancels the order | Medusa ignores `CANCELED` and `FAILED` webhook actions | A scheduled job expires unpaid payments and cancels their orders |
| `pixExpirationSeconds` limits the QR code | QR codes last 12 months after the due date | The same job deletes the charge |
| Asaas can't refund Boletos by API | `POST /v3/payments/{id}/bankSlip/refund` requests it | Supported, for the full amount |
| Throwing on an invalid webhook token replies `401` | Medusa replies `200` before calling the provider | A middleware verifies the token |
| A CPF identifies a customer | Anyone can type someone else's CPF | Customers are matched by CPF **and** email |
| CNPJs are numeric | Alphanumeric CNPJs are issued since July 2026 | Both are accepted |

---

## 1. Executive Summary & Architectural Decision

### 1.1 Goal
Provide an open-source, production-grade, drop-in **Asaas payment integration for MedusaJS v2** that any developer or merchant in Brazil can install via npm, configure in `medusa-config.ts`, enable per Region in Medusa Admin, and use to accept **PIX**, **Boleto Bancário**, **Credit Card** (with installments, pre-authorization/capture, and saved cards), and **Asaas Hosted Invoice / Checkout**.

### 1.2 Why a Medusa v2 Plugin with a Payment Module Provider (Not a Standalone Custom Module)
In MedusaJS v2, there are three extension mechanisms:

| Mechanism | Purpose | Distributable via npm? | Integrates with Core Checkout/Cart/Order/Admin? |
| :--- | :--- | :--- | :--- |
| **Custom Module** | Project-specific domain data models + CRUD service | Not standalone | No — requires custom links, workflows, and API routes |
| **Module Provider** (`AbstractPaymentProvider`) | Pluggable backend for Medusa's built-in Payment Module | Yes (inside a plugin) | **Yes** — native Cart/Checkout/Order/Region/Refund/Capture/Webhook support |
| **Medusa Plugin** | Reusable npm package bundling Providers, Modules, Workflows, Routes, and Admin UI | **Yes** | **Yes** — built with `medusa plugin:build` |

**Decision:** Build a **Medusa v2 Plugin** (`medusa-plugin-asaas`) that ships:
1. A **Payment Module Provider** (`src/providers/asaas/`) implementing Medusa's `AbstractPaymentProvider` with **4 registered payment services** (following Medusa's official `@medusajs/medusa/payment-stripe` multi-service pattern).
2. An **Admin Dashboard Widget** (`src/admin/widgets/asaas-payment-widget.tsx`) on the Order Detail page to display Asaas payment metadata (Asaas Payment ID, billing type, Boleto PDF/barcode, PIX status, installments, invoice link) using existing core Order data.
3. A **Store API route** that tokenizes cards, **middlewares** that keep card data out of payment sessions and verify webhooks, and a **scheduled job** and **subscriber** that expire unpaid charges. **Zero custom database tables.**

> **Canonical Mechanism Reuse:** Because Medusa's core Payment Module already persists `PaymentCollection`, `PaymentSession.data`, `Payment.data`, `AccountHolder.data`, and exposes `POST /hooks/payment/:provider`, `POST /admin/payments/:id/capture`, `POST /admin/payments/:id/refund`, and `completeCartWorkflow` / `processPaymentWorkflow`, we avoid unnecessary custom modules, migrations, or custom mutation routes.

---

## 2. Package Layout, Naming & Distribution Contract

### 2.1 Directory Structure
Built strictly for Medusa v2.3+ (`medusa plugin:build` compiling into `.medusa/server`):

```text
medusa-plugin-asaas/
├── src/
│   ├── providers/
│   │   └── asaas/
│   │       ├── index.ts                      # ModuleProvider(Modules.PAYMENT, { services: [...] })
│   │       ├── core/
│   │       │   ├── asaas-base.ts             # AbstractPaymentProvider: payment lifecycle shared by the 4 services
│   │       │   ├── charges.ts                # Find, capture, refund, and release charges and installment plans
│   │       │   ├── account-holders.ts        # Asaas customers of Medusa customers + card tokenization
│   │       │   ├── webhooks.ts               # Token verification + Asaas event -> Medusa action
│   │       │   ├── session-mapper.ts         # Checkout input and Asaas charge <-> PaymentSession.data
│   │       │   ├── provider-options.ts       # Options validation + defaults
│   │       │   ├── asaas-client.ts           # Typed HTTP client for Asaas API v3
│   │       │   ├── customer-resolver.ts      # CPF/CNPJ + email lookup/create logic
│   │       │   ├── status-mapper.ts          # Asaas status/event <-> Medusa status/action
│   │       │   └── error-mapper.ts           # Asaas errors -> MedusaError
│   │       ├── services/
│   │       │   ├── asaas-hosted.ts           # Hosted Invoice (billingType: UNDEFINED)
│   │       │   ├── asaas-pix.ts              # PIX provider (billingType: PIX)
│   │       │   ├── asaas-boleto.ts           # Boleto provider (billingType: BOLETO)
│   │       │   └── asaas-credit-card.ts      # Credit Card provider (billingType: CREDIT_CARD)
│   │       ├── types/
│   │       │   ├── options.ts                # Plugin/provider config types
│   │       │   ├── asaas-api.ts              # Asaas API v3 request/response DTOs
│   │       │   └── session-data.ts           # Typed PaymentSession.data & Payment.data contract
│   │       ├── utils/                        # Helpers that don't depend on core/
│   │       │   ├── amounts.ts                # Medusa amounts -> Asaas amounts, refund totals
│   │       │   ├── card-data.ts              # Raw card data detection
│   │       │   ├── cpf-cnpj.ts               # Normalization + checksum validation
│   │       │   ├── dates.ts                  # Brazilian calendar dates
│   │       │   └── remote-ip.ts              # Public IP validation
│   │       └── __tests__/                    # Unit tests + sandbox.smoke.ts
│   ├── api/
│   │   ├── middlewares.ts
│   │   ├── hooks/middlewares.ts              # 401 to webhooks with an invalid token
│   │   └── store/
│   │       ├── asaas/credit-cards/           # Card tokenization route
│   │       └── payment-collections/          # Rejects raw card data in Medusa's payment session routes
│   ├── jobs/expire-asaas-payments.ts         # Expires unpaid charges and their orders
│   ├── subscribers/asaas-order-canceled.ts   # Deletes the unpaid charge of a canceled order
│   ├── workflows/expire-asaas-payment-session.ts
│   └── admin/
│       ├── lib/
│       │   └── sdk.ts                        # Standard Medusa JS SDK session client
│       └── widgets/
│           └── asaas-payment-widget.tsx      # Order details side widget (read-only)
├── integration-tests/
│   ├── app/medusa-config.ts                  # Medusa application with the built plugin
│   ├── helpers/                              # In-memory Asaas API + store seed
│   └── http/
│       └── asaas-payment-flow.spec.ts        # medusaIntegrationTestRunner + mocked Asaas API
├── package.json
├── tsconfig.json
├── jest.config.js
├── README.md
└── SPEC.md
```

### 2.2 `package.json` Contract (Medusa v2.3+ Plugin Standard)
```json
{
  "name": "medusa-plugin-asaas",
  "version": "0.1.0",
  "description": "Asaas payment provider plugin for MedusaJS v2 (PIX, Boleto, Credit Card, Hosted Checkout)",
  "keywords": [
    "medusa",
    "medusa-plugin",
    "medusa-plugin-payment",
    "asaas",
    "pix",
    "boleto",
    "brazil"
  ],
  "license": "MIT",
  "exports": {
    "./package.json": "./package.json",
    "./providers/*": "./.medusa/server/src/providers/*/index.js",
    "./admin": {
      "import": "./.medusa/server/src/admin/index.mjs",
      "require": "./.medusa/server/src/admin/index.js",
      "default": "./.medusa/server/src/admin/index.js"
    },
    "./*": "./.medusa/server/src/*.js"
  },
  "files": [
    ".medusa/server"
  ],
  "scripts": {
    "build": "medusa plugin:build",
    "dev": "medusa plugin:develop",
    "test:unit": "jest --testPathPattern='src/.*\\.spec\\.ts$'",
    "test:integration": "TEST_TYPE=integration:http jest --testPathPattern='integration-tests/.*\\.spec\\.ts$'",
    "typecheck": "tsc --noEmit",
    "prepublishOnly": "npm run build"
  },
  "peerDependencies": {
    "@medusajs/framework": "^2.18.0",
    "@medusajs/medusa": "^2.18.0"
  },
  "devDependencies": {
    "@medusajs/cli": "^2.18.0",
    "@medusajs/framework": "^2.18.0",
    "@medusajs/js-sdk": "^2.18.0",
    "@medusajs/medusa": "^2.18.0",
    "@medusajs/test-utils": "^2.18.0",
    "@medusajs/ui": ">=4.0.0",
    "@tanstack/react-query": "^5.0.0",
    "jest": "^29.7.0",
    "@swc/core": "^1.7.28",
    "@swc/jest": "^0.2.36",
    "typescript": "^5.5.0"
  }
}
```

### 2.3 Consumer Configuration (`medusa-config.ts`)
Any MedusaJS v2 developer installs and configures the plugin in two blocks:

```ts
import { defineConfig, Modules } from "@medusajs/framework/utils"

export default defineConfig({
  plugins: [
    {
      resolve: "medusa-plugin-asaas",
      options: {},
    },
  ],
  modules: [
    {
      resolve: "@medusajs/medusa/payment",
      key: Modules.PAYMENT,
      options: {
        providers: [
          {
            resolve: "medusa-plugin-asaas/providers/asaas",
            id: "asaas",
            options: {
              apiKey: process.env.ASAAS_API_KEY!,
              environment: process.env.ASAAS_ENVIRONMENT ?? "sandbox",
              webhookToken: process.env.ASAAS_WEBHOOK_TOKEN!,
              userAgent: process.env.ASAAS_USER_AGENT ?? "medusa-plugin-asaas/0.1.0",
              capture: true,
              boletoDueDays: 3,
              pixExpirationSeconds: 3600,
              maxInstallments: 12,
              minInstallmentValue: 5,
              asyncOrderPlacement: true,
              defaultTimeoutMs: 15000,
              cardTimeoutMs: 60000,
            },
          },
        ],
      },
    },
  ],
})
```

---

## 3. Registered Payment Services & Provider IDs

Following Medusa's official Stripe provider pattern (`ModuleProvider(Modules.PAYMENT, { services: [...] })`), registering `id: "asaas"` automatically exposes **4 independently toggleable payment methods** in **Medusa Admin → Settings → Regions**:

| Service Class | `static identifier` | Medusa `provider_id` (`pp_{identifier}_{id}`) | Asaas `billingType` | Use Case |
| :--- | :--- | :--- | :--- | :--- |
| `AsaasHostedProviderService` | `asaas` | `pp_asaas_asaas` | `UNDEFINED` | Hosted Asaas Invoice/Checkout (customer chooses PIX/Boleto/Card on Asaas page — lowest PCI scope) + canonical webhook handler |
| `AsaasPixProviderService` | `asaas-pix` | `pp_asaas-pix_asaas` | `PIX` | Native storefront PIX QR Code + Copy-and-Paste (`payload`) |
| `AsaasBoletoProviderService` | `asaas-boleto` | `pp_asaas-boleto_asaas` | `BOLETO` | Native storefront Boleto PDF (`bankSlipUrl`) + digitable line (`identificationField`) |
| `AsaasCreditCardProviderService` | `asaas-credit-card` | `pp_asaas-credit-card_asaas` | `CREDIT_CARD` | Direct/transparent Credit Card with installments, pre-auth/capture, and saved `creditCardToken` |

Merchants can enable only the methods they want per Region (e.g., PIX + Credit Card, or Hosted Checkout only).

---

## 4. Provider Configuration & Validation (`AsaasOptions`)

`AsaasBaseProvider.validateOptions(options)` validates configuration at startup (fail-fast boot validation) and throws `MedusaError(MedusaError.Types.INVALID_DATA, ...)`:

| Option | Type | Required | Default | Validation / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `apiKey` | `string` | **Yes** | — | Non-empty Asaas API key (`$aact_hmlg_...` for sandbox, `$aact_prod_...` for production). **Boot check:** abort startup if `$aact_hmlg_` is used with `environment: "production"` or `$aact_prod_` with `environment: "sandbox"`. Never logged. |
| `environment` | `"sandbox" \| "production"` | No | `"sandbox"` | Selects `https://api-sandbox.asaas.com/v3` vs `https://api.asaas.com/v3`. Sandbox and production accounts/keys/webhooks are completely isolated. |
| `webhookToken` | `string` | **Yes** | — | Shared secret matched against `asaas-access-token` webhook header. Must be **32–255 characters**, contain **no whitespace**, and **MUST NOT equal `apiKey`** (enforced by Asaas webhook complexity rules). |
| `userAgent` | `string` | No | `"medusa-plugin-asaas/0.1.0"` | Format `<AppName>/<semver>`. Mandatory for root Asaas accounts created on/after 2024-06-13. |
| `capture` | `boolean` | No | `true` | Credit Card only: `true` = immediate capture (`authorizeOnly: false`); `false` = pre-authorization (`authorizeOnly: true`, 3-day default reserve, up to 25 days on eligible accounts) requiring `capturePayment`. |
| `asyncOrderPlacement` | `boolean` | No | `true` | PIX/Boleto/Hosted: `true` = `authorizePayment` returns `pending_authorization`, so Medusa places the order without a payment until the webhook confirms it; `false` = returns `pending`, and the cart can't be completed until then. |
| `boletoDueDays` | `number` | No | `3` | Integer `>= 0` and `<= 90`. Days from creation for Boleto `dueDate`. |
| `pixExpirationSeconds` | `number` | No | `3600` | Integer `>= 60`. Sets the PIX due date and `expires_at`. Asaas QR codes last 12 months after the due date, so the expiry job enforces it. |
| `expireUnpaidPayments` | `boolean` | No | `true` | Whether the expiry job deletes unpaid PIX/Boleto/Hosted charges and cancels their orders. |
| `unpaidGraceDays` | `number` | No | `4` | Integer `0..30`. Days after the due date before a Boleto or Hosted Invoice expires, since Boletos can take a few business days to be confirmed. |
| `maxInstallments` | `number` | No | `12` | Integer `1..21` (Asaas allows up to **21x for Visa & Mastercard** and **12x for other card brands**). |
| `minInstallmentValue` | `number` | No | `5` | Number `>= 5` (BRL). Minimum value per installment (Asaas floor is R$ 5.00). |
| `defaultTimeoutMs` | `number` | No | `15000` | Timeout in ms (`5000..60000`) for `GET`, PIX, Boleto, and customer calls. |
| `cardTimeoutMs` | `number` | No | `60000` | Timeout in ms (`>= 60000` enforced) for Credit Card calls (`POST /v3/payments` with a card token, captures, refunds, `tokenizeCreditCard`), per Asaas official minimum 60s requirement. |
| `remoteIpSecret` | `string` | No | - | Lets a storefront server pass `remote_ip` to `POST /store/asaas/credit-cards` with this secret in the `x-asaas-remote-ip-secret` header. Without it, the request IP is used. |
| `notificationDisabled` | `boolean` | No | `false` | Passed on Asaas customer creation. Recommended `true` when Medusa sends its own transactional emails, or `false` if relying on Asaas to email `invoiceUrl`/Boleto reminders. |

---

## 5. Money, Currency & Brazilian Compliance Semantics

### 5.1 Money Format (CRITICAL)
- **MedusaJS v2 stores prices in major currency units as-is** (e.g., `R$ 149.90` is `149.90`, **NOT** `14990` cents).
- **Asaas API v3 also expects major currency units** (`"value": 149.90`).
- **Rule:** NEVER multiply by 100 when sending to Asaas, and NEVER divide by 100 when reading from Asaas.
- Convert Medusa `BigNumberInput` via `Math.round(new BigNumber(amount).numeric * 100) / 100` (2 decimal places) before sending to Asaas, and wrap Asaas numeric responses in `new BigNumber(value)` when returning `WebhookActionResult`.

### 5.2 Currency Enforcement
- Asaas operates strictly in **Brazilian Real (`BRL`)**.
- `initiatePayment` MUST validate `input.currency_code.toLowerCase() === "brl"`. For any non-BRL currency, throw `MedusaError(MedusaError.Types.INVALID_DATA, "Asaas only supports BRL currency")`.
- Asaas minimum charge value is **R$ 5.00** (for Boleto/Card) — enforce `amount > 0` locally and surface Asaas API minimum validation errors cleanly with structured error codes.

### 5.3 CPF / CNPJ Resolution & Validation
Asaas requires a valid **Customer (`cus_...`)** with **`cpfCnpj`** on every charge.
1. **Normalization:** Strip punctuation and upper-case the letters of alphanumeric CNPJs.
2. **Validation:** Validate length (11 digits for CPF, 14 characters for CNPJ, where the first 12 may be letters) and official **mod-11 check digits** (rejecting known invalid repeated sequences like `00000000000`).
3. **Resolution Order in `CustomerResolver`:**
   1. If `context.account_holder?.data?.id` exists with the same `cpfCnpj`: use that `cus_...` ID. If it has no `cpfCnpj` yet, attach it with `PUT /v3/customers/{id}`.
   2. Otherwise, read `cpfCnpj` from (in precedence order):
      - `input.data?.cpf_cnpj` (explicitly passed from checkout payment session payload)
      - `context.customer?.metadata?.cpf_cnpj` or `context.customer?.metadata?.tax_id`
   3. If `cpfCnpj` is missing or invalid, throw `MedusaError(MedusaError.Types.INVALID_DATA, "A valid Brazilian CPF or CNPJ is required for Asaas payments")`.
   4. **Customer Deduplication (Asaas allows duplicate customers!):** A CPF is not proof of identity, so it's never enough to reuse a customer.
      - Registered customers: `AccountHolder.data.id` with the same document, then `GET /v3/customers?externalReference={customer.id}` with the same document.
      - Everyone: `GET /v3/customers?cpfCnpj={normalized}`, only if the email also matches and it isn't linked to another customer of the store.
      - Otherwise `POST /v3/customers`. On ambiguous timeout, re-query before retrying.
      - The document of an existing Asaas customer is never changed: paying with another one creates another customer.

---

## 6. `AbstractPaymentProvider` Method Specifications

All four services inherit from `AsaasBaseProvider extends AbstractPaymentProvider<AsaasOptions>`.

### 6.1 `PaymentSession.data` Contract (`AsaasSessionData`)
Stored in Medusa's `PaymentSession.data` and copied to `Payment.data` upon authorization. **Never store raw PAN (`creditCard.number`) or `ccv` in `data`!**

```ts
export interface AsaasSessionData {
  id: string                             // Asaas payment ID (pay_...)
  environment: "sandbox" | "production"  // Prevents cross-environment confusion on DB restores & shown in Admin widget
  customer_id: string                    // Asaas customer ID (cus_...)
  billing_type: string                   // Open string: "PIX" | "BOLETO" | "CREDIT_CARD" | "UNDEFINED" | etc.
  status: string                         // Open string: PENDING, RECEIVED, CONFIRMED, AUTHORIZED (omitted in OpenAPI enum!), OVERDUE, REFUNDED, etc.
  value: number                          // Gross amount charged (major units BRL)
  net_value?: number                     // Net amount after Asaas fees (major units BRL)
  due_date: string                       // YYYY-MM-DD
  confirmed_date?: string                // Credit card confirmation date (D+0)
  payment_date?: string
  credit_date?: string                   // Date funds settle in Asaas balance (D+32 for card)
  invoice_url?: string
  invoice_number?: string
  transaction_receipt_url?: string
  external_reference: string             // Medusa payment session ID (payses_...)
  // PIX-specific (populated for PIX)
  pix?: {
    encoded_image: string                // Base64 PNG QR Code
    payload: string                      // Pix Copia e Cola
    expiration_date: string              // ISO timestamp
  }
  // Boleto-specific (populated for BOLETO)
  boleto?: {
    bank_slip_url: string
    identification_field?: string        // Linha digitável
    nosso_numero?: string
    bar_code?: string
  }
  // Credit Card-specific (masked only — PCI-safe; never store PAN, CVV, or full creditCardHolderInfo)
  credit_card?: {
    brand?: string                       // Open string (VISA, MASTERCARD, ELO, UNKNOWN, etc.)
    last4?: string
    token?: string                       // Captured from payment.creditCard.creditCardToken when tokenization is enabled
    installment_id?: string
    installment_count?: number
    installment_value?: number
    authorized_only?: boolean
  }
  // Refund history mirror (note: Asaas refunds[] items have no id; correlate by date_created + value)
  refunds?: Array<{
    value: number
    status: string                       // PENDING | AWAITING_CRITICAL_ACTION_AUTHORIZATION | AWAITING_CUSTOMER_EXTERNAL_AUTHORIZATION | CANCELLED | DONE
    date_created?: string
    effective_date?: string
    end_to_end_identifier?: string       // PIX refund E2E ID
    transaction_receipt_url?: string
  }>
  // Chargeback snapshot (if any; preserve raw enum strings, never display raw enums to end users)
  chargeback?: {
    id?: string
    status?: string
    reason?: string
    dispute_status?: string
    deadline_to_send_dispute_documents?: string
  }
}
```

### 6.2 Core Lifecycle Methods

| Method | Asaas API Call(s) | Behavior & Return Contract |
| :--- | :--- | :--- |
| **`initiatePayment(input)`** | **PIX / Boleto / Hosted:**<br>1. Resolve/create Asaas Customer<br>2. `POST /v3/payments` (with `externalReference: session_id`). After a timeout or `5xx`, look it up by `externalReference`<br>3. `GET .../pixQrCode` or `GET .../identificationField`. If it fails, delete the charge<br><br>**Credit Card:** none | - Validates `currency_code === "brl"` and rejects raw card data on every provider.<br>- **Explicit field whitelisting:** never spread `input.data` into the Asaas request.<br>- **Credit Card:** validates installments, `remote_ip`, and the `card_signature` that ties the token to its customer and IP, and stores them. Sets every field that decides what is charged explicitly (`id: null`, `value`, `external_reference`...), because Medusa merges the shopper's input into the stored data.<br>- `due_date` can only bring the default due date forward, since shoppers control it.<br>- Sets `expires_at` for the expiry job. |
| **`updatePayment(input)`** | `PUT /v3/payments/{id}` (if still `PENDING` and value/dueDate changed) OR `DELETE /v3/payments/{id}` + re-create if billing type or installment count changed | - Updates Asaas charge when cart total changes (e.g., shipping or promo applied).<br>- **CRITICAL `PUT` gotcha:** Omit `split`, `interest`, and `fine` from `PUT` bodies when unchanged — sending `[]` or `{}` overwrites the Asaas account's global defaults or disables splits.<br>- Refreshes PIX QR Code / Boleto barcode if amount changed.<br>- If charge is already `CONFIRMED`/`RECEIVED`/`AUTHORIZED`, throws `MedusaError.Types.NOT_ALLOWED`. |
| **`authorizePayment(input)`** | **PIX / Boleto / Hosted:** `GET /v3/payments/{id}`<br><br>**Credit Card:** `GET /v3/payments?externalReference={session_id}`, then `POST /v3/payments` with the token if there is no charge yet | - **Credit Card:** Charges the card, or holds its limit with `authorizeOnly: true`. Returns `captured`, `authorized`, or `pending` (`AWAITING_RISK_ANALYSIS`), and clears the token. Finishes within 95s, including the check after a timeout, because Medusa's cart completion lock expires after 2 minutes and a retried completion would charge again; with too little time left it charges nothing. Installments send `installmentCount` + `totalValue`, and single payments only `value`.<br>- **PIX / Boleto / Hosted:** `captured` if paid. If `PENDING`, `pending_authorization` or `pending` depending on `asyncOrderPlacement`. |
| **`capturePayment(input)`** | `POST /v3/payments/{id}/captureAuthorizedPayment` for each `AUTHORIZED` charge (one per installment) | Re-reads each installment first, since capturing one may capture the others. No-op if already captured. Throws `NOT_ALLOWED` for unpaid PIX/Boleto. |
| **`refundPayment(input)`** | 1. `GET /v3/payments/{id}` (and `GET /v3/installments/{id}` for installments) to verify the refundable balance<br>2. `POST /v3/payments/{id}/refund`, `POST /v3/installments/{id}/refund`, or `POST /v3/payments/{id}/bankSlip/refund` | - Full and partial refunds for PIX and Credit Card; full only for Boleto.<br>- The `description` carries Medusa's refund ID, to recognize a refund that was already sent (installment refunds have no description).<br>- After a timeout or `5xx`, checks whether the refund went through before reporting a failure.<br>- A retry gets a new Medusa refund ID, so before refunding, a refund that Medusa gave up on but Asaas applied is taken as this one instead of refunding twice, and `asaas.attention_required` is emitted. It's identified with Medusa's refund records, read from the Payment Module's `refundService` (a refund still pending in Medusa is a concurrent one, not a lost one): by the key in the description, or for installment plans, which Asaas splits across installments, by comparing totals. Without those records it falls back to the refunds in the payment's `data`.<br>- **Boleto:** returns `boleto.refund_request_url`, which the shopper must open to inform their bank account.<br>- Refunding a PIX right after receiving it can return `400` for insufficient balance, as Asaas doesn't return its fees. |
| **`cancelPayment(input)`** | `GET /v3/payments/{id}`, then:<br>- `PENDING`/`OVERDUE`: `DELETE /v3/payments/{id}`<br>- `AUTHORIZED`: `POST /v3/payments/{id}/refund` for each held charge (NOT `DELETE`) | - Idempotent if the charge was already deleted or fully refunded.<br>- Otherwise throws `NOT_ALLOWED` with code `payment_session_already_paid`. |
| **`deletePayment(input)`** | Same as `cancelPayment` | Called when the shopper switches payment methods or changes the cart. Decides on the live status, never on the stored one. The error code makes Medusa 2.24+ keep the session and the cart as they are. |
| **`retrievePayment(input)`** | `GET /v3/payments/{id}` | Fetches full live payment state from Asaas (including `refunds[]`, `chargeback`, `creditCard` masked metadata) and merges sanitized fields into `data`. |
| **`getPaymentStatus(input)`** | `GET /v3/payments/{id}/status` | Uses Asaas's lightweight status-only endpoint (minimizes payload & quota impact) and maps to Medusa `PaymentSessionStatus` (see Section 6.4). |

### 6.3 Account Holders & Saved Cards (Medusa v2.5+)
Implemented on `AsaasBaseProvider` to integrate registered Medusa Customers with Asaas Customers and tokenized cards:

| Method | Asaas API Call | Behavior |
| :--- | :--- | :--- |
| **`createAccountHolder(input)`** | Same lookup as `initiatePayment` | Medusa calls it for every logged-in customer, without the checkout `data`. Returns `{}` (no account holder) if the CPF/CNPJ isn't in `customer.metadata`. |
| **`updateAccountHolder(input)`** | `PUT /v3/customers/{id}` | Syncs updated name, email, phone, address, or `cpfCnpj`. |
| **`deleteAccountHolder(input)`** | `DELETE /v3/customers/{id}` | Soft-deletes customer in Asaas (idempotent on 404). |
| **`savePaymentMethod(input)`** | `POST /v3/creditCard/tokenizeCreditCard` | Called by `POST /store/asaas/credit-cards`. Resolves the Asaas customer the token is bound to, and returns `{ id: token, data: { creditCardToken, creditCardNumber, creditCardBrand, customer, signature } }`. `signature` is an HMAC (keyed with the API key) of the token, customer, and payer IP, returned to the storefront as `card_signature`. Available in production without prior approval; in the sandbox it must be turned on in the account settings. |
| **`listPaymentMethods(input)`** | Local `account_holder.data` (Asaas does not expose a list-tokens endpoint) | Returns saved masked card metadata associated with the account holder (if tracked via Medusa's payment method storage). |

### 6.4 Status Mapping Table (`AsaasPaymentStatus` → `PaymentSessionStatus`)

| Asaas Status | Medusa `PaymentSessionStatus` | Notes |
| :--- | :--- | :--- |
| `PENDING` | `pending` (or `pending_authorization` if `asyncOrderPlacement` in `authorizePayment`) | Awaiting customer payment |
| `AWAITING_RISK_ANALYSIS` | `pending` | Under Asaas anti-fraud review |
| `AUTHORIZED` | `authorized` | Pre-authorized CC funds reserved |
| `CONFIRMED` | `captured` | Payment confirmed (CC settled / awaiting transfer) |
| `RECEIVED`, `RECEIVED_IN_CASH` | `captured` | Funds received |
| `OVERDUE` | `pending` | Past due date without payment, but still payable. The expiry job decides when to stop waiting |
| `REFUNDED`, `REFUND_REQUESTED`, `REFUND_IN_PROGRESS`, `CHARGEBACK_REQUESTED`, `CHARGEBACK_DISPUTE` | `canceled` | Reversed/disputed |
| `DELETED` | `canceled` | Removed/voided |
| `DUNNING_REQUESTED`, `DUNNING_RECEIVED`, `AWAITING_CHARGEBACK_REVERSAL` | `pending` | Recovery/dispute flow |

---

## 7. Webhooks, Security & Idempotency

> **Problems that need a person** (chargebacks, refused refunds, charges that couldn't be deleted, refunds recorded without refunding again) emit `asaas.attention_required` with `{ key, title, description, order_id?, payment_session_id?, asaas_payment_id? }`. A subscriber turns it into an Admin notification on the `feed` channel, deduplicated with `key` as its `idempotency_key`.

### 7.1 Endpoint & Configuration
Medusa v2 automatically exposes the built-in payment webhook route:
```text
POST {MEDUSA_BACKEND_URL}/hooks/payment/asaas_asaas
```
Merchants configure this **single URL** in Asaas (**Integrations → Webhooks**) with an Authentication Token (`ASAAS_WEBHOOK_TOKEN`).

Because every Asaas payment created by any of the 4 services (`asaas`, `asaas-pix`, `asaas-boleto`, `asaas-credit-card`) sets:
```json
"externalReference": "<medusa_payment_session_id>"
```
Medusa's `processPaymentWorkflow` resolves the exact `PaymentSession` by `session_id` regardless of which Asaas sub-service initiated it.

### 7.2 Authentication, Tolerant Parsing & Queue Safety
Asaas enforces strict webhook delivery rules: **ONLY `HTTP 200` counts as success** (`201`, `204`, `3xx`, `4xx`, `5xx`, or >10s timeout are all penalized; **15 consecutive failures pause the entire webhook queue**, and events older than 14 days are permanently deleted).

Inside `getWebhookActionAndData(payload)`:
1. **Token Verification (CRITICAL):** Read header `asaas-access-token` (case-insensitive lookup on `payload.headers`; Asaas does NOT use Bearer/Basic/HMAC). Compare against `this.options.webhookToken` using **`crypto.timingSafeEqual`** on UTF-8 buffers of equal length. If missing or invalid, throw `MedusaError(MedusaError.Types.UNAUTHORIZED, "Invalid Asaas webhook token")`.
2. **Tolerant Parsing (CRITICAL — Prevent Queue Interruption):**
   - Never reject payloads for unknown properties, nullable fields (e.g., `"subscription": null`), or unmapped enum values (e.g., internal `billingTypes` like `MUNDIPAGG_CIELO` or newly introduced Asaas events).
   - Only `event` (string) and `id` (opaque string — may contain `&`, e.g., `evt_05b708...&368604920`, never assume UUID!) are required to accept.
   - If `payment?.externalReference` is missing or does not start with `payses_`, log info and return `{ action: PaymentActions.NOT_SUPPORTED }` (Medusa returns `HTTP 200`, gracefully ignoring non-Medusa charges on the same Asaas account without penalizing the webhook queue!).
3. **Response:** Medusa replies `200` as soon as it queues the event, and calls `getWebhookActionAndData` from a subscriber ~5s later. So nothing it throws reaches Asaas, and `verifyAsaasWebhookToken` (`src/api/hooks/middlewares.ts`) replies `401` to invalid tokens. For installments, it reads the total from `GET /v3/installments/{id}`.
4. **Recommended Asaas Webhook Config:** Configure `sendType: "SEQUENTIALLY"` (or `"NON_SEQUENTIALLY"` for high-volume stores), `apiVersion: 3`, `interrupted: false`, `email: <on-call-alias>`, and subscribe ONLY to needed events (avoid subscribing to all 101 events). Never configure a URL that issues `301`/`302` redirects (Asaas does not follow redirects).

### 7.3 Asaas Webhook Event → Medusa `PaymentActions` Mapping

> **Critical Credit Card vs. PIX Rule:** Credit Card payments fire `PAYMENT_CONFIRMED` immediately (D+0) and only fire `PAYMENT_RECEIVED` ~32 days later (D+32 when funds settle). PIX fires `PAYMENT_RECEIVED` immediately. Both MUST map idempotently to `PaymentActions.SUCCESSFUL` (`captured`) so orders are fulfilled immediately on whichever arrives first — never wait for `PAYMENT_RECEIVED` on cards, and never fulfill on `PAYMENT_CREATED` or storefront `successUrl` redirect!

| Asaas Webhook Event | Medusa `PaymentActions` | Payload `data` |
| :--- | :--- | :--- |
| `PAYMENT_AUTHORIZED` | `PaymentActions.AUTHORIZED` | `{ session_id, amount: new BigNumber(payment.value) }` |
| `PAYMENT_CONFIRMED` | `PaymentActions.SUCCESSFUL` (`captured`) | `{ session_id, amount: new BigNumber(payment.value) }` |
| `PAYMENT_RECEIVED` | `PaymentActions.SUCCESSFUL` (`captured`) | `{ session_id, amount: new BigNumber(payment.value) }` |
| `PAYMENT_CREDIT_CARD_CAPTURE_REFUSED` | `PaymentActions.FAILED` | `{ session_id, amount: new BigNumber(payment.value) }` |
| `PAYMENT_REPROVED_BY_RISK_ANALYSIS` | `PaymentActions.FAILED` | `{ session_id, amount: new BigNumber(payment.value) }` |
| `PAYMENT_OVERDUE` | `PaymentActions.NOT_SUPPORTED` *(the charge is still payable: the expiry job cancels the order)* | — |
| `PAYMENT_DELETED` | `PaymentActions.CANCELED` | `{ session_id, amount: new BigNumber(payment.value) }` |
| `PAYMENT_CHARGEBACK_REQUESTED`, `PAYMENT_CHARGEBACK_DISPUTE`, `PAYMENT_AWAITING_CHARGEBACK_REVERSAL` | `PaymentActions.NOT_SUPPORTED` *(a subscriber stores `chargeback` in the payment\'s `data` and emits `asaas.attention_required`)* | — |
| `PAYMENT_REFUNDED`, `PAYMENT_PARTIALLY_REFUNDED`, `PAYMENT_REFUND_IN_PROGRESS`, `PAYMENT_REFUND_DENIED` | `PaymentActions.NOT_SUPPORTED` *(structured log; read `payment.refunds[]` on retrieval/reconciliation)* | — |
| `PAYMENT_CREATED`, `PAYMENT_UPDATED`, `PAYMENT_AWAITING_RISK_ANALYSIS`, `PAYMENT_APPROVED_BY_RISK_ANALYSIS`, `PAYMENT_BANK_SLIP_CANCELLED`, `PAYMENT_BANK_SLIP_VIEWED`, `PAYMENT_CHECKOUT_VIEWED`, `ACCESS_TOKEN_*`, or any unknown future event | `PaymentActions.NOT_SUPPORTED` | — |

> **Duplicate, Out-of-Order & Reversal Delivery Safety:**
> - Asaas uses **at-least-once** delivery and fires `PAYMENT_CONFIRMED` followed by `PAYMENT_RECEIVED` (D+32) — and can even fire a *second* `PAYMENT_CONFIRMED`/`PAYMENT_RECEIVED` after a won chargeback dispute!
> - Medusa's `processPaymentWorkflow` handles already-captured payments idempotently; we also log `event.id`, `event.event`, `payment.id`, `payment.status`, and `session_id` via Medusa's injected `logger` (with all secrets and PII redacted).
> - Note on `PAYMENT_BANK_SLIP_CANCELLED`: indicates the boleto registration was canceled after due date (invalidates `bankSlipUrl`), NOT that the Asaas payment was deleted.

---

## 8. External Dependency Resilience (`AsaasClient`)

- **Transport:** Zero-dependency Node.js native `fetch` (Node `>=20`, TLS 1.2/1.3). **Do NOT install third-party npm packages (`asaas`, `asaas-sdk`, `@asaas/*`)** — Asaas has no official Node SDK.
- **Headers & Body Rules:**
  - `access_token: <apiKey>` (mandatory)
  - `User-Agent: <userAgent>` (mandatory for accounts created since 2024-06-13)
  - `Content-Type: application/json` **ONLY on requests with a JSON body (`POST`/`PUT`)**. **CRITICAL:** Never send a body (not even `{}` or `""`) on `GET` requests — Asaas returns `403 Forbidden` for `GET` with body!
- **Split Timeouts:**
  - `defaultTimeoutMs` (default `15_000ms`) via `AbortSignal.timeout` for `GET`, PIX, Boleto, Customer calls.
  - `cardTimeoutMs` (default `60_000ms`, enforced `>= 60_000ms`) for all Credit Card operations (`POST /v3/payments` with a card token, captures, refunds, `tokenizeCreditCard`).
- **Rate Limits, Quota & Retries:**
  - Asaas enforces 3 independent limits returning `429`: per-endpoint rate limits (`RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` seconds), **25,000 requests / 12h account quota**, and **50 concurrent `GET` requests**.
  - Maintain a lightweight internal concurrency limiter for `GET` requests (cap at `20` concurrent `GET`s).
  - Automatic retries **strictly on idempotent `GET` requests** returning `429`, `502`, `503`, `504`, or network errors (max 3 attempts). On `429`, wait `Math.max(rateLimitResetSec * 1000, base * 2^attempt + jitter)` — **never retry `429` immediately**. If the wait is longer than 5 seconds, fail right away: the limit can take hours to reset, and the shopper is waiting.
  - **NEVER auto-retry financial `POST`s** (`POST /v3/payments`, `refund`, `tokenizeCreditCard`). On timeout/network failure during a `POST`, throw a typed `AsaasUnknownOutcomeError` (timeout does NOT mean the charge wasn't created!) so callers/retries reconcile via `GET /v3/payments?externalReference={session_id}` or `GET /v3/payments/{id}/status` first.
- **Error Normalization:** Parse Asaas error envelope (`{ errors: [{ code, description }] }`, tolerating empty bodies on `403`/`404`) into typed `AsaasApiError` and map to `MedusaError`:
  - `400` (`invalid_creditCard`, `invalid_billingType`, `invalid_customer`, `invalid_object`, insufficient PIX refund balance) → `INVALID_DATA` (never expose raw internal refusal reasons to shoppers)
  - `401` (`invalid_environment`, `access_token_not_found`, `invalid_access_token`) → `UNAUTHORIZED`
  - `403` (IP not in whitelist, `GET` with body, tokenization not enabled in prod) → `NOT_ALLOWED`
  - `404` → `NOT_FOUND`
  - `429` / `5xx` → `UNEXPECTED_STATE`
- **Secret & PII Redaction:** Recursive `redact()` utility strips `access_token`, `asaas-access-token`, `creditCard`, `number`, `ccv`, `cvv`, `holderName`, `creditCardHolderInfo`, and masks `cpfCnpj` (`***.***.***-**`) from all logs and error messages.
- **API Key Inactivity Awareness (Operational Doc):** Asaas disables API keys after 3 months of inactivity (`ACCESS_TOKEN_DISABLED`) and permanently expires them after 6 months (`ACCESS_TOKEN_EXPIRED`). Document recommending a periodic staging healthcheck (`GET /v3/customers?limit=1`) or subscribing to `ACCESS_TOKEN_EXPIRING_SOON`.

---

## 9. Admin Dashboard Widget & Storefront Integration

### 9.1 Admin Dashboard Widget (`src/admin/widgets/asaas-payment-widget.tsx`)
Follows `building-admin-dashboard-customizations` strictly:
- **Zone:** `order.details.side.after`
- **Data Loading:** Uses Medusa JS SDK (`sdk.admin.order.retrieve(order.id, { fields: "+payment_collections.payments.*" })`) via `@tanstack/react-query` (`useQuery` loaded on mount; no custom API route required).
- **Conditional Render:** Renders `null` if the order has no Asaas payment (`provider_id` starting with `pp_asaas`).
- **UI Components:** Uses `@medusajs/ui` (`Container`, `Text`, `Badge`, `Copy`, `Button` with `size="small"`) and semantic classes (`text-ui-fg-subtle`, `px-6 py-4`, `gap-2`). Never divides amounts by 100.
- **Displayed Fields:**
  - Asaas Payment ID (`pay_...`) with `Copy` button + direct link to Asaas Dashboard (`invoice_url`)
  - Billing Type badge (`PIX`, `BOLETO`, `CREDIT_CARD`, `HOSTED`) & Asaas Status badge
  - Installment summary (e.g., `3x R$ 50.00`) and masked card (`VISA •••• 3412`) when applicable
  - Boleto PDF link (`bank_slip_url`) & digitable line (`identification_field`) with `Copy` button
  - PIX expiration & copyable payload (`pix.payload`)

### 9.2 Storefront Integration Contract
Documented in `README.md` using `@medusajs/js-sdk` (following `building-storefronts` — always using `sdk.store.*`, never raw `fetch()`):

1. **Initialize Payment Session:**
   ```ts
   await sdk.store.payment.initiatePaymentSession(cart, {
     provider_id: "pp_asaas-pix_asaas", // or pp_asaas-boleto_asaas, pp_asaas-credit-card_asaas, pp_asaas_asaas
     data: {
       cpf_cnpj: "12345678909",
       // For credit card:
       // installment_count: 3,
       // ...session_data returned by POST /store/asaas/credit-cards, unchanged
       // (credit_card_token, asaas_customer_id, remote_ip, card_signature)
     },
   })
   ```
2. **Render Payment Artifacts:**
   - **PIX:** Render `<img src={"data:image/png;base64," + session.data.pix.encoded_image} />` + "Copy PIX Code" button using `session.data.pix.payload`.
   - **Boleto:** Show "Download Boleto PDF" (`session.data.boleto.bank_slip_url`) + copyable barcode line (`session.data.boleto.identification_field`).
   - **Hosted Checkout (`pp_asaas_asaas`):** Redirect or open `session.data.invoice_url`.
   - **Credit Card:** Present card form + installment selector; recommend HTTPS-only transport (mandatory by Asaas — missing SSL risks account block for card transactions!). **PCI-DSS clarity:** Because Asaas tokenization is **server-side** (no official client-side SDK/iframe exists), both direct card and server-side tokenization keep the merchant's backend in PCI scope (typically SAQ A-EP / SAQ D, confirmed with a QSA). Merchants wanting reduced PCI scope (typically SAQ A) should use **Hosted Invoice (`pp_asaas_asaas` → `invoice_url`)** or Asaas Checkout. Also **never treat redirect arrival at `successUrl` as payment confirmation** — always poll Medusa order/payment state updated by webhooks.
3. **Complete Cart:** Call `sdk.store.cart.complete(cart.id)` and display order confirmation + PIX/Boleto instructions from the resulting order's `payment_collections`.

---

## 10. Testing & Verification Strategy

Following `medusa-testing`:

### 10.1 Unit Tests (`src/providers/asaas/__tests__/*.spec.ts`)
- **Harness:** Jest + `@swc/jest` (fast, zero external network calls, mocked `AsaasClient`).
- **Required Coverage (`>= 85%` lines/branches):**
  - `cpf-cnpj.spec.ts`: Valid/invalid CPFs, CNPJs, masked formatting, repeated-digit rejection.
  - `asaas-client.spec.ts`: Auth/User-Agent headers, sandbox vs production URL, timeout handling, retry-only-on-GET behavior, Asaas error envelope mapping, PII/secret redaction.
  - `status-mapper.spec.ts`: All Asaas statuses and webhook events mapped to Medusa enums.
  - `error-mapper.spec.ts`: Asaas and network errors mapped to `MedusaError` types, without leaking refusal reasons.
  - `provider-options.spec.ts`, `remote-ip.spec.ts`, `card-data.spec.ts`: Boot checks, public IPs, raw card data detection.
  - `charges.spec.ts`: Releasing charges by live status, refund balance, repeated refunds, and timeouts.
  - `customer-resolver.spec.ts`: Matching by CPF/CNPJ and email, account holders, and timeouts.
  - `asaas-pix.spec.ts`: Initiate + QR code fetch, BRL enforcement, amount major-unit preservation, update amount, refund (full & partial), delete abandoned session, `asyncOrderPlacement` true vs false.
  - `asaas-boleto.spec.ts`: Initiate + `identificationField` fetch, `boletoDueDays`, cancel pending, manual-refund rejection error.
  - `asaas-credit-card.spec.ts`: Direct capture vs pre-auth (`capture: false`), `capturePayment`, installments validation (`maxInstallments`, `minInstallmentValue`), `creditCardToken`, PII stripping from persisted `data`.
  - `webhooks.spec.ts`: Constant-time token validation (valid, missing, wrong length, tampered), all supported events, ignoring non-Medusa `externalReference`, duplicate `PAYMENT_CONFIRMED` + `PAYMENT_RECEIVED` handling.

### 10.2 Integration Tests (`integration-tests/http/asaas-payment-flow.spec.ts`)
- **Harness:** `medusaIntegrationTestRunner` from `@medusajs/test-utils`, with a real Medusa server, Postgres, and the built plugin. `globalThis.fetch` is replaced by `FakeAsaas`, which must behave as docs.asaas.com describes.
- **Test Scenarios:**
  1. Register `medusa-plugin-asaas/providers/asaas` in test container → verify all 4 providers (`pp_asaas_asaas`, `pp_asaas-pix_asaas`, `pp_asaas-boleto_asaas`, `pp_asaas-credit-card_asaas`) are discoverable.
  2. Full Cart → `initiatePaymentSession` (PIX) → `completeCart` → `POST /hooks/payment/asaas_asaas` (`PAYMENT_RECEIVED`) → verify Order payment transitions to `captured`.
  3. Webhook with invalid `asaas-access-token` returns `401` and does NOT mutate payment state.
  4. Admin capture & partial refund endpoints on a pre-authorized credit card order.

### 10.3 Optional Live Sandbox Smoke Test & Homologation Toolkit
- Manual / CI-optional script (`npm run test:sandbox`) gated behind `ASAAS_SANDBOX_API_KEY` (`$aact_hmlg_...`) that validates contract parity against live Asaas Sandbox (`https://api-sandbox.asaas.com/v3`):
  - **PIX:** QR code, lookup by `externalReference`, deletion while pending and overdue, refusal to delete once paid, partial refund sent twice with the same key
  - **Boleto:** digitable line, refund request page
  - **Credit card:** charge by token, no second charge for the same session, declined card, token of another customer, partial refund
  - **Installments:** total of the plan, refund beyond the value of one installment, and the rest
  - **Pre-authorization:** capture and release of a single charge and of every installment of a plan
  - **Alphanumeric CNPJ**
  - Payments are simulated with **`POST /v3/sandbox/payment/{id}/confirm`** and **`/overdue`**. Cards: approved `4539656048392220`, declined `5184019740373151`
  - Note: Asaas Sandbox critical action token `000000` is Sandbox-only and must **never** appear in production code. Approval in Sandbox does not guarantee production approval (production card processing requires 100% approved commercial details + tokenization approval if used).

---

## 11. Phased Implementation Plan & Exit Gates

### Phase 1: Plugin Scaffolding & Asaas HTTP Client
1. Initialize npm package (`package.json` with Medusa v2.3+ `exports`, `tsconfig.json`, `jest.config.js`, `.gitignore`, `LICENSE`).
2. Implement `cpf-cnpj.ts`, `types/options.ts`, `types/asaas-api.ts`, `types/session-data.ts`.
3. Implement `asaas-client.ts` with timeout, GET-only retries, error normalization, and log redaction.
4. Write unit tests for `cpf-cnpj` and `asaas-client`.
- **Exit Gate:** `npm run typecheck && npm run test:unit` passes with 100% green tests.

### Phase 2: `AsaasBaseProvider` & PIX / Boleto / Hosted Providers
1. Implement `status-mapper.ts` and `customer-resolver.ts`.
2. Implement `AsaasBaseProvider` extending `AbstractPaymentProvider<AsaasOptions>` with `validateOptions`, `initiatePayment`, `updatePayment`, `authorizePayment`, `capturePayment`, `refundPayment`, `cancelPayment`, `deletePayment`, `retrievePayment`, `getPaymentStatus`, and `getWebhookActionAndData`.
3. Implement `AsaasHostedProviderService` (`asaas`), `AsaasPixProviderService` (`asaas-pix`), and `AsaasBoletoProviderService` (`asaas-boleto`) plus `src/providers/asaas/index.ts`.
4. Write unit tests for PIX, Boleto, Hosted, and Webhooks.
- **Exit Gate:** `npm run typecheck && npm run test:unit && npm run build` succeeds cleanly.

### Phase 3: Credit Card Provider, Installments & Account Holders
1. Implement `AsaasCreditCardProviderService` (`asaas-credit-card`) with `authorizeOnly` pre-auth/capture, installment validation, `creditCardToken`, and strict PCI-safe `data` sanitization.
2. Implement `createAccountHolder`, `updateAccountHolder`, `deleteAccountHolder`, and `savePaymentMethod` on `AsaasBaseProvider`.
3. Write unit tests for Credit Card flows and Account Holder lifecycle.
- **Exit Gate:** `npm run typecheck && npm run test:unit && npm run build` succeeds cleanly.

### Phase 4: Admin Dashboard Widget
1. Create `src/admin/lib/sdk.ts` and `src/admin/widgets/asaas-payment-widget.tsx` using `@medusajs/ui` and `@tanstack/react-query`.
2. Verify widget compiles cleanly into `.medusa/server/src/admin/` via `medusa plugin:build`.
- **Exit Gate:** `npm run build` produces both `.medusa/server/src/providers/asaas/index.js` and `.medusa/server/src/admin/index.mjs` with zero errors.

### Phase 5: Integration Testing, Documentation & Packaging
1. Implement `integration-tests/http/asaas-payment-flow.spec.ts` using `medusaIntegrationTestRunner`.
2. Write comprehensive `README.md` (installation, `medusa-config.ts`, Asaas webhook setup, Region setup, storefront PIX/Boleto/Card examples, PCI compliance notes, troubleshooting).
3. Verify local consumption against a real MedusaJS v2 app using `npx yalc publish` / `npm pack`.
- **Exit Gate:** Unit tests, integration tests, `medusa plugin:build`, and `npm pack --dry-run` all pass; package tarball contains only `.medusa/server`, `package.json`, `README.md`, and `LICENSE`.

---

## 12. Rollout, Go-Live Checklist, Operations & Rollback

### 12.1 Dual-Environment Configuration (`.env.example`)
The plugin's README and `.env.example` ship both environments side-by-side so consumers never mix Sandbox and Production credentials:
```bash
# Sandbox (https://sandbox.asaas.com)
ASAAS_ENVIRONMENT=sandbox
ASAAS_API_KEY=\$aact_hmlg_...   # Medusa expands variables in .env files: escape every $
ASAAS_WEBHOOK_TOKEN=replace-with-32-to-255-char-random-secret-no-spaces
ASAAS_USER_AGENT=MyMedusaStore/1.0.0

# Production (https://www.asaas.com)
# ASAAS_ENVIRONMENT=production
# ASAAS_API_KEY=\$aact_prod_...
# ASAAS_WEBHOOK_TOKEN=replace-with-different-production-secret
```

### 12.2 Production Go-Live Checklist (for Consuming Stores)
1. **Environment & Key Parity:** `ASAAS_API_KEY` starts with `$aact_prod_`, `ASAAS_ENVIRONMENT="production"`, smoke test `GET /v3/customers?limit=1` passes, and `User-Agent` header is set.
2. **Account Commercial Approval:** 100% of business details approved in Asaas (required before `CREDIT_CARD` charges work — avoids `invalid_billingType`).
3. **Tokenization (if using transparent cards):** `POST /v3/creditCard/tokenizeCreditCard` works with the production key. Asaas no longer requires prior approval.
4. **Webhook Registration & Monitoring:** Registered in Production pointing directly to `https://<domain>/hooks/payment/asaas_asaas` (HTTPS, no `301`/`302` redirects), `apiVersion: 3`, `interrupted: false`, `hasAuthToken: true`, using a dedicated on-call `email`. Periodically monitor `GET /v3/webhooks` for `interrupted === true` or `penalizedRequestsCount > 0` (15 consecutive non-200 failures pause the queue; events > 14 days are purged).
5. **Infrastructure, WAF & Security:**
   - HTTPS + HSTS on storefront and Medusa backend; reverse-proxy timeout `>= 60s` on payment checkout routes.
   - **Asaas Production Webhook IP Allowlist** (configure at WAF/firewall, keep configurable, exempt from `429` rate limiting; do NOT apply in Sandbox where additional IPs exist; never filter by `User-Agent`): `52.67.12.206`, `18.230.8.159`, `54.94.136.112`, `54.94.183.101`.
   - Static egress IP whitelisted in Asaas (if IP whitelist is enabled) and "Critical event on withdrawals" kept enabled in Asaas Security settings.
   - Add CI secret scanner (`gitleaks`/`trufflehog`) matching `\$aact_(prod|hmlg)_`.
   - Rate-limit card checkout attempts per IP/customer on storefronts using `pp_asaas-credit-card_asaas` to mitigate card-testing bots.
   - Verify no raw PAN/CVV/tokens appear in logs or APM and Sandbox critical-action token `000000` is absent from production code.
6. **Reconciliation & Key Health:** For high-volume stores, recommend an optional Medusa Scheduled Job (v2 enhancement or consumer recipe) that checks stale `PENDING`/`AWAITING_RISK_ANALYSIS` payments via `GET /v3/payments/{id}/status` and monitors `ACCESS_TOKEN_EXPIRING_SOON` / `ACCESS_TOKEN_DISABLED`.

### 12.3 Safe Disablement & Rollback
- Because v1 introduces **no custom database tables or destructive migrations**, rolling back simply requires unchecking the `pp_asaas-*` providers in Medusa Admin → Settings → Regions (new checkouts stop using Asaas while existing orders remain readable and refundable via Asaas Dashboard or kept provider config).
- Removing the plugin entirely only leaves JSON data in `payment.data` / `payment_session.data`, with zero schema rollback risk.

---

## 13. Locked Decisions & Scope Boundaries

| # | Decision | Locked Choice |
| :--- | :--- | :--- |
| 1 | **npm Package Name** | `medusa-plugin-asaas` (unscoped) |
| 2 | **v1 vs. v2 Scope** | **v1:** One-time e-commerce payments (PIX, Boleto, Credit Card direct/pre-auth/installments/tokenization, Hosted Invoice), Account Holders, Webhooks, Admin Order Widget.<br>**v2 Roadmap:** Marketplace Splits (`split[]`, `splitRefunds[]`, `PAYMENT_SPLIT_*`), Subscriptions (`POST /v3/subscriptions`) & Pix Automático (`PIX_AUTOMATIC_*`), and webhook queue health monitoring. |
| 3 | **Credit Card Flows in v1** | **Both** Hosted (`pp_asaas_asaas` via `invoiceUrl`, lowest PCI scope) and Direct/Transparent (`pp_asaas-credit-card_asaas` with installments, pre-auth/capture, and server-side tokenization), independently toggleable per Region in Medusa Admin. |
| 4 | **Package Manager** | `npm` (with `bun`-compatible scripts and `package-lock.json` for reliable `medusa plugin:build` and Jest execution). |

---

## 14. Undocumented Asaas API Gaps — Conservative Handling & Sandbox Verification

Per `asaas-payments` (`references/11-lacunas-verificar.md`), the following Asaas API behaviors are undocumented or contradictory in official docs. Our v1 implementation handles every item defensively and verifies it during the Sandbox homologation run (`npm run test:sandbox`):

| Gap | Conservative v1 Handling in Code | How to Verify in Sandbox |
| :--- | :--- | :--- |
| `AUTHORIZED` status omitted from OpenAPI `PaymentStatus` enum (and no `PARTIALLY_REFUNDED` status) | Model `status` as an open `string` (never exhaustive enum switch without `default`). | `POST /v3/payments` with `authorizeOnly: true` → inspect `status` in response & webhook. |
| Partial capture on `POST /v3/payments/{id}/captureAuthorizedPayment` undocumented | Support full capture of pre-authorized reserve in v1. | Test `captureAuthorizedPayment` with partial amount in Sandbox before exposing partial capture. |
| `cpfCnpj` query format (masked vs stripped) on `GET /v3/customers?cpfCnpj=`, and alphanumeric CNPJs | Always pass it without punctuation, in upper case. | Call `GET /v3/customers?cpfCnpj=` with both formats, and create a customer with an alphanumeric CNPJ (e.g. `12ABC34501DE35`). |
| How pre-authorized installment plans are captured and released | Act on every charge of the plan still in `AUTHORIZED`, re-reading each one first. | `POST /v3/payments` with `authorizeOnly: true` and `installmentCount: 3`; capture the first and list the plan. |
| `creditCardToken` TTL, revocation & listing undocumented | Treat token refusal gracefully as "prompt for new card"; never assume tokens never expire. | Confirm token lifecycle & LGPD deletion process with Asaas account manager. |
| Partial CC refund in `CONFIRMED` (pre-D+32) & PIX `AWAITING_CRITICAL_ACTION_AUTHORIZATION` | Count every refund that isn't `CANCELLED` against the refundable balance. | Execute partial CC refund in `CONFIRMED` and PIX refund in Sandbox; log exact `refunds[]` sequence. |
| No HMAC / signed timestamp on Asaas webhooks | Enforce constant-time `asaas-access-token` comparison, HTTPS, idempotency, and document Production IP allowlist (`52.67.12.206`, `18.230.8.159`, `54.94.136.112`, `54.94.183.101`). | Observe Sandbox delivery IPs during ngrok/tunnel test; never reuse Sandbox IPs in Production. |
