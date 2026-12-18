import { AsaasBaseProvider } from "../core/asaas-base"
import { AsaasApiError, AsaasUnknownOutcomeError } from "../core/asaas-client"
import { AsaasCharges } from "../core/charges"
import { AsaasHostedProviderService } from "../services/asaas-hosted"
import { AsaasPixProviderService } from "../services/asaas-pix"
import { charge, createMockClient, listOf, VALID_OPTIONS } from "./mock-client"

class TestPixProvider extends AsaasPixProviderService {
  protected override readonly charges_ = new AsaasCharges(this.client_, 0)
}

const timeout = (operation: string) => new AsaasUnknownOutcomeError(operation, new Error("timeout"))

describe("AsaasPixProviderService", () => {
  const NOW = new Date("2026-12-16T01:30:00Z") // Still December 15 in Brasília

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ["setTimeout"] })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  const initiate = (provider: AsaasBaseProvider, data: object = {}) =>
    provider.initiatePayment({
      amount: 149.9,
      currency_code: "brl",
      data: { session_id: "payses_1", cpf_cnpj: "249.715.637-92", ...data },
    })

  it("creates the charge in major units and returns the QR code", async () => {
    const client = createMockClient()
    client.createPayment.mockResolvedValue(charge({ value: 149.9 }))

    const provider = new AsaasPixProviderService({}, VALID_OPTIONS, client)
    const result = await initiate(provider, { stale_field_from_compensation: "must_be_ignored" })

    expect(client.createPayment).toHaveBeenCalledWith(
      {
        customer: "cus_1",
        billingType: "PIX",
        value: 149.9, // NOT 14990!
        dueDate: "2026-12-15",
        externalReference: "payses_1",
      },
      false,
      expect.anything()
    )
    expect(result).toMatchObject({
      id: "pay_1",
      status: "pending",
      data: {
        id: "pay_1",
        value: 149.9,
        pix: { encoded_image: "BASE64_PNG_DATA", payload: "00020126580014BR.GOV.BCB.PIX..." },
      },
    })
  })

  it("tells the storefront when the QR code stops being payable", async () => {
    const client = createMockClient()
    client.createPayment.mockResolvedValue(charge())
    const provider = new AsaasPixProviderService(
      {},
      { ...VALID_OPTIONS, pixExpirationSeconds: 1800 },
      client
    )

    const { data } = await initiate(provider)
    expect(data).toMatchObject({
      expires_at: "2026-12-16T02:00:00.000Z",
      pix: { expiration_date: "2026-12-16T02:00:00.000Z" },
    })

    // Asaas's own deadline wins when it's earlier (accounts without a PIX key)
    client.getPixQrCode.mockResolvedValue({
      encodedImage: "",
      payload: "",
      expirationDate: "2026-12-15 22:45:00",
    })
    expect((await initiate(provider)).data).toMatchObject({
      pix: { expiration_date: "2026-12-16T01:45:00.000Z" },
    })
  })

  it("doesn't expire anything when expireUnpaidPayments is off", async () => {
    const client = createMockClient()
    client.createPayment.mockResolvedValue(charge())
    const provider = new AsaasPixProviderService(
      {},
      { ...VALID_OPTIONS, expireUnpaidPayments: false },
      client
    )

    expect((await initiate(provider)).data?.expires_at).toBeUndefined()
  })

  it("doesn't let the shopper postpone the due date", async () => {
    const client = createMockClient()
    client.createPayment.mockResolvedValue(charge())
    const provider = new AsaasPixProviderService(
      {},
      { ...VALID_OPTIONS, pixExpirationSeconds: 3 * 86_400 },
      client
    )

    for (const [requested, expected] of [
      ["2099-01-01", "2026-12-18"],
      ["2020-01-01", "2026-12-18"],
      ["tomorrow", "2026-12-18"],
      ["2026-12-16", "2026-12-16"],
    ]) {
      await initiate(provider, { due_date: requested })
      expect(client.createPayment.mock.lastCall![0].dueDate).toBe(expected)
    }
  })

  it("finds the charge by session ID after a timeout, even if it takes a while to show up", async () => {
    const client = createMockClient()
    client.createPayment.mockRejectedValue(timeout("POST /payments"))
    client.listPayments
      .mockResolvedValueOnce(listOf())
      .mockResolvedValueOnce(listOf(charge({ id: "pay_old", deleted: true }), charge()))

    const result = await initiate(new TestPixProvider({}, VALID_OPTIONS, client))

    expect(result.id).toBe("pay_1")
    expect(client.createPayment).toHaveBeenCalledTimes(1)
    expect(client.listPayments).toHaveBeenLastCalledWith(
      { externalReference: "payses_1", limit: 100 },
      expect.anything()
    )
  })

  it("deletes the charge when its QR code can't be fetched", async () => {
    const client = createMockClient()
    client.createPayment.mockResolvedValue(charge())
    client.getPixQrCode.mockRejectedValue(new AsaasApiError(400, []))

    await expect(initiate(new AsaasPixProviderService({}, VALID_OPTIONS, client))).rejects.toThrow()
    expect(client.deletePayment).toHaveBeenCalledWith("pay_1")
  })

  it("rejects other currencies, and raw card data on every provider", async () => {
    const provider = new AsaasHostedProviderService({}, VALID_OPTIONS, createMockClient())

    await expect(
      provider.initiatePayment({ amount: 50, currency_code: "usd", data: {} })
    ).rejects.toThrow("BRL")
    await expect(
      initiate(provider, { credit_card: { number: "4111111111111111" } })
    ).rejects.toThrow("Raw card data is not allowed")
  })

  it("supports asyncOrderPlacement true vs false on authorizePayment", async () => {
    const client = createMockClient()
    client.getPayment.mockResolvedValue(charge())
    const authorize = (asyncOrderPlacement: boolean) =>
      new AsaasPixProviderService(
        {},
        { ...VALID_OPTIONS, asyncOrderPlacement },
        client
      ).authorizePayment({ data: { id: "pay_1" } })

    expect((await authorize(true)).status).toBe("pending_authorization")
    expect((await authorize(false)).status).toBe("pending")

    client.getPayment.mockResolvedValue(charge({ status: "RECEIVED" }))
    expect((await authorize(true)).status).toBe("captured")
  })

  it("omits split/interest/fine on updatePayment", async () => {
    const client = createMockClient()
    client.updatePayment.mockResolvedValue(charge({ value: 120 }))

    await new AsaasPixProviderService({}, VALID_OPTIONS, client).updatePayment({
      amount: 120,
      currency_code: "brl",
      data: { id: "pay_1", status: "PENDING" },
    })

    expect(client.updatePayment).toHaveBeenCalledWith("pay_1", { value: 120 })
  })

  it("decides on the live status when Medusa discards a session", async () => {
    const client = createMockClient()
    const provider = new AsaasPixProviderService({}, VALID_OPTIONS, client)
    const deleteSession = () =>
      provider.deletePayment({ data: { id: "pay_1", status: "PENDING" } })

    client.getPayment.mockResolvedValue(charge({ status: "RECEIVED" }))
    await expect(deleteSession()).rejects.toMatchObject({ code: "payment_session_already_paid" })

    client.getPayment.mockRejectedValue(new AsaasApiError(404, []))
    expect((await deleteSession()).data?.status).toBe("DELETED")
  })

  it("stores the refunds of the payment", async () => {
    const client = createMockClient()
    client.getPayment
      .mockResolvedValueOnce(charge({ status: "RECEIVED" }))
      .mockResolvedValueOnce(charge({ status: "RECEIVED", refunds: [{ value: 40, status: "DONE" }] }))

    const { data } = await new AsaasPixProviderService({}, VALID_OPTIONS, client).refundPayment({
      data: { id: "pay_1" },
      amount: 40,
    })

    expect(data?.refunds).toMatchObject([{ value: 40, status: "DONE" }])
  })
})
