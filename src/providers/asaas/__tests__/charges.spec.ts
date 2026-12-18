import { AsaasApiError, AsaasUnknownOutcomeError } from "../core/asaas-client"
import { AsaasCharges, RefundOptions } from "../core/charges"
import { MedusaRefunds } from "../core/medusa-refunds"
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
    type Refund = { value: number; status: string; description?: string; dateCreated?: string }
    type Recorded = RefundOptions["recorded"]
    const refund = (
      client: MockClient,
      amount: number,
      key = "ref_1",
      recorded?: Recorded,
      medusaRefunds?: MedusaRefunds
    ) => new AsaasCharges(client, 0).refund("pay_1", amount, { key, recorded, medusaRefunds })

    /** Medusa's refunds of the payment. Failed ones are soft-deleted, so they aren't listed. */
    const medusaRefunds = (...rows: { id: string; amount: number; status?: string }[]) =>
      new MedusaRefunds(() => ({
        list: async (filters: Record<string, unknown>) =>
          rows
            .map((row) => ({ ...row, payment_id: "payment_1" }))
            .filter(
              (row) =>
                (filters.id === undefined || filters.id === row.id) &&
                (filters.payment_id === undefined || filters.payment_id === row.payment_id) &&
                filters.idempotency_key === undefined
            ),
      }))
    const paid = (...refunds: Refund[]) => charge({ status: "RECEIVED", refunds })
    const plan = (...refunds: Refund[]) => {
      const client = createMockClient()
      client.getPayment.mockResolvedValue(
        charge({ billingType: "CREDIT_CARD", status: "CONFIRMED", installment: "plan_1" })
      )
      client.getInstallment.mockResolvedValue({ id: "plan_1", value: 300, refunds } as never)
      return client
    }

    it("checks the remaining balance, ignoring CANCELLED refunds", async () => {
      const client = createMockClient()
      const before = paid({ value: 30, status: "DONE" }, { value: 20, status: "CANCELLED" })
      const after = paid(
        { value: 30, status: "DONE" },
        { value: 20, status: "CANCELLED" },
        { value: 70, status: "PENDING", description: "Medusa refund ref_1" }
      )
      client.getPayment.mockResolvedValue(before)

      await expect(refund(client, 80)).rejects.toThrow("exceeds remaining refundable balance (70)")

      client.getPayment.mockResolvedValueOnce(before).mockResolvedValueOnce(after)
      const result = await refund(client, 70)
      expect(client.refundPayment).toHaveBeenCalledWith("pay_1", {
        value: 70,
        description: "Medusa refund ref_1",
      })
      // Read back, so the payment's data records the refund just sent
      expect(result.refunds).toEqual(after.refunds)
    })

    it("recognizes a refund that went through after Medusa gave up on it", async () => {
      const client = createMockClient()
      const earlier = { value: 30, status: "DONE", description: "Medusa refund ref_0" }
      const timedOut = { value: 30, status: "DONE", description: "Medusa refund ref_1" }
      const recorded = [{ value: 30, status: "DONE", description: "Medusa refund ref_0" }]
      client.getPayment.mockResolvedValue(paid(earlier, timedOut))

      // Retried with a new idempotency key, for the same amount
      const result = await refund(client, 30, "ref_2", recorded)

      expect(client.refundPayment).not.toHaveBeenCalled()
      expect(result.recognizedExisting).toBe(timedOut)
    })

    it("refunds again when every refund is recorded or not sent by Medusa", async () => {
      const client = createMockClient()
      client.getPayment.mockResolvedValue(
        paid(
          { value: 30, status: "DONE", description: "Medusa refund ref_0" },
          { value: 30, status: "DONE", description: "Refunded in the dashboard" },
          { value: 30, status: "DONE", dateCreated: "2026-12-01" }
        )
      )
      const recorded = [
        { value: 30, status: "DONE", description: "Medusa refund ref_0" },
        // Recorded before descriptions were stored
        { value: 30, status: "DONE", date_created: "2026-12-01" },
      ]

      await refund(client, 10, "ref_2", recorded)

      expect(client.refundPayment).toHaveBeenCalledTimes(1)
    })

    describe("with Medusa's refund records", () => {
      const earlier = { value: 30, status: "DONE", description: "Medusa refund ref_1" }

      it("recognizes a refund Medusa gave up on", async () => {
        const client = createMockClient()
        client.getPayment.mockResolvedValue(paid(earlier))

        // ref_1 timed out and was soft-deleted; ref_2 is its retry
        const result = await refund(client, 30, "ref_2", [], medusaRefunds({ id: "ref_2", amount: 30 }))

        expect(client.refundPayment).not.toHaveBeenCalled()
        expect(result.recognizedExisting).toBe(earlier)
      })

      it("sends a refund of the same amount as one still pending in Medusa", async () => {
        const client = createMockClient()
        client.getPayment.mockResolvedValue(paid(earlier))

        // ref_1 went through in Asaas, but Medusa hasn't recorded it in the payment's data yet
        await refund(
          client,
          30,
          "ref_2",
          [],
          medusaRefunds({ id: "ref_1", amount: 30, status: "pending" }, { id: "ref_2", amount: 30 })
        )

        expect(client.refundPayment).toHaveBeenCalledTimes(1)
      })

      it("compares the totals of installment plans, which Asaas splits across installments", async () => {
        // A 150 refund Medusa gave up on, split across two installments
        const split = [
          { value: 100, status: "DONE" },
          { value: 50, status: "DONE" },
        ]
        const lost = plan(...split)
        expect(
          (await refund(lost, 150, "ref_2", [], medusaRefunds({ id: "ref_2", amount: 150 })))
            .recognizedExisting
        ).toEqual({ value: 150 })
        expect(lost.refundInstallment).not.toHaveBeenCalled()

        const concurrent = plan(...split)
        concurrent.refundInstallment.mockResolvedValue({ id: "plan_1", value: 300 } as never)
        await refund(
          concurrent,
          150,
          "ref_2",
          [],
          medusaRefunds({ id: "ref_1", amount: 150, status: "pending" }, { id: "ref_2", amount: 150 })
        )
        expect(concurrent.refundInstallment).toHaveBeenCalledWith("plan_1", { value: 150 })
      })
    })

    it("recognizes unrecorded installment plan refunds by value and date", async () => {
      const recorded = [{ value: 50, status: "DONE", date_created: "2026-12-01" }]

      const timedOut = plan(
        { value: 50, status: "DONE", dateCreated: "2026-12-01" },
        { value: 50, status: "DONE", dateCreated: "2026-12-02" }
      )
      await refund(timedOut, 50, "ref_2", recorded)
      expect(timedOut.refundInstallment).not.toHaveBeenCalled()

      const allRecorded = plan({ value: 50, status: "DONE", dateCreated: "2026-12-01" })
      allRecorded.refundInstallment.mockResolvedValue({ id: "plan_1", value: 300 } as never)
      await refund(allRecorded, 50, "ref_2", recorded)
      expect(allRecorded.refundInstallment).toHaveBeenCalledWith("plan_1", { value: 50 })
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
      await expect(refund(client, 30)).rejects.toThrow("did not confirm the refund")
    })
  })
})
