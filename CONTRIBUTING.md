# Contributing

Bug reports, fixes, and improvements are welcome. For anything larger than a fix, [open an issue](https://github.com/johanguse/medusa-plugin-asaas/issues) first, so we can agree on the approach before you write the code.

Found a security problem? Don't open an issue: follow [SECURITY.md](./SECURITY.md).

## Reporting a bug

Include the versions of the plugin, Medusa, and Node.js, your provider options, what you did, and what happened. If Asaas returned an error, include its `code`.

**Never post** API keys, webhook tokens, card data, or a real customer's CPF, email, or payment links. Replace them before pasting logs.

## Setting up

You need Node.js 22.22 or later, npm 11 or later, and Docker (or a Postgres server) for the end-to-end tests. Node.js 22 comes with npm 10, so update it with `npm install -g npm@11`.

```bash
git clone https://github.com/johanguse/medusa-plugin-asaas.git
cd medusa-plugin-asaas
npm ci
```

To try your changes in a Medusa application, follow [Medusa's guide to develop plugins locally](https://docs.medusajs.com/learn/fundamentals/plugins/create#3-publish-plugin-locally-for-development-and-testing).

The code is organized as described in [SPEC.md](./SPEC.md#21-directory-structure), which also explains how each Medusa operation maps to Asaas.

## Running the checks

CI runs all of these on every pull request, except for the sandbox tests.

```bash
# Types of the server and the Admin widget
npm run typecheck

# Unit tests
npm run test:unit

# End-to-end tests: a real Medusa server with the built plugin, against an in-memory Asaas.
# They need a Postgres server, where they create and drop their own database.
docker run --rm -d --name asaas-test-db -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:17-alpine
DB_HOST=localhost DB_PORT=55432 DB_USERNAME=postgres DB_PASSWORD=test npm run test:integration

# Sandbox tests: check what the plugin assumes about Asaas against your own sandbox account.
# No money moves, but they leave test customers and charges there.
# The single quotes keep the shell from expanding the key.
ASAAS_SANDBOX_API_KEY='$aact_hmlg_...' npm run test:sandbox
```

Run the sandbox tests when you change how the plugin calls Asaas.

## Rules that protect merchants and shoppers

This plugin moves money, so some rules are stricter than usual:

- **Card data never reaches the database, logs, or workflows.** It only goes through `POST /store/asaas/credit-cards` on its way to Asaas.
- **Never repeat a `POST` that moves money.** Asaas has no idempotency keys, and a timeout doesn't mean the operation failed. Look it up first, as `core/charges.ts` does.
- **Decide on the live status of a charge,** not on the one stored in Medusa, which may be outdated.
- **Amounts are in reais** (`149.90`) in both Medusa and Asaas. Never multiply or divide by 100.
- **Every behavior change comes with a test.** If it involves Medusa's own flows, add an end-to-end test: mocks have hidden real bugs here before.
- **`FakeAsaas` must behave like [the Asaas documentation](https://docs.asaas.com) says.** If the sandbox behaves differently, change the fake too.

## Opening a pull request

1. Create a branch from `main`.
2. Make your change, with tests, and update the README or `SPEC.md` if they no longer match.
3. Open the pull request explaining the problem and how you solved it. Keep unrelated changes in separate pull requests.

Maintainers label pull requests `breaking`, `enhancement`, `bug`, or `documentation`, which decides their section in the release notes.

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).

## Releasing

For maintainers. The version follows [Semantic Versioning](https://semver.org). While it's `0.x`, breaking changes increase the minor version.

```bash
npm version minor   # or patch, or prerelease --preid=beta: updates package.json, commits, and tags
git push --follow-tags
```

To release the version that is already in `package.json`, tag it directly: `git tag -a v0.1.0 -m v0.1.0 && git push origin v0.1.0`.

Pushing the tag starts the [Release workflow](./.github/workflows/release.yml). It runs every check, builds the package, and creates a GitHub release with the package attached and notes generated from the merged pull requests. If the repository variable `NPM_PUBLISH` is `true`, it then publishes that same package to npm. Versions with a suffix, like `0.2.0-beta.0`, become pre-releases, and go to npm as `next`.

### Setting up npm, once

npm only accepts a publish from GitHub Actions for a package that already exists:

1. Download the package from the first GitHub release, and publish it from your computer: `npm login`, then `npm publish ./medusa-plugin-asaas-0.1.0.tgz`.
2. On npmjs.com, open the package's **Settings → Trusted publishing** and add GitHub Actions with this repository and the workflow `release.yml`. Allow `npm publish`.
3. In the GitHub repository, open **Settings → Secrets and variables → Actions → Variables** and add `NPM_PUBLISH` with the value `true`.

npm discards a trusted publisher that isn't used within 2 days, so do steps 2 and 3 right before the next release.
