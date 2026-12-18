import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { WorkflowManager } from "@medusajs/framework/orchestration"
import path from "path"
import expireAsaasPaymentsJob from "../../.medusa/server/src/jobs/expire-asaas-payments"
import { Charge, FakeAsaas } from "../helpers/fake-asaas"
import { seedStore } from "../helpers/store"

jest.setTimeout(180_000)

const asaas = new FakeAsaas()
// The provider's client keeps a reference to `fetch` when the application boots
globalThis.fetch = asaas.fetch as typeof fetch

const WEBHOOK_TOKEN = "integration_test_webhook_token_at_least_32_characters"
/** Medusa waits this long before processing a webhook, to let the checkout finish. */
const WEBHOOK_DELAY_MS = 5_000
const CPF = "24971563792"
const PIX = "pp_asaas-pix_asaas"
const BOLETO = "pp_asaas-boleto_asaas"
const CARD = "pp_asaas-credit-card_asaas"
const CARD_PREAUTH = "pp_asaas-credit-card_preauth"

const CARD_NUMBER = "4111111111111111"
const SECURITY_CODE = "737"
const RAW_CARD = {
  credit_card: {
    holderName: "MARIA SILVA",
    number: CARD_NUMBER,
    expiryMonth: "8",
    expiryYear: "2030",
    ccv: SECURITY_CODE,
  },
  credit_card_holder_info: {
    name: "Maria Silva",
    email: "maria@example.com",
    cpfCnpj: CPF,
    postalCode: "01310-100",
    addressNumber: "1000",
    phone: "11999998888",
  },
}

medusaIntegrationTestRunner({
  moduleName: "asaas",
  cwd: path.resolve(__dirname, "../app"),
  testSuite: ({ api, getContainer, dbConnection }) => {
    let container: MedusaContainer
    let store: Awaited<ReturnType<typeof seedStore>>

    beforeEach(async () => {
      asaas.reset()
      container = getContainer()
      store = await seedStore(container)
    })

    // ---- What a storefront, an admin, and Asaas do ----

    const post = async (url: string, body: unknown = {}, headers: object = store.storeHeaders) => {
      const { status, data } = await api.post(url, body, { headers, validateStatus: () => true })
      return { status, data }
    }
    const admin = (url: string, body: unknown = {}) => post(url, body, store.adminHeaders)

    async function createCart(quantity = 1, headers: object = store.storeHeaders) {
      const address = {
        first_name: "Maria",
        last_name: "Silva",
        address_1: "Av. Paulista, 1000",
        city: "São Paulo",
        postal_code: "01310-100",
        country_code: "br",
      }
      const { data } = await post(
        "/store/carts",
        {
          region_id: store.regionId,
          email: "maria@example.com",
          shipping_address: address,
          billing_address: address,
          items: [{ variant_id: store.variantId, quantity }],
        },
        headers
      )
      return data.cart
    }

    async function startPayment(
      cartId: string,
      providerId: string,
      data: object,
      headers: object = store.storeHeaders
    ) {
      const collection = await post("/store/payment-collections", { cart_id: cartId }, headers)
      return post(
        `/store/payment-collections/${collection.data.payment_collection.id}/payment-sessions`,
        { provider_id: providerId, data },
        headers
      )
    }

    const complete = (cartId: string) => post(`/store/carts/${cartId}/complete`)

    // As a storefront's server does, passing the shopper's IP
    const tokenize = (cartId: string, overrides: object = {}, headers: object = {}) =>
      post(
        "/store/asaas/credit-cards",
        { cart_id: cartId, cpf_cnpj: CPF, remote_ip: "200.221.30.15", ...RAW_CARD, ...overrides },
        {
          ...store.storeHeaders,
          "x-asaas-remote-ip-secret": "integration_test_remote_ip_secret_32_characters",
          ...headers,
        }
      )

    async function payWithCard({ quantity = 1, providerId = CARD, installments = 1 } = {}) {
      const cart = await createCart(quantity)
      const card = await tokenize(cart.id, { provider_id: providerId })
      await startPayment(cart.id, providerId, {
        ...card.data.session_data,
        installment_count: installments,
      })
      const { data } = await complete(cart.id)
      expect(data).toMatchObject({ type: "order" })
      return getOrder(data.order.id)
    }

    async function payLaterWith(providerId: string) {
      const cart = await createCart()
      await startPayment(cart.id, providerId, { cpf_cnpj: CPF })
      const { data } = await complete(cart.id)
      expect(data).toMatchObject({ type: "order" })
      return { order: await getOrder(data.order.id), charge: asaas.open[0] }
    }

    async function sendWebhook(event: string, charge: Charge, token = WEBHOOK_TOKEN) {
      return post(
        "/hooks/payment/asaas_asaas",
        { id: `evt_${event}_${charge.id}`, event, payment: charge },
        { "asaas-access-token": token }
      )
    }

    async function waitFor<T>(read: () => Promise<T>, isReady: (value: T) => boolean): Promise<T> {
      const deadline = Date.now() + WEBHOOK_DELAY_MS * 2
      while (Date.now() < deadline) {
        const value = await read()
        if (isReady(value)) return value
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return read()
    }

    // ---- What ended up in Medusa ----

    async function getOrder(id: string) {
      const { data } = await container.resolve(ContainerRegistrationKeys.QUERY).graph({
        entity: "order",
        fields: [
          "id",
          "status",
          "total",
          "summary.*",
          "payment_collections.*",
          "payment_collections.payments.*",
          "payment_collections.payments.captures.*",
          "payment_collections.payments.refunds.*",
          "payment_collections.payment_sessions.*",
        ],
        filters: { id },
      })
      // Serialized like the API does, so amounts are numbers instead of BigNumber objects
      return JSON.parse(JSON.stringify(data[0]))
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const paymentOf = (order: any) => order.payment_collections[0].payments[0]
    const listSessions = () => container.resolve(Modules.PAYMENT).listPaymentSessions({})
    const listReservations = () => container.resolve(Modules.INVENTORY).listReservationItems({})

    /** Waits for the Admin notification with this title, which subscribers create asynchronously. */
    async function adminNotification(title: string) {
      const notifications = await waitFor(
        () => container.resolve(Modules.NOTIFICATION).listNotifications({ channel: "feed" }),
        (list) => list.some((n) => n.data?.title === title)
      )
      return notifications.filter((n) => n.data?.title === title)
    }

    async function expireSession(sessionId: string) {
      await dbConnection.raw(
        `update payment_session set data = jsonb_set(data, '{expires_at}', '"2020-01-01T00:00:00.000Z"') where id = ?`,
        [sessionId]
      )
    }

    /** Every value stored in the database, to look for card data anywhere. */
    async function dumpDatabase(): Promise<string> {
      const { rows: tables } = await dbConnection.raw(
        `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`
      )
      const dumps = await Promise.all(
        tables.map(({ table_name }: { table_name: string }) =>
          dbConnection.raw(`select coalesce(json_agg(t)::text, '') as dump from "${table_name}" t`)
        )
      )
      return dumps.map(({ rows }) => rows[0].dump).join("\n")
    }

    describe("credit card", () => {
      it("refuses raw card data in payment sessions, before it's stored", async () => {
        const cart = await createCart()
        const response = await startPayment(cart.id, CARD, {
          cpf_cnpj: CPF,
          remote_ip: "200.221.30.15",
          ...RAW_CARD,
        })

        expect(response.status).toBe(400)
        expect(response.data.message).toContain("/store/asaas/credit-cards")
        expect(await listSessions()).toHaveLength(0)

        // The same through the route that updates a session
        const { data } = await startPayment(cart.id, CARD, {})
        const { id, payment_sessions } = data.payment_collection
        const update = await post(
          `/store/payment-collections/${id}/payment-sessions/${payment_sessions[0].id}`,
          { client_data: RAW_CARD }
        )
        expect(update.status).toBe(400)
        expect(await dumpDatabase()).not.toContain(CARD_NUMBER)
      })

      it("charges a tokenized card once, when the cart is completed, storing no card data", async () => {
        const cart = await createCart()
        const card = await tokenize(cart.id)
        expect(card.data.card).toEqual({ brand: "VISA", last4: "1111" })

        const session = await startPayment(cart.id, CARD, card.data.session_data)
        expect(session.status).toBe(200)
        expect(asaas.open).toHaveLength(0)

        const { data } = await complete(cart.id)
        expect(data.type).toBe("order")
        expect(asaas.open).toMatchObject([{ status: "CONFIRMED", value: 100 }])

        const payment = paymentOf(await getOrder(data.order.id))
        expect(payment.captured_at).toBeTruthy()
        expect(payment.data).toMatchObject({ value: 100, credit_card_token: null })

        // The webhook that follows changes nothing
        await sendWebhook("PAYMENT_CONFIRMED", asaas.open[0])
        await new Promise((resolve) => setTimeout(resolve, WEBHOOK_DELAY_MS + 1_000))
        const order = await getOrder(data.order.id)
        expect(paymentOf(order).captures).toHaveLength(1)
        expect(order.summary.paid_total).toBe(100)

        const database = await dumpDatabase()
        expect(database).not.toContain(CARD_NUMBER)
        expect(database).not.toContain("MARIA SILVA")
        expect(database).not.toContain(`"${SECURITY_CODE}"`)
      })

      it("doesn't charge shoppers who change the cart after choosing the card", async () => {
        const cart = await createCart()
        const card = await tokenize(cart.id)
        await startPayment(cart.id, CARD, card.data.session_data)

        await post(`/store/carts/${cart.id}/line-items/${cart.items[0].id}`, { quantity: 2 })

        expect(await listSessions()).toHaveLength(0)
        expect(asaas.open).toHaveLength(0)

        await startPayment(cart.id, CARD, card.data.session_data)
        await complete(cart.id)
        expect(asaas.open).toMatchObject([{ status: "CONFIRMED", value: 200 }])
      })

      it("only lets a server with the secret choose the payer's IP", async () => {
        const cart = await createCart()

        const forged = await tokenize(cart.id, {}, { "x-asaas-remote-ip-secret": "wrong" })
        expect(forged.status).toBe(400)
        expect(forged.data.message).toContain("remoteIpSecret")
        expect(asaas.requests).not.toContainEqual(expect.stringContaining("tokenizeCreditCard"))
      })

      it("refuses a tokenized card whose customer or IP was changed", async () => {
        const cart = await createCart()
        const card = await tokenize(cart.id)

        const response = await startPayment(cart.id, CARD, {
          ...card.data.session_data,
          remote_ip: "200.221.30.16",
        })

        expect(response.status).toBe(400)
        expect(response.data.message).toContain("card_signature")
      })

      it("finds the charge instead of charging again when Asaas times out", async () => {
        const cart = await createCart()
        const card = await tokenize(cart.id)
        await startPayment(cart.id, CARD, card.data.session_data)

        asaas.timeouts.push(/^POST \/payments$/)
        const { data } = await complete(cart.id)

        expect(data.type).toBe("order")
        expect(asaas.open).toHaveLength(1)
      })

      it("shows why a declined card can't be used", async () => {
        const cart = await createCart()
        const response = await tokenize(cart.id, {
          credit_card: { ...RAW_CARD.credit_card, number: "5184019740373151" },
        })

        expect(response.status).toBe(400)
        expect(response.data.message).toContain("not authorized")
      })

      it("only tokenizes cards for an open cart", async () => {
        expect((await tokenize("cart_unknown")).status).toBe(404)
      })

      it("ignores session data that points to somebody else's paid charge", async () => {
        await payWithCard()
        const [paid] = asaas.open

        const cart = await createCart()
        await startPayment(cart.id, CARD, {
          id: paid.id,
          external_reference: paid.externalReference,
          status: "CONFIRMED",
          value: 100,
        })
        const { data } = await complete(cart.id)

        expect(data).toMatchObject({
          type: "invalid_data",
          message: expect.stringContaining("No card to charge"),
        })
        expect(asaas.open).toHaveLength(1)
      })

      it("refunds an installment plan in full", async () => {
        const order = await payWithCard({ quantity: 3, installments: 3 })
        expect(asaas.open).toHaveLength(3)
        expect(paymentOf(order).data).toMatchObject({
          value: 300,
          credit_card: { installment_count: 3, installment_value: 100 },
        })

        const response = await admin(`/admin/payments/${paymentOf(order).id}/refund`, { amount: 300 })

        expect(response.status).toBe(200)
        expect(asaas.open.map((c) => c.refunds[0].value)).toEqual([100, 100, 100])
      })

      it("refunds part of an installment plan beyond the value of one installment", async () => {
        const order = await payWithCard({ quantity: 3, installments: 3 })

        const refund = (amount: number) =>
          admin(`/admin/payments/${paymentOf(order).id}/refund`, { amount })
        expect((await refund(150)).status).toBe(200)
        expect((await refund(200)).status).toBe(400)

        const refunded = asaas.open.flatMap((c) => c.refunds).reduce((sum, r) => sum + r.value, 0)
        expect(refunded).toBe(150)
      })

      it("recognizes a refund that went through after Medusa gave up on it", async () => {
        const order = await payWithCard({ quantity: 2 })
        const refund = () => admin(`/admin/payments/${paymentOf(order).id}/refund`, { amount: 50 })

        asaas.late.push(/refund$/)
        expect((await refund()).status).not.toBe(200)
        asaas.applyLate()

        // The admin retries, which creates a new Medusa refund with a new idempotency key
        expect((await refund()).status).toBe(200)
        expect(asaas.open[0].refunds).toHaveLength(1)
        expect(paymentOf(await getOrder(order.id)).refunds).toMatchObject([{ amount: 50 }])
        expect(await adminNotification("Asaas refund recorded without refunding again")).toHaveLength(1)

        // It was Medusa's own records, not the payment's data, that told the refunds apart
        const paymentModule = container.resolve(Modules.PAYMENT)
        const [failed, retried] = await paymentModule.listRefunds(
          { payment_id: paymentOf(order).id },
          { withDeleted: true, order: { created_at: "ASC" } }
        )
        const provider = (paymentModule as any).paymentProviderService_.retrieveProvider(CARD)
        expect(await provider.medusaRefunds_.isLive(failed.id)).toBe(false)
        expect(await provider.medusaRefunds_.isLive(retried.id)).toBe(true)
        // The refund in progress is live, and the failed one is left out of the total
        expect(await provider.medusaRefunds_.othersTotal(retried.id)).toBe(0)
      })

      it("doesn't refund twice when the refund times out", async () => {
        const order = await payWithCard({ quantity: 2 })

        asaas.timeouts.push(/refund$/)
        const response = await admin(`/admin/payments/${paymentOf(order).id}/refund`, { amount: 50 })

        expect(response.status).toBe(200)
        expect(asaas.open[0].refunds).toMatchObject([{ value: 50 }])
        expect(paymentOf(await getOrder(order.id)).refunds).toHaveLength(1)
      })

      it("holds the card limit and captures every installment later", async () => {
        const order = await payWithCard({
          quantity: 3,
          installments: 3,
          providerId: CARD_PREAUTH,
        })
        expect(asaas.open.map((c) => c.status)).toEqual(Array(3).fill("AUTHORIZED"))
        expect(paymentOf(order).captured_at).toBeNull()

        const response = await admin(`/admin/payments/${paymentOf(order).id}/capture`)

        expect(response.status).toBe(200)
        expect(asaas.open.map((c) => c.status)).toEqual(Array(3).fill("CONFIRMED"))
        expect((await getOrder(order.id)).summary.paid_total).toBe(300)
      })

      it("releases the card hold when the order is canceled", async () => {
        const order = await payWithCard({ providerId: CARD_PREAUTH })

        await admin(`/admin/orders/${order.id}/cancel`)

        expect(asaas.open[0].status).toBe("REFUNDED")
      })
    })

    describe("PIX and Boleto", () => {
      it("lets a logged-in customer without a CPF in their account pay", async () => {
        const credentials = { email: "ana@example.com", password: "supersecret" }
        const registration = await post("/auth/customer/emailpass/register", credentials)
        const bearer = (token: string) => ({
          ...store.storeHeaders,
          Authorization: `Bearer ${token}`,
        })
        await post("/store/customers", { email: credentials.email }, bearer(registration.data.token))
        const login = await post("/auth/customer/emailpass", credentials)
        const headers = bearer(login.data.token)

        const cart = await createCart(1, headers)
        const response = await startPayment(cart.id, PIX, { cpf_cnpj: CPF }, headers)

        expect(response.status).toBe(200)
        expect(response.data.payment_collection.payment_sessions[0].data.pix.payload).toBeTruthy()
        expect([...asaas.customers.values()]).toMatchObject([
          { cpfCnpj: CPF, email: "ana@example.com", externalReference: expect.stringMatching(/^cus_/) },
        ])
      })

      it("places an unpaid order and captures it when Asaas confirms the payment", async () => {
        const { order, charge } = await payLaterWith(PIX)
        expect(order.payment_collections[0].payments).toHaveLength(0)
        expect(order.payment_collections[0].payment_sessions[0].status).toBe("pending_authorization")
        expect(order.summary.paid_total).toBe(0)

        charge.status = "RECEIVED"
        expect((await sendWebhook("PAYMENT_RECEIVED", charge)).status).toBe(200)

        const paid = await waitFor(
          () => getOrder(order.id),
          (o) => o.summary.paid_total > 0
        )
        expect(paid.summary.paid_total).toBe(100)
        expect(paymentOf(paid).captured_at).toBeTruthy()
      })

      it("shows chargebacks on the payment and in the Admin notifications, once", async () => {
        const order = await payWithCard()
        const charge = {
          ...asaas.open[0],
          chargeback: { status: "REQUESTED", reason: "ABSENCE_OF_PRINT", deadlineToSendDisputeDocuments: "2026-12-30" },
        }

        await sendWebhook("PAYMENT_CHARGEBACK_REQUESTED", charge)
        await sendWebhook("PAYMENT_CHARGEBACK_REQUESTED", charge) // Asaas redelivers events

        const updated = await waitFor(
          () => getOrder(order.id),
          (o) => Boolean(paymentOf(o).data.chargeback)
        )
        expect(paymentOf(updated).data.chargeback).toMatchObject({
          status: "REQUESTED",
          reason: "ABSENCE_OF_PRINT",
        })
        const [notification] = await adminNotification("Asaas chargeback")
        expect(notification.data?.description).toContain(order.id)
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        expect(await adminNotification("Asaas chargeback")).toHaveLength(1)
      })

      it("replies 401 to webhooks with the wrong token, so Asaas keeps the event", async () => {
        const { charge } = await payLaterWith(PIX)

        expect((await sendWebhook("PAYMENT_RECEIVED", charge, "wrong")).status).toBe(401)
        expect((await sendWebhook("PAYMENT_RECEIVED", charge)).status).toBe(200)
      })

      it("keeps the session when the cart changes after the shopper paid", async () => {
        const cart = await createCart()
        await startPayment(cart.id, PIX, { cpf_cnpj: CPF })
        asaas.open[0].status = "RECEIVED"

        const response = await post(`/store/carts/${cart.id}/line-items/${cart.items[0].id}`, {
          quantity: 2,
        })

        expect(response.status).toBeGreaterThanOrEqual(400)
        expect(await listSessions()).toHaveLength(1)
      })

      it("leaves no charge behind when the QR code can't be generated", async () => {
        const cart = await createCart()
        asaas.failures.push(/pixQrCode$/)

        expect((await startPayment(cart.id, PIX, { cpf_cnpj: CPF })).status).toBe(400)
        expect(asaas.charges.size).toBe(1)
        expect(asaas.open).toHaveLength(0)
      })

      it("schedules the expiry job", () => {
        const { options } = WorkflowManager.getWorkflow("job-expire-asaas-payments")!
        expect(options.schedule).toMatchObject({ cron: "*/5 * * * *" })
      })

      it("expires unpaid orders: deletes the charge, cancels the order, and releases the stock", async () => {
        const { order } = await payLaterWith(PIX)
        expect(await listReservations()).toHaveLength(1)

        await expireAsaasPaymentsJob(container)
        expect((await getOrder(order.id)).status).toBe("pending")

        await expireSession(order.payment_collections[0].payment_sessions[0].id)
        await expireAsaasPaymentsJob(container)

        expect((await getOrder(order.id)).status).toBe("canceled")
        expect(asaas.open).toHaveLength(0)
        expect(await listReservations()).toHaveLength(0)
      })

      it("processes the payment instead of expiring the order if the webhook was lost", async () => {
        const { order, charge } = await payLaterWith(BOLETO)
        charge.status = "RECEIVED"

        await expireSession(order.payment_collections[0].payment_sessions[0].id)
        await expireAsaasPaymentsJob(container)

        const paid = await getOrder(order.id)
        expect(paid.status).toBe("pending")
        expect(paid.summary.paid_total).toBe(100)
      })

      it("deletes the charge when an unpaid order is canceled", async () => {
        const { order } = await payLaterWith(PIX)

        expect((await admin(`/admin/orders/${order.id}/cancel`)).status).toBe(200)

        await waitFor(async () => asaas.open.length, (open) => open === 0)
        expect(asaas.open).toHaveLength(0)
      })

      it("requests the refund of a paid Boleto and returns the page for the shopper", async () => {
        const { order, charge } = await payLaterWith(BOLETO)
        charge.status = "RECEIVED"
        await sendWebhook("PAYMENT_RECEIVED", charge)
        const paid = await waitFor(
          () => getOrder(order.id),
          (o) => o.summary.paid_total > 0
        )
        const refund = (amount: number) =>
          admin(`/admin/payments/${paymentOf(paid).id}/refund`, { amount })

        expect((await refund(50)).status).toBe(400)
        expect((await refund(100)).status).toBe(200)
        expect(paymentOf(await getOrder(order.id)).data.boleto.refund_request_url).toBe(
          `https://sandbox.asaas.com/refund/${charge.id}`
        )
      })

      it("never attaches a guest to the Asaas customer of someone else with the same CPF", async () => {
        asaas.customers.set("cus_victim", {
          id: "cus_victim",
          name: "Outra Pessoa",
          email: "outra@example.com",
          cpfCnpj: CPF,
        })
        const cart = await createCart()
        await startPayment(cart.id, PIX, { cpf_cnpj: CPF, customer_email: "maria@example.com" })

        expect(asaas.open[0].customer).not.toBe("cus_victim")
      })
    })
  },
})
