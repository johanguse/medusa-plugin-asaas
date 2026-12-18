# medusa-plugin-asaas

[![CI](https://github.com/johanguse/medusa-plugin-asaas/actions/workflows/ci.yml/badge.svg)](https://github.com/johanguse/medusa-plugin-asaas/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/johanguse/medusa-plugin-asaas)](https://github.com/johanguse/medusa-plugin-asaas/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Sponsor](https://img.shields.io/badge/Sponsor-%E2%9D%A4-ea4aaa.svg)](https://github.com/sponsors/johanguse)

**Asaas** payment provider plugin for **MedusaJS v2** (`>=2.18.0`, `>=2.24.0` recommended), enabling Brazilian stores to accept **PIX**, **Boleto Bancário**, **Credit Card** (direct, pre-authorization/capture, installments, and saved card tokenization), and **Asaas Hosted Invoice / Checkout** with zero custom database migrations.

---

## Features

- **4 Independently Toggleable Payment Methods** (registered per Region in Medusa Admin):
  - `pp_asaas_asaas` — **Hosted Invoice (`UNDEFINED`)**: shopper chooses PIX, Boleto, or Credit Card on Asaas's hosted `invoiceUrl` (lowest PCI-DSS scope). Also serves as the canonical webhook handler.
  - `pp_asaas-pix_asaas` — **Native PIX**: generates dynamic QR Code (`encoded_image`), Copy-and-Paste (`payload`), and `expiration_date`.
  - `pp_asaas-boleto_asaas` — **Native Boleto Bancário**: generates Boleto PDF (`bank_slip_url`) and digitable line (`identification_field`).
  - `pp_asaas-credit-card_asaas` — **Transparent Credit Card**: tokenizes the card and charges it when the cart is completed, with immediate capture or pre-authorization (`authorizeOnly`) and installments (up to 21x Visa/Mastercard, 12x other brands).
- **Account Holders:** Links registered Medusa customers to Asaas customers (`cus_...`) by `externalReference`. A CPF alone never matches an existing customer, since anyone can type someone else's.
- **Hardened Asaas API v3 Client:** Native Node `fetch` (zero third-party Asaas SDKs), fail-fast boot validation (`$aact_hmlg_` vs `$aact_prod_`), split timeouts (`15s` default / `>= 60s` for cards), `GET`-only retries honoring `RateLimit-Reset`, and automatic secret/PII redaction. Charges and refunds that time out are looked up in Asaas before being reported as failed, so they aren't repeated.
- **Production-Safe Webhooks:** Constant-time `asaas-access-token` verification with a `401` to invalid tokens, tolerant JSON parsing, and capture on `PAYMENT_CONFIRMED` (Credit Card D+0) or `PAYMENT_RECEIVED` (PIX / Card D+32), whichever arrives first.
- **Unpaid Orders Expire:** A scheduled job deletes unpaid PIX, Boleto, and Hosted Invoice charges and cancels their orders, releasing the inventory. It also processes payments whose webhook was lost.
- **Medusa Admin Order Widget:** Displays Asaas Payment ID, environment badge (`SANDBOX`/`PRODUCTION`), status, net value, installments, masked card details, PIX Copy-and-Paste, Boleto digitable line/PDF, Boleto refund link, and Invoice/Receipt links directly on the Order Detail page.

---

## Installation

```bash
npm install medusa-plugin-asaas
```

Or install a version directly from its [GitHub release](https://github.com/johanguse/medusa-plugin-asaas/releases):

```bash
npm install https://github.com/johanguse/medusa-plugin-asaas/releases/download/v0.1.0/medusa-plugin-asaas-0.1.0.tgz
```

---

## Configuration (`medusa-config.ts`)

Register the plugin **and** add the Asaas payment provider under `@medusajs/medusa/payment`. Both are required: the plugin adds the card route, the webhook verification, and the job that expires unpaid orders.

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
              userAgent: process.env.ASAAS_USER_AGENT ?? "MyMedusaStore/1.0.0",
              capture: true,
              asyncOrderPlacement: true,
              boletoDueDays: 3,
              pixExpirationSeconds: 3600,
              expireUnpaidPayments: true,
              unpaidGraceDays: 4,
              maxInstallments: 12,
              minInstallmentValue: 5,
              defaultTimeoutMs: 15000,
              cardTimeoutMs: 60000,
              notificationDisabled: false,
            },
          },
        ],
      },
    },
  ],
})
```

> **Escape the API key in `.env` files.** Medusa expands variables in them, so an unescaped `$aact_...` key loads as an empty or truncated string. Write every `$` in the key as `\$`, even inside quotes:
>
> ```bash
> ASAAS_API_KEY=\$aact_hmlg_000Mzkw...::\$aach_...
> ```
>
> Don't escape it in your hosting provider's environment variables.

### Provider Options

| Option | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `apiKey` | `string` | Yes | — | Asaas API key (`$aact_hmlg_...` for sandbox, `$aact_prod_...` for production). Boot aborts on environment mismatch. |
| `environment` | `"sandbox" \| "production"` | No | `"sandbox"` | Target Asaas environment. |
| `webhookToken` | `string` | Yes | — | 32–255 char random secret (no whitespace, must NOT equal `apiKey`). Matched against `asaas-access-token`. |
| `userAgent` | `string` | No | `"medusa-plugin-asaas/0.1.0"` | Required by Asaas for root accounts created on/after 2024-06-13. |
| `capture` | `boolean` | No | `true` | Credit Card only: `true` = immediate capture; `false` = pre-authorization (`authorizeOnly: true`). |
| `asyncOrderPlacement` | `boolean` | No | `true` | PIX/Boleto/Hosted: `true` places the order before it's paid, with its payment in `pending_authorization`; `false` only allows completing the cart once Asaas confirms the payment. |
| `boletoDueDays` | `number` | No | `3` | Days until Boleto `dueDate` (`0..90`). |
| `pixExpirationSeconds` | `number` | No | `3600` | How long a PIX can be paid (`>= 60`). Asaas QR codes last 12 months after the due date, so the window is enforced by deleting the charge, up to 5 minutes after it ends. |
| `expireUnpaidPayments` | `boolean` | No | `true` | Deletes unpaid PIX/Boleto/Hosted charges once they expire and **cancels their orders**. With `false`, `pixExpirationSeconds` only sets the due date and unpaid orders must be canceled manually. |
| `unpaidGraceDays` | `number` | No | `4` | Days after the due date before an unpaid Boleto or Hosted Invoice expires (`0..30`). Banks can take a few business days to report a Boleto paid on its due date. |
| `maxInstallments` | `number` | No | `12` | Max Credit Card installments (`1..21`). |
| `minInstallmentValue` | `number` | No | `5` | Minimum BRL value per installment (`>= 5`). |
| `defaultTimeoutMs` | `number` | No | `15000` | Timeout for `GET`, PIX, Boleto, and Customer calls. |
| `cardTimeoutMs` | `number` | No | `60000` | Timeout for Credit Card calls (`>= 60000` enforced). |
| `notificationDisabled` | `boolean` | No | `false` | Disables Asaas email/SMS notifications on newly created customers. |
| `remoteIpSecret` | `string` | No | - | Credit Card: lets your storefront's server pass the shopper's IP as `remote_ip` to `POST /store/asaas/credit-cards`, by sending this secret in the `x-asaas-remote-ip-secret` header. 32-255 characters. |

### Enable Providers in Medusa Admin

1. Open **Medusa Admin → Settings → Regions**.
2. Select your **Brazil (`BRL`)** region.
3. Enable any combination of:
   - `pp_asaas_asaas` (Hosted Invoice)
   - `pp_asaas-pix_asaas` (PIX)
   - `pp_asaas-boleto_asaas` (Boleto)
   - `pp_asaas-credit-card_asaas` (Credit Card)

---

## Asaas Webhook Setup

Configure a **single** webhook in Asaas (**Integrations → Webhooks** or `POST /v3/webhooks`) pointing directly (no redirects) to:

```text
https://<your-medusa-backend>/hooks/payment/asaas_asaas
```

- **API Version:** `3`
- **Auth Token (`asaas-access-token`):** same value as `ASAAS_WEBHOOK_TOKEN` (32–255 chars, never your API key)
- **Delivery:** Medusa confirms a webhook to Asaas before processing it. The default in-memory event bus loses what it was processing when the server restarts, so use the [Redis Event Module](https://docs.medusajs.com/resources/infrastructure-modules/event/redis) in production. An invalid token gets a `401`: Asaas keeps the events, pauses the webhook after 15 failures, and emails you.
- **Recommended Events:**
  - `PAYMENT_AUTHORIZED`
  - `PAYMENT_CONFIRMED`
  - `PAYMENT_RECEIVED`
  - `PAYMENT_CHARGEBACK_REQUESTED`, `PAYMENT_REFUND_DENIED` (logged as warnings: they need someone's attention)
- **Production Firewall Allowlist (optional WAF hardening):**
  `52.67.12.206`, `18.230.8.159`, `54.94.136.112`, `54.94.183.101` (exempt from `429` rate limits; do not use in Sandbox).

---

## Storefront Integration (`@medusajs/js-sdk`)

Always call Medusa Store APIs via `@medusajs/js-sdk` (never raw `fetch()`):

### PIX Example

```ts
const { payment_collection } = await sdk.store.payment.initiatePaymentSession(cart, {
  provider_id: "pp_asaas-pix_asaas",
  data: {
    cpf_cnpj: "24971563792",
    customer_name: "Maria Silva",
    customer_email: "maria@example.com",
  },
})

const session = payment_collection.payment_sessions?.find(
  (s) => s.provider_id === "pp_asaas-pix_asaas"
)
// Render QR Code: `data:image/png;base64,${session.data.pix.encoded_image}`
// Copy-and-Paste: `session.data.pix.payload`
```

### Boleto Example

```ts
await sdk.store.payment.initiatePaymentSession(cart, {
  provider_id: "pp_asaas-boleto_asaas",
  data: { cpf_cnpj: "24971563792" },
})
// PDF URL: session.data.boleto.bank_slip_url
// Digitable line: session.data.boleto.identification_field
```

### Hosted Invoice Example (Lowest PCI Scope)

```ts
await sdk.store.payment.initiatePaymentSession(cart, {
  provider_id: "pp_asaas_asaas",
  data: {
    cpf_cnpj: "24971563792",
    callback_success_url: "https://your-store.com/checkout/confirming",
  },
})
// Redirect shopper to session.data.invoice_url
// IMPORTANT: Never treat arrival at callback_success_url as payment confirmation — poll order status.
```

### Credit Card Example

Never send card data in a payment session: Medusa stores the session `data` in your database and returns it from the Store API. The plugin rejects it. Tokenize the card first, then pass the token:

```ts
// 1. The card goes straight to Asaas. It's neither stored nor logged.
const { session_data, card } = await sdk.client.fetch("/store/asaas/credit-cards", {
  method: "POST",
  body: {
    cart_id: cart.id,
    cpf_cnpj: "24971563792",
    credit_card: {
      holderName: "MARIA SILVA",
      number: "4111111111111111",
      expiryMonth: "12",
      expiryYear: "2030",
      ccv: "123",
    },
    credit_card_holder_info: {
      name: "Maria Silva",
      email: "maria@example.com",
      cpfCnpj: "24971563792",
      postalCode: "01310-100",
      addressNumber: "1000",
      phone: "11999998888",
    },
  },
})
// card: { brand: "VISA", last4: "1111" }

// 2. Nothing is charged yet, so the shopper can still change the cart or the payment method.
//    Pass `session_data` unchanged: it's signed, so the card can't be charged with another
//    customer or IP.
await sdk.store.payment.initiatePaymentSession(cart, {
  provider_id: "pp_asaas-credit-card_asaas",
  data: { ...session_data, installment_count: 3 },
})

// 3. Charges the card and places the order
const result = await sdk.store.cart.complete(cart.id)
if (result.type !== "order") {
  // Declined: tokenize the card again, or another one, and repeat from step 2
}
```

- **Payer IP:** Asaas requires the shopper's public IP for its fraud analysis. The route takes it from the request, so call it from the browser, and behind a proxy or load balancer set Express's [`trust proxy`](https://expressjs.com/en/guide/behind-proxies.html) so the request IP is the shopper's. If you call it from your storefront's server (e.g. a Next.js server action), pass the shopper's IP as `remote_ip` along with the provider's `remoteIpSecret` in the `x-asaas-remote-ip-secret` header. Never send that header from the browser. Local addresses are rejected, so pass any public IP when developing.
- **Custom provider `id`:** if the provider's `id` in `medusa-config.ts` isn't `asaas`, also pass `provider_id: "pp_asaas-credit-card_<id>"`.
- **Card testing:** bots use routes like this one to test stolen cards. It requires an open cart, but add a rate limit to `/store/asaas/credit-cards` in your proxy or WAF too.
- **Tokenization:** available in production [without asking Asaas to enable it](https://docs.asaas.com/reference/tokenizacao-de-cartao-de-credito). In the sandbox, turn it on in **User menu → Minha conta → Configurações → Sandbox**.

> **PCI-DSS Notice:** Card data goes through your backend on its way to Asaas, which keeps it in PCI scope (typically SAQ A-EP / SAQ D; confirm with a QSA) and requires HTTPS (missing SSL risks account suspension). Make sure your proxy, WAF, and APM don't log request bodies. To minimize the scope, enable only `pp_asaas_asaas` (Hosted Invoice), `pp_asaas-pix_asaas`, and `pp_asaas-boleto_asaas`.

---

## Refunds and Cancellations

- **PIX and credit card:** full and partial refunds from the Medusa Admin. Installment plans are refunded as a whole, whatever the installment.
- **Boleto:** only full refunds. Asaas generates a page where the shopper must inform their bank account, and only then pays the refund. Send them the link shown in the order's Asaas widget. Medusa shows the refund as done from the moment it's requested, so watch for `PAYMENT_REFUND_DENIED`.
- **Refunds made in the Asaas dashboard** aren't reflected in Medusa. Make them from the Medusa Admin.
- **Canceling an order** deletes its unpaid charge in Asaas, or releases the card hold.
- **Retrying a refund that timed out is safe.** If Asaas applied it after Medusa marked it failed, the retry records it instead of refunding again, and the Admin is notified.

## Problems That Need You

Some problems can't be fixed automatically. The plugin shows them in the Admin's notifications (the bell icon), once each, and logs them:

- **Chargebacks**, with the deadline to send dispute documents. The chargeback also shows on the order's Asaas widget.
- **Refunds Asaas refused** (`PAYMENT_REFUND_DENIED`).
- **Charges that couldn't be deleted**, for expired payments, canceled orders, or failed checkouts, so the shopper may still pay them.
- **Refunds recorded without refunding again**, so you can confirm it was a retry.

The Admin's notifications use the Notification Module's `feed` channel, which `defineConfig` sets up by default. To alert your team elsewhere, subscribe to the `asaas.attention_required` event:

```ts
// src/subscribers/asaas-alerts.ts
import { SubscriberArgs } from "@medusajs/framework"
import { ASAAS_ATTENTION_REQUIRED, AsaasAttentionRequired } from "medusa-plugin-asaas/providers/asaas"

export default async function ({ event }: SubscriberArgs<AsaasAttentionRequired>) {
  // event.data: { key, title, description, order_id?, payment_session_id?, asaas_payment_id? }
  await sendToSlack(`${event.data.title}: ${event.data.description}`)
}

export const config = { event: ASAAS_ATTENTION_REQUIRED }
```

`key` identifies the problem: the same problem can be reported again (e.g. by the expiry job every 5 minutes), so deduplicate on it.

---

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](./CONTRIBUTING.md) explains how to set up the project, run the tests, and release a version. [SPEC.md](./SPEC.md) has the full design, the go-live checklist, and the roadmap (Splits, Subscriptions & Pix Automático).

To report a vulnerability, follow [SECURITY.md](./SECURITY.md) instead of opening an issue.

## Support the project

If this plugin helps your store, you can support its development on [GitHub Sponsors](https://github.com/sponsors/johanguse) or [Buy Me a Coffee](https://buymeacoffee.com/johanguse).

## License

[MIT](./LICENSE)
