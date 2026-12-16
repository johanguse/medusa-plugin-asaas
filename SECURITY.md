# Security Policy

## Supported versions

Only the latest release gets security fixes. While the version is `0.x`, update to the newest minor version to receive them.

## Reporting a vulnerability

**Don't open a public issue.** Report it privately with [GitHub's vulnerability form](https://github.com/johanguse/medusa-plugin-asaas/security/advisories/new). Only you and the maintainers can see it.

Include:

- The version of the plugin and of Medusa
- What an attacker can do, and what they need to do it
- Steps to reproduce it, ideally against the Asaas **sandbox**

Never include real card data, API keys, or data of real customers.

We'll confirm whether we can reproduce it, work on the fix with you in the private report, and publish an advisory with the release that fixes it. You'll be credited, unless you prefer not to be.

## What to report here

Anything in this plugin that could expose card data, customer data, or credentials, or that could let someone charge, refund, or complete an order without paying. For example:

- Card data reaching the database, logs, or API responses
- An order marked as paid without a payment in Asaas
- Webhooks accepted without a valid token
- A shopper accessing or affecting someone else's payment

Report vulnerabilities in Medusa itself [to Medusa](https://github.com/medusajs/medusa/security/policy), and in the Asaas API to Asaas.

## If a credential leaks

- **Asaas API key:** revoke it in the Asaas dashboard right away and create another one. Whoever has it can move money from your account.
- **Webhook token:** change it in the Asaas webhook and in `ASAAS_WEBHOOK_TOKEN`. Whoever has it can send fake payment events to your store. The plugin checks payments with Asaas before accepting them, but a fake event could capture a card hold before you meant to.

## Running it securely

The [README](./README.md) covers what your store must take care of: PCI-DSS scope, HTTPS, rate limiting the card route, and the webhook token.
