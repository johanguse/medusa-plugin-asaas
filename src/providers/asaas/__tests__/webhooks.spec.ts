import { BigNumber, MedusaError, PaymentActions } from "@medusajs/framework/utils"
import { AsaasHostedProviderService } from "../services/asaas-hosted"
import { createMockClient } from "./mock-client"
import { AsaasOptions } from "../types/options"

const WEBHOOK_TOKEN = "a_very_strong_random_webhook_token_with_32_plus_chars"
const VALID_OPTIONS: AsaasOptions = {
  apiKey: "$aact_hmlg_valid_sandbox_key_1234567890",
  environment: "sandbox",
  webhookToken: WEBHOOK_TOKEN,
}

describe("Asaas webhook handling (getWebhookActionAndData)", () => {
  const provider = new AsaasHostedProviderService({}, VALID_OPTIONS)

  it("rejects missing, tampered, or mismatched-length asaas-access-token", async () => {
    const basePayload = {
      data: {
        id: "evt_001",
        event: "PAYMENT_RECEIVED",
        payment: { id: "pay_1", externalReference: "payses_1", value: 100 },
      },
      rawData: "",
      headers: {},
    }

    await expect(provider.getWebhookActionAndData(basePayload)).rejects.toMatchObject({
      type: MedusaError.Types.UNAUTHORIZED,
    })

    await expect(
      provider.getWebhookActionAndData({
        ...basePayload,
        headers: { "asaas-access-token": "wrong" },
      })
    ).rejects.toMatchObject({
      type: MedusaError.Types.UNAUTHORIZED,
    })

    await expect(
      provider.getWebhookActionAndData({
        ...basePayload,
        headers: {
          "asaas-access-token": "x" + WEBHOOK_TOKEN.slice(1),
        },
      })
    ).rejects.toMatchObject({
      type: MedusaError.Types.UNAUTHORIZED,
    })
  })

  it("maps PAYMENT_CONFIRMED (CC D+0) and PAYMENT_RECEIVED (PIX / CC D+32) idempotently to captured", async () => {
    for (const eventName of ["PAYMENT_CONFIRMED", "PAYMENT_RECEIVED"]) {
      const result = await provider.getWebhookActionAndData({
        data: {
          id: `evt_05b708f961d739ea7eba7e4db318f621&368604920`,
          event: eventName,
          payment: {
            id: "pay_123",
            externalReference: "payses_abc123",
            value: 199.9,
            subscription: null, // Asaas explicitly sends null here; tolerant parser must accept
            unknownFutureField: { nested: true },
          },
        },
        rawData: "",
        headers: { "Asaas-Access-Token": WEBHOOK_TOKEN },
      })

      expect(result.action).toBe(PaymentActions.SUCCESSFUL)
      expect(result.data?.session_id).toBe("payses_abc123")
      expect(new BigNumber(result.data!.amount).numeric).toBe(199.9)
    }
  })

  it("reports the total of the order, not the installment or the late interest", async () => {
    const client = createMockClient()
    client.getInstallment.mockResolvedValue({ id: "plan_1", value: 300 })
    const amountOf = async (payment: object) => {
      const { data } = await new AsaasHostedProviderService(
        {},
        VALID_OPTIONS,
        client
      ).getWebhookActionAndData({
        data: {
          id: "evt_1",
          event: "PAYMENT_RECEIVED",
          payment: { id: "pay_1", externalReference: "payses_1", ...payment },
        },
        rawData: "",
        headers: { "asaas-access-token": WEBHOOK_TOKEN },
      })
      return new BigNumber(data!.amount).numeric
    }

    expect(await amountOf({ value: 100, installment: "plan_1" })).toBe(300)
    expect(await amountOf({ value: 102.5, originalValue: 100 })).toBe(100)
    expect(await amountOf({ value: 100, originalValue: null })).toBe(100)
  })

  it("maps PAYMENT_AUTHORIZED, PAYMENT_OVERDUE, PAYMENT_DELETED, and refusal events accurately", async () => {
    const cases: Array<[string, PaymentActions]> = [
      ["PAYMENT_AUTHORIZED", PaymentActions.AUTHORIZED],
      ["PAYMENT_OVERDUE", PaymentActions.CANCELED],
      ["PAYMENT_DELETED", PaymentActions.CANCELED],
      ["PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", PaymentActions.FAILED],
      ["PAYMENT_REPROVED_BY_RISK_ANALYSIS", PaymentActions.FAILED],
    ]

    for (const [event, expectedAction] of cases) {
      const res = await provider.getWebhookActionAndData({
        data: {
          id: `evt_${event}`,
          event,
          payment: { id: "pay_x", externalReference: "payses_xyz", value: 75.5 },
        },
        rawData: "",
        headers: { "asaas-access-token": WEBHOOK_TOKEN },
      })
      expect(res.action).toBe(expectedAction)
      expect(res.data?.session_id).toBe("payses_xyz")
    }
  })

  it("tolerantly returns NOT_SUPPORTED (HTTP 200) for non-Medusa externalReferences, chargebacks, and unknown events", async () => {
    // Non-Medusa charge on same Asaas account
    const nonMedusa = await provider.getWebhookActionAndData({
      data: {
        id: "evt_non_medusa",
        event: "PAYMENT_RECEIVED",
        payment: { id: "pay_other", externalReference: "ERP-999", value: 50 },
      },
      rawData: "",
      headers: { "asaas-access-token": WEBHOOK_TOKEN },
    })
    expect(nonMedusa.action).toBe(PaymentActions.NOT_SUPPORTED)

    // Unknown future event with unmapped billingType (e.g. MUNDIPAGG_CIELO)
    const futureEvent = await provider.getWebhookActionAndData({
      data: {
        id: "evt_future",
        event: "SOME_NEW_ASAAS_EVENT",
        payment: {
          id: "pay_future",
          externalReference: "payses_future",
          billingType: "MUNDIPAGG_CIELO",
          value: 50,
        },
      },
      rawData: "",
      headers: { "asaas-access-token": WEBHOOK_TOKEN },
    })
    expect(futureEvent.action).toBe(PaymentActions.NOT_SUPPORTED)

    // Chargeback event logs warning and returns NOT_SUPPORTED (HTTP 200)
    const warnMock = jest.fn()
    const loggedProvider = new AsaasHostedProviderService(
      { logger: { warn: warnMock, info: jest.fn() } as never },
      VALID_OPTIONS
    )
    const cb = await loggedProvider.getWebhookActionAndData({
      data: {
        id: "evt_cb",
        event: "PAYMENT_CHARGEBACK_REQUESTED",
        payment: {
          id: "pay_cb",
          externalReference: "payses_cb",
          value: 120,
          chargeback: { status: "REQUESTED", reason: "FRAUD" },
        },
      },
      rawData: "",
      headers: { "asaas-access-token": WEBHOOK_TOKEN },
    })
    expect(cb.action).toBe(PaymentActions.NOT_SUPPORTED)
    expect(warnMock).toHaveBeenCalledTimes(1)
  })
})
