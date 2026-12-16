import { randomUUID } from "crypto"
import { AsaasBaseProvider } from "../core/asaas-base"
import { AsaasClient } from "../core/asaas-client"
import { AsaasBoletoProviderService } from "../services/asaas-boleto"
import { AsaasCreditCardProviderService } from "../services/asaas-credit-card"
import { AsaasPixProviderService } from "../services/asaas-pix"
import { AsaasPaymentResponse } from "../types/asaas-api"
import { ASAAS_BASE_URLS, AsaasOptions } from "../types/options"
import { AsaasSessionData } from "../types/session-data"

/**
 * Checks what the plugin assumes about Asaas against the real sandbox, where no money moves.
 *
 * Every run leaves its own test customer and charges in the sandbox account. Nothing is sent to
 * anyone: the customer has notifications disabled and an address at example.com.
 */
const API_KEY = process.env.ASAAS_SANDBOX_API_KEY
const describeSandbox = API_KEY ? describe : describe.skip

// docs.asaas.com/docs/testando-pagamento-com-cartão-de-crédito
const APPROVED_CARD = "4539656048392220"
const DECLINED_CARD = "5184019740373151"
const CPF = "24971563792"
const ALPHANUMERIC_CNPJ = "12.ABC.345/01DE-35"
const REMOTE_IP = "200.221.30.15"

jest.setTimeout(180_000)

describeSandbox("Asaas sandbox", () => {
  const email = `sandbox-${randomUUID()}@example.com`
  let client: AsaasClient
  let pix: AsaasPixProviderService
  let boleto: AsaasBoletoProviderService
  let card: AsaasCreditCardProviderService
  let preAuth: AsaasCreditCardProviderService

  beforeAll(() => {
    const options: AsaasOptions = {
      apiKey: API_KEY!,
      environment: "sandbox",
      webhookToken: "sandbox_smoke_test_webhook_token_32_chars_min",
      userAgent: "medusa-plugin-asaas-smoke/0.1.0",
      notificationDisabled: true,
    }
    client = new AsaasClient({
      apiKey: options.apiKey,
      baseUrl: ASAAS_BASE_URLS.sandbox,
      userAgent: options.userAgent!,
      defaultTimeoutMs: 30_000,
      cardTimeoutMs: 60_000,
    })
    pix = new AsaasPixProviderService({}, options, client)
    boleto = new AsaasBoletoProviderService({}, options, client)
    card = new AsaasCreditCardProviderService({}, options, client)
    preAuth = new AsaasCreditCardProviderService({}, { ...options, capture: false }, client)
  })

  async function simulate(paymentId: string, action: "confirm" | "overdue") {
    const response = await fetch(
      `${ASAAS_BASE_URLS.sandbox}/sandbox/payment/${paymentId}/${action}`,
      {
        method: "POST",
        headers: { access_token: API_KEY!, "User-Agent": "medusa-plugin-asaas-smoke/0.1.0" },
      }
    )
    if (!response.ok) {
      throw new Error(`Could not simulate '${action}': ${response.status} ${await response.text()}`)
    }
  }

  async function waitForStatus(paymentId: string, ...expected: string[]) {
    let payment: AsaasPaymentResponse
    for (let attempt = 0; attempt < 15; attempt++) {
      payment = await client.getPayment(paymentId)
      if (expected.includes(payment.status)) {
        return payment
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
    throw new Error(`Expected ${paymentId} to be ${expected.join("/")}, but it's ${payment!.status}`)
  }

  async function initiate(provider: AsaasBaseProvider, amount: number, data: object = {}) {
    const result = await provider.initiatePayment({
      amount,
      currency_code: "brl",
      data: {
        session_id: `payses_smoke_${randomUUID()}`,
        cpf_cnpj: CPF,
        customer_name: "Medusa Plugin Smoke Test",
        customer_email: email,
        ...data,
      },
    })
    return result.data as AsaasSessionData
  }

  async function tokenize(number = APPROVED_CARD) {
    const { data } = await card.savePaymentMethod({
      data: {
        cpf_cnpj: CPF,
        customer_email: email,
        remote_ip: REMOTE_IP,
        credit_card: {
          holderName: "MARIA SILVA",
          number,
          expiryMonth: "12",
          expiryYear: String(new Date().getFullYear() + 3),
          ccv: "123",
        },
        credit_card_holder_info: {
          name: "Maria Silva",
          email,
          cpfCnpj: CPF,
          postalCode: "01310-100",
          addressNumber: "1000",
          phone: "11999998888",
        },
      },
    })
    return {
      credit_card_token: String(data?.creditCardToken),
      asaas_customer_id: String(data?.customer),
      remote_ip: REMOTE_IP,
    }
  }

  async function chargeCard(
    provider: AsaasCreditCardProviderService,
    amount: number,
    installments = 1
  ) {
    const session = await initiate(provider, amount, {
      ...(await tokenize()),
      installment_count: installments,
    })
    const { status, data } = await provider.authorizePayment({ data: session })
    return { status, session, data: data as AsaasSessionData & { id: string } }
  }

  const refund = (provider: AsaasBaseProvider, data: AsaasSessionData, amount: number, key: string) =>
    provider.refundPayment({ data, amount, context: { idempotency_key: key } })

  const statusesOfPlan = async (data: AsaasSessionData) =>
    (await client.listInstallmentPayments(data.credit_card!.installment_id!)).data.map(
      ({ status }) => status
    )

  const sum = (values: number[]) =>
    Math.round(values.reduce((total, value) => total + value, 0) * 100) / 100

  describe("PIX", () => {
    it("creates a charge with a QR code, finds it by session, and deletes it", async () => {
      const session = await initiate(pix, 19.9)

      expect(session.id).toMatch(/^pay_/)
      expect(session.pix?.payload).toBeTruthy()
      const { data: found } = await client.listPayments({
        externalReference: session.external_reference,
      })
      expect(found.map(({ id }) => id)).toEqual([session.id])

      expect((await pix.deletePayment({ data: session })).data?.status).toBe("DELETED")
      const deleted = await client.getPayment(session.id!).catch(() => ({ deleted: true }))
      expect(deleted.deleted).toBe(true)
    })

    it("deletes an overdue charge", async () => {
      const session = await initiate(pix, 19.9)
      await simulate(session.id!, "overdue")
      await waitForStatus(session.id!, "OVERDUE")

      expect((await pix.deletePayment({ data: session })).data?.status).toBe("DELETED")
    })

    it("protects a paid charge from deletion, and refunds part of it only once", async () => {
      const session = await initiate(pix, 50)
      await simulate(session.id!, "confirm")
      await waitForStatus(session.id!, "RECEIVED", "CONFIRMED")

      expect((await pix.authorizePayment({ data: session })).status).toBe("captured")
      await expect(pix.deletePayment({ data: session })).rejects.toMatchObject({
        code: "payment_session_already_paid",
      })

      const key = `ref_${randomUUID()}`
      await refund(pix, session, 20, key)
      await refund(pix, session, 20, key)
      const { refunds } = await client.getPayment(session.id!)
      expect(refunds?.map(({ value }) => value)).toEqual([20])
    })
  })

  it("Boleto: returns the digitable line, and the page that collects the refund's bank account", async () => {
    const session = await initiate(boleto, 80)
    expect(session.boleto?.identification_field).toBeTruthy()
    expect(session.boleto?.bank_slip_url).toMatch(/^https:/)

    await simulate(session.id!, "confirm")
    await waitForStatus(session.id!, "RECEIVED", "CONFIRMED")

    const { data } = await refund(boleto, session, 80, `ref_${randomUUID()}`)
    expect((data as AsaasSessionData).boleto?.refund_request_url).toMatch(/^https:/)
  })

  it("accepts an alphanumeric CNPJ", async () => {
    const session = await initiate(pix, 19.9, { cpf_cnpj: ALPHANUMERIC_CNPJ })
    const { data: customers } = await client.listCustomers({ cpfCnpj: "12ABC34501DE35" })
    await pix.deletePayment({ data: session })

    expect(customers.map(({ id }) => id)).toContain(session.customer_id)
  })

  describe("credit card", () => {
    it("charges a token once, and refunds part of it only once", async () => {
      const { status, session, data } = await chargeCard(card, 60)
      expect(status).toBe("captured")
      expect(data.credit_card?.last4).toBe(APPROVED_CARD.slice(-4))

      const again = await card.authorizePayment({ data: session })
      expect(again.data?.id).toBe(data.id)

      const key = `ref_${randomUUID()}`
      await refund(card, data, 25, key)
      await refund(card, data, 25, key)
      const { refunds } = await client.getPayment(data.id)
      expect(refunds?.map(({ value }) => value)).toEqual([25])
    })

    it("reports a declined card, and leaves no charge behind", async () => {
      const sessionId = `payses_smoke_${randomUUID()}`
      const pay = async () => {
        const session = await initiate(card, 30, {
          session_id: sessionId,
          ...(await tokenize(DECLINED_CARD)),
        })
        return card.authorizePayment({ data: session })
      }

      await expect(pay()).rejects.toMatchObject({ type: "invalid_data" })
      expect((await client.listPayments({ externalReference: sessionId })).data).toEqual([])
    })

    it("rejects a token used with another customer", async () => {
      const other = await client.createCustomer({
        name: "Medusa Plugin Smoke Test 2",
        cpfCnpj: CPF,
        email: `other-${email}`,
        notificationDisabled: true,
      })
      const session = await initiate(card, 30, {
        ...(await tokenize()),
        asaas_customer_id: other.id,
      })

      await expect(card.authorizePayment({ data: session })).rejects.toThrow()
    })

    it("refunds an installment plan beyond the value of one installment, then the rest", async () => {
      const { status, data } = await chargeCard(card, 100.01, 3)
      expect(status).toBe("captured")
      expect(data.value).toBe(100.01)
      expect(data.credit_card?.installment_value).toBeLessThan(34)

      const planId = data.credit_card!.installment_id!
      expect((await client.getInstallment(planId)).value).toBe(100.01)

      const refundedTotal = async () =>
        sum(((await client.getInstallment(planId)).refunds ?? []).map(({ value }) => value))
      await refund(card, data, 50, `ref_${randomUUID()}`)
      expect(await refundedTotal()).toBe(50)
      await refund(card, data, 50.01, `ref_${randomUUID()}`)
      expect(await refundedTotal()).toBe(100.01)
    })
  })

  describe("pre-authorization", () => {
    it("captures a hold", async () => {
      const { status, data } = await chargeCard(preAuth, 40)
      expect(status).toBe("authorized")

      await preAuth.capturePayment({ data })
      await waitForStatus(data.id, "CONFIRMED", "RECEIVED")
    })

    it("releases a hold", async () => {
      const { data } = await chargeCard(preAuth, 40)

      await preAuth.cancelPayment({ data })
      await waitForStatus(data.id, "REFUNDED")
    })

    it("captures every installment of a plan", async () => {
      const { status, data } = await chargeCard(preAuth, 90, 3)
      expect(status).toBe("authorized")

      await preAuth.capturePayment({ data })
      await waitForStatus(data.id, "CONFIRMED", "RECEIVED")
      expect(await statusesOfPlan(data)).toEqual(Array(3).fill("CONFIRMED"))
    })

    it("releases every installment of a plan", async () => {
      const { data } = await chargeCard(preAuth, 90, 3)

      await preAuth.cancelPayment({ data })
      await waitForStatus(data.id, "REFUNDED")
      expect(await statusesOfPlan(data)).toEqual(Array(3).fill("REFUNDED"))
    })
  })
})
