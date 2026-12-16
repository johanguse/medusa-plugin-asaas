import { AsaasBoletoProviderService } from "../services/asaas-boleto"
import { charge, createMockClient, VALID_OPTIONS } from "./mock-client"

const boleto = (overrides = {}) =>
  charge({
    billingType: "BOLETO",
    value: 250,
    dueDate: "2026-12-20",
    bankSlipUrl: "https://sandbox.asaas.com/b/pdf/pay_1",
    ...overrides,
  })

describe("AsaasBoletoProviderService", () => {
  it("creates the charge, fetches its digitable line, and expires it after the grace period", async () => {
    const client = createMockClient()
    client.createPayment.mockResolvedValue(boleto())
    client.getIdentificationField.mockResolvedValue({
      identificationField: "23793.38128 60000.000003 00000.000400 1 84340000025000",
      nossoNumero: "00000123",
      barCode: "23791843400000250003381260000000000300000004",
    })

    const provider = new AsaasBoletoProviderService(
      {},
      { ...VALID_OPTIONS, unpaidGraceDays: 4 },
      client
    )
    const res = await provider.initiatePayment({
      amount: 250,
      currency_code: "brl",
      data: { session_id: "payses_1", cpf_cnpj: "529.982.247-25" },
    })

    expect(res.data).toMatchObject({
      billing_type: "BOLETO",
      // The end of December 24 in Brasília
      expires_at: "2026-12-25T02:59:59.000Z",
      boleto: {
        bank_slip_url: "https://sandbox.asaas.com/b/pdf/pay_1",
        identification_field: "23793.38128 60000.000003 00000.000400 1 84340000025000",
        nosso_numero: "00000123",
      },
    })
  })

  it("requests full refunds and returns the page the shopper must fill in", async () => {
    const client = createMockClient()
    client.getPayment.mockResolvedValue(boleto({ status: "RECEIVED" }))
    client.refundBankSlip.mockResolvedValue({ requestUrl: "https://asaas.com/refund/1" })
    const provider = new AsaasBoletoProviderService({}, VALID_OPTIONS, client)

    await expect(
      provider.refundPayment({ data: { id: "pay_1" }, amount: 100 })
    ).rejects.toThrow("full amount")

    const { data } = await provider.refundPayment({ data: { id: "pay_1" }, amount: 250 })
    expect(data?.boleto).toMatchObject({
      bank_slip_url: "https://sandbox.asaas.com/b/pdf/pay_1",
      refund_request_url: "https://asaas.com/refund/1",
    })
    expect(client.refundPayment).not.toHaveBeenCalled()
  })
})
