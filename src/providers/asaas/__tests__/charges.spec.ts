import { AsaasApiError, AsaasUnknownOutcomeError } from "../core/asaas-client"
import { AsaasCharges } from "../core/charges"
import { charge, createMockClient } from "./mock-client"

type MockClient = ReturnType<typeof createMockClient>

describe("AsaasCharges", () => {
  describe("release", () => {
    const release = (client: MockClient, status: string, overrides: object = {}) =>
      new AsaasCharges(client).release(charge({ status, ...overrides }))
    const alreadyPaid = { code: "payment_session_already_paid" }

    it.each(["PENDING", "OVERDUE"])("deletes a charge that is %s", async (status) => {
      const client = createMockClient()

      expect(await release(client, status)).toBe("DELETED")
      expect(client.deletePayment).toHaveBeenCalledWith("pay_1")
    })

    it("succeeds if the charge no longer exists", async () => {
      const client = createMockClient()
      expect(await release(client, "PENDING", { deleted: true })).toBe("DELETED")
      expect(client.deletePayment).not.toHaveBeenCalled()

      client.deletePayment.mockRejectedValue(new AsaasApiError(404, []))
      expect(await release(client, "PENDING")).toBe("DELETED")
    })

    it.each(["RECEIVED", "CONFIRMED", "AWAITING_RISK_ANALYSIS"])(
      "refuses when the charge is %s",
      async (status) => {
        const client = createMockClient()

        await expect(release(client, status)).rejects.toMatchObject(alreadyPaid)
        expect(client.deletePayment).not.toHaveBeenCalled()
      }
    )

    it("refuses when the shopper pays right before the deletion", async () => {
      const client = createMockClient()
      client.deletePayment.mockRejectedValue(new AsaasApiError(400, []))
      client.getPayment.mockResolvedValue(charge({ status: "RECEIVED" }))

      await expect(release(client, "PENDING")).rejects.toMatchObject(alreadyPaid)
    })

    it("succeeds once the money was returned", async () => {
      const refunds = [{ value: 100, status: "PENDING" }]

      expect(await release(createMockClient(), "RECEIVED", { refunds })).toBe("REFUNDED")
    })
  })

  describe("refund", () => {
    const refund = (client: MockClient, amount: number) =>
      new AsaasCharges(client, 0).refund("pay_1", amount, "ref_1")
    const paid = (...refunds: { value: number; status: string; description?: string }[]) =>
      charge({ status: "RECEIVED", refunds })

    it("checks the remaining balance, ignoring CANCELLED refunds", async () => {
      const client = createMockClient()
      client.getPayment.mockResolvedValue(
        paid({ value: 30, status: "DONE" }, { value: 20, status: "CANCELLED" })
      )
      client.refundPayment.mockResolvedValue(
        paid({ value: 30, status: "DONE" }, { value: 70, status: "DONE" })
      )

      await expect(refund(client, 80)).rejects.toThrow("exceeds remaining refundable balance (70)")

      const result = await refund(client, 70)
      expect(client.refundPayment).toHaveBeenCalledWith("pay_1", {
        value: 70,
        description: "Medusa refund ref_1",
      })
      expect(result.refunds).toHaveLength(2)
    })

    it("doesn't repeat a refund Medusa already sent", async () => {
      const client = createMockClient()
      client.getPayment.mockResolvedValue(
        paid({ value: 30, status: "DONE", description: "Medusa refund ref_1" })
      )

      await refund(client, 30)
      expect(client.refundPayment).not.toHaveBeenCalled()
    })

    it("tells a refund that went through from one that didn't after a timeout", async () => {
      const client = createMockClient()
      client.refundPayment.mockRejectedValue(new AsaasUnknownOutcomeError("POST /refund", null))
      client.getPayment
        .mockResolvedValueOnce(paid({ value: 30, status: "DONE" }))
        .mockResolvedValueOnce(paid({ value: 30, status: "DONE" }, { value: 30, status: "PENDING" }))
      await expect(refund(client, 30)).resolves.toBeDefined()

      client.getPayment.mockResolvedValue(paid({ value: 30, status: "DONE" }))
      await expect(refund(client, 30)).rejects.toThrow("Check its refunds in the Asaas dashboard")
    })
  })
})
