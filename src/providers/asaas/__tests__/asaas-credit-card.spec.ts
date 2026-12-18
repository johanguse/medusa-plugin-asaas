import { AsaasApiError, AsaasUnknownOutcomeError } from "../core/asaas-client"
import { AsaasCharges } from "../core/charges"
import { AsaasCreditCardProviderService } from "../services/asaas-credit-card"
import { AsaasOptions } from "../types/options"
import { signCardSession } from "../utils/card-session"
import { charge, createMockClient, listOf, VALID_OPTIONS } from "./mock-client"

class TestCardProvider extends AsaasCreditCardProviderService {
  protected override readonly charges_ = new AsaasCharges(this.client_, 0)
}

const CARD = {
  credit_card_token: "token_1",
  asaas_customer_id: "cus_1",
  remote_ip: "200.221.30.15",
}
const TOKENIZED = { ...CARD, card_signature: signCardSession(VALID_OPTIONS.apiKey, CARD) }

const cardCharge = (overrides = {}) =>
  charge({
    billingType: "CREDIT_CARD",
    status: "CONFIRMED",
    creditCard: { creditCardNumber: "3412", creditCardBrand: "VISA", creditCardToken: "token_1" },
    ...overrides,
  })

function setup(options: Partial<AsaasOptions> = {}) {
  const client = createMockClient()
  const provider = new TestCardProvider({}, { ...VALID_OPTIONS, ...options }, client)
  const initiate = (data: object = TOKENIZED, amount = 100) =>
    provider.initiatePayment({
      amount,
      currency_code: "brl",
      data: { session_id: "payses_1", ...data },
    })
  return { client, provider, initiate }
}

describe("AsaasCreditCardProviderService", () => {
  describe("initiatePayment", () => {
    it("creates no charge, with or without a card", async () => {
      const { client, initiate } = setup()

      for (const data of [{}, TOKENIZED]) {
        const result = await initiate(data)
        expect(result).toMatchObject({ id: "payses_1", status: "pending", data: { id: null } })
      }
      expect(client.createPayment).not.toHaveBeenCalled()
    })

    it("overrides every field a shopper could forge", async () => {
      const { initiate } = setup()
      const { data } = await initiate({
        id: "pay_of_someone_else",
        external_reference: "payses_of_someone_else",
        status: "CONFIRMED",
        value: 1,
      })

      expect(data).toMatchObject({
        id: null,
        external_reference: "payses_1",
        status: "PENDING",
        value: 100,
        credit_card_token: null,
      })
    })

    it("validates installments and the payer's IP", async () => {
      const { initiate } = setup({ maxInstallments: 6, minInstallmentValue: 10 })

      await expect(initiate({ installment_count: 8 }, 200)).rejects.toThrow("exceeds configured")
      await expect(initiate({ installment_count: 3 }, 25)).rejects.toThrow("below minimum allowed")
      await expect(initiate({ installment_count: 1.5 })).rejects.toThrow("positive integer")
      await expect(initiate({ ...TOKENIZED, remote_ip: "10.0.0.1" })).rejects.toThrow("remote_ip")
    })

    it("refuses a card whose customer or IP was changed after tokenizing it", async () => {
      const { initiate } = setup()

      for (const forged of [
        { asaas_customer_id: "cus_of_someone_else" },
        { remote_ip: "200.221.30.16" },
        { credit_card_token: "token_2" },
        { card_signature: undefined },
      ]) {
        await expect(initiate({ ...TOKENIZED, ...forged })).rejects.toThrow("unchanged")
      }
    })
  })

  describe("authorizePayment", () => {
    it("charges the card and forgets it", async () => {
      const { client, provider, initiate } = setup()
      client.createPayment.mockResolvedValue(cardCharge())

      const session = await initiate({ ...TOKENIZED, installment_count: 1 })
      const result = await provider.authorizePayment({ data: session.data })

      const [payload, isCardTransaction] = client.createPayment.mock.calls[0]
      expect(isCardTransaction).toBe(true)
      expect(payload).toMatchObject({
        customer: "cus_1",
        value: 100,
        creditCardToken: "token_1",
        remoteIp: "200.221.30.15",
        externalReference: "payses_1",
      })
      // Asaas rejects these on single payments
      expect(payload).not.toHaveProperty("installmentCount")
      expect(payload).not.toHaveProperty("totalValue")
      expect(payload).not.toHaveProperty("authorizeOnly")

      expect(result).toMatchObject({
        status: "captured",
        data: {
          id: "pay_1",
          credit_card: { brand: "VISA", last4: "3412" },
          credit_card_token: null,
          remote_ip: null,
        },
      })
      expect(JSON.stringify(result.data)).not.toContain("token_1")
    })

    it("only holds the limit with capture: false, and keeps the total of the plan", async () => {
      const { client, provider, initiate } = setup({ capture: false })
      client.createPayment.mockResolvedValue(
        cardCharge({ status: "AUTHORIZED", value: 50, installment: "plan_1", installmentNumber: 1 })
      )

      const session = await initiate({ ...TOKENIZED, installment_count: 3 }, 150)
      const result = await provider.authorizePayment({ data: session.data })

      const [payload] = client.createPayment.mock.calls[0]
      expect(payload).toMatchObject({ authorizeOnly: true, installmentCount: 3, totalValue: 150 })
      expect(payload).not.toHaveProperty("value")
      expect(result).toMatchObject({
        status: "authorized",
        data: { value: 150, credit_card: { installment_count: 3, installment_value: 50 } },
      })
    })

    it("never charges a session twice", async () => {
      const { client, provider, initiate } = setup()
      const session = await initiate()
      client.listPayments.mockResolvedValue(
        listOf(
          cardCharge({ id: "pay_2", installment: "plan_1", installmentNumber: 2 }),
          cardCharge({ id: "pay_1", installment: "plan_1", installmentNumber: 1 })
        )
      )

      const result = await provider.authorizePayment({ data: session.data })

      expect(client.createPayment).not.toHaveBeenCalled()
      expect(result.data?.id).toBe("pay_1")
    })

    it("surfaces timeouts without a charge, declines, and missing cards", async () => {
      const { client, provider, initiate } = setup()
      const { data } = await initiate()

      client.createPayment.mockRejectedValue(new AsaasUnknownOutcomeError("POST /payments", null))
      await expect(provider.authorizePayment({ data })).rejects.toThrow("unknown outcome")
      expect(client.createPayment).toHaveBeenCalledTimes(1)

      client.createPayment.mockRejectedValue(
        new AsaasApiError(400, [{ code: "invalid_creditCard", description: "internal reason" }])
      )
      await expect(provider.authorizePayment({ data })).rejects.toThrow("not authorized")

      const empty = await initiate({})
      await expect(provider.authorizePayment({ data: empty.data })).rejects.toThrow(
        "No card to charge"
      )
    })
  })

  describe("charging within Medusa's cart lock", () => {
    afterEach(() => jest.useRealTimers())

    it("leaves time to check a timed-out charge before the lock expires", async () => {
      const { client, provider, initiate } = setup()
      client.createPayment.mockResolvedValue(cardCharge())
      const { data } = await initiate()

      await provider.authorizePayment({ data })

      expect(client.listPayments.mock.calls[0][1]).toEqual({ maxTimeoutMs: 10_000, maxAttempts: 2 })
      const { maxTimeoutMs } = client.createPayment.mock.calls[0][2]!
      expect(maxTimeoutMs).toBeGreaterThan(70_000)
      expect(maxTimeoutMs).toBeLessThanOrEqual(80_000)
    })

    it("charges nothing if looking for an earlier charge took most of the time", async () => {
      jest.useFakeTimers({ now: 0, doNotFake: ["setTimeout", "setImmediate", "nextTick"] })
      const { client, provider, initiate } = setup()
      const { data } = await initiate()
      client.listPayments.mockImplementation(async () => {
        jest.setSystemTime(75_000)
        return listOf()
      })

      await expect(provider.authorizePayment({ data })).rejects.toThrow("Nothing was charged")
      expect(client.createPayment).not.toHaveBeenCalled()
    })
  })

  it("doesn't discard a session whose charge went through without Medusa knowing", async () => {
    const { client, provider, initiate } = setup()
    const { data } = await initiate()
    client.listPayments.mockResolvedValue(listOf(cardCharge()))

    await expect(provider.deletePayment({ data })).rejects.toMatchObject({
      code: "payment_session_already_paid",
    })
  })

  it("releases holds via refund, NOT delete", async () => {
    const { client, provider } = setup()
    client.getPayment.mockResolvedValue(cardCharge({ status: "AUTHORIZED" }))

    const { data } = await provider.cancelPayment({ data: { id: "pay_1" } })

    expect(client.refundPayment).toHaveBeenCalledWith("pay_1")
    expect(client.deletePayment).not.toHaveBeenCalled()
    expect(data?.status).toBe("REFUNDED")
  })

  it("resumes capturing a plan that was only captured in part", async () => {
    const { client, provider } = setup()
    const statuses: Record<string, string> = { pay_1: "CONFIRMED", pay_2: "AUTHORIZED" }
    const installment = (id: string) =>
      cardCharge({ id, status: statuses[id], value: 50, installment: "plan_1" })
    client.getPayment.mockImplementation(async (id) => installment(id))
    client.listInstallmentPayments.mockResolvedValue(
      listOf(installment("pay_1"), installment("pay_2"))
    )

    await provider.capturePayment({ data: { id: "pay_1", value: 100 } })

    expect(client.captureAuthorizedPayment.mock.calls).toEqual([["pay_2"]])
  })

  it("refuses to capture a charge that isn't paid", async () => {
    const { client, provider } = setup()
    client.getPayment.mockResolvedValue(charge())

    await expect(provider.capturePayment({ data: { id: "pay_1" } })).rejects.toThrow(
      "Cannot manually capture"
    )
  })

  describe("account holders and saved cards", () => {
    const customer = { id: "cust_1", email: "ana@example.com", first_name: "Ana" }

    it("doesn't create an account holder while the CPF is unknown", async () => {
      const { client, provider } = setup()

      expect(await provider.createAccountHolder({ context: { customer } })).toEqual({})
      expect(client.createCustomer).not.toHaveBeenCalled()
    })

    it("creates the account holder with the CPF in the customer's metadata", async () => {
      const { provider } = setup()
      const context = { customer: { ...customer, metadata: { cpf_cnpj: "24971563792" } } }

      expect(await provider.createAccountHolder({ context })).toMatchObject({ id: "cus_1" })
    })

    it("tokenizes a card without returning its data, and lists saved ones", async () => {
      const { client, provider } = setup()
      client.tokenizeCreditCard.mockResolvedValue({
        creditCardToken: "token_1",
        creditCardNumber: "8829",
        creditCardBrand: "MASTERCARD",
      })

      const saved = await provider.savePaymentMethod({
        data: {
          remote_ip: "200.221.30.15",
          credit_card: {
            holderName: "ANA COSTA",
            number: "5111111111118829",
            expiryMonth: "4",
            expiryYear: "2031",
            ccv: "456",
          },
          credit_card_holder_info: {
            name: "Ana Costa",
            email: "ana@example.com",
            cpfCnpj: "249.715.637-92",
            postalCode: "01310100",
            addressNumber: "100",
            phone: "11999997777",
          },
        },
      })

      expect(client.tokenizeCreditCard.mock.calls[0][0]).toMatchObject({
        customer: "cus_1",
        creditCard: { expiryMonth: "04" },
        creditCardHolderInfo: { cpfCnpj: "24971563792" },
      })
      expect(saved).toEqual({
        id: "token_1",
        data: {
          creditCardToken: "token_1",
          creditCardNumber: "8829",
          creditCardBrand: "MASTERCARD",
          customer: "cus_1",
          signature: signCardSession(VALID_OPTIONS.apiKey, CARD),
        },
      })

      const methods = await provider.listPaymentMethods({
        context: { account_holder: { data: { id: "cus_1", saved_cards: [saved.data] } } },
      })
      expect(methods.map(({ id }) => id)).toEqual(["token_1"])
    })
  })
})
