import { PaymentActions } from "@medusajs/framework/utils"
import { mapAsaasStatusToMedusa, mapAsaasWebhookEventToAction } from "../core/status-mapper"

describe("status-mapper", () => {
  it("maps all known and unknown Asaas statuses safely (open string set)", () => {
    expect(mapAsaasStatusToMedusa("AUTHORIZED")).toBe("authorized")
    expect(mapAsaasStatusToMedusa("CONFIRMED")).toBe("captured")
    expect(mapAsaasStatusToMedusa("RECEIVED")).toBe("captured")
    expect(mapAsaasStatusToMedusa("RECEIVED_IN_CASH")).toBe("captured")
    expect(mapAsaasStatusToMedusa("OVERDUE")).toBe("pending")
    expect(mapAsaasStatusToMedusa("DELETED")).toBe("canceled")
    expect(mapAsaasStatusToMedusa("REFUNDED")).toBe("canceled")
    expect(mapAsaasStatusToMedusa("CHARGEBACK_REQUESTED")).toBe("canceled")
    expect(mapAsaasStatusToMedusa("PENDING")).toBe("pending")
    expect(mapAsaasStatusToMedusa("AWAITING_RISK_ANALYSIS")).toBe("pending")
    expect(mapAsaasStatusToMedusa("SOME_FUTURE_ASAAS_STATUS")).toBe("pending")
  })

  it("maps Asaas webhook events to Medusa PaymentActions", () => {
    expect(mapAsaasWebhookEventToAction("PAYMENT_AUTHORIZED")).toBe(PaymentActions.AUTHORIZED)
    expect(mapAsaasWebhookEventToAction("PAYMENT_CONFIRMED")).toBe(PaymentActions.SUCCESSFUL)
    expect(mapAsaasWebhookEventToAction("PAYMENT_RECEIVED")).toBe(PaymentActions.SUCCESSFUL)
    expect(mapAsaasWebhookEventToAction("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED")).toBe(
      PaymentActions.FAILED
    )
    expect(mapAsaasWebhookEventToAction("PAYMENT_REPROVED_BY_RISK_ANALYSIS")).toBe(
      PaymentActions.FAILED
    )
    expect(mapAsaasWebhookEventToAction("PAYMENT_OVERDUE")).toBe(PaymentActions.NOT_SUPPORTED)
    expect(mapAsaasWebhookEventToAction("PAYMENT_DELETED")).toBe(PaymentActions.CANCELED)
    expect(mapAsaasWebhookEventToAction("PAYMENT_CREATED")).toBe(PaymentActions.NOT_SUPPORTED)
    expect(mapAsaasWebhookEventToAction("UNKNOWN_FUTURE_EVENT")).toBe(
      PaymentActions.NOT_SUPPORTED
    )
  })
})
