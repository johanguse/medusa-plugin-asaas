import {
  AsaasApiError,
  AsaasClient,
  AsaasUnknownOutcomeError,
  redactSensitiveData,
} from "../core/asaas-client"

function makeResponse(
  status: number,
  body?: unknown,
  headers: Record<string, string> = {}
): Response {
  const payload = body === undefined ? "" : JSON.stringify(body)
  return new Response(payload, {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  })
}

describe("AsaasClient", () => {
  const baseConfig = {
    apiKey: "$aact_hmlg_test_key_1234567890",
    baseUrl: "https://api-sandbox.asaas.com/v3",
    userAgent: "medusa-plugin-asaas/0.1.0",
    defaultTimeoutMs: 15_000,
    cardTimeoutMs: 60_000,
    maxGetRetries: 2,
  }

  it("sends access_token and User-Agent headers and omits body/Content-Type on GET", async () => {
    const fetchMock = jest.fn(async () =>
      makeResponse(200, { object: "list", hasMore: false, totalCount: 0, limit: 1, offset: 0, data: [] })
    ) as unknown as typeof fetch

    const client = new AsaasClient({ ...baseConfig, fetchImpl: fetchMock })
    await client.listCustomers({ cpfCnpj: "24971563792", limit: 1 })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = (fetchMock as jest.Mock).mock.calls[0]
    expect(url).toBe("https://api-sandbox.asaas.com/v3/customers?cpfCnpj=24971563792&limit=1")
    expect(init.method).toBe("GET")
    expect(init.body).toBeUndefined()
    expect(init.headers["access_token"]).toBe(baseConfig.apiKey)
    expect(init.headers["User-Agent"]).toBe(baseConfig.userAgent)
    expect(init.headers["Content-Type"]).toBeUndefined()
  })

  it("retries GET on 429 honoring RateLimit-Reset and succeeds", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(makeResponse(429, { errors: [] }, { "RateLimit-Reset": "0" }))
      .mockResolvedValueOnce(makeResponse(200, { status: "RECEIVED" })) as unknown as typeof fetch

    const client = new AsaasClient({ ...baseConfig, fetchImpl: fetchMock })
    const result = await client.getPaymentStatus("pay_123")

    expect(result).toEqual({ status: "RECEIVED" })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("fails right away when the rate limit resets too far ahead to keep the shopper waiting", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(makeResponse(429, { errors: [] }, { "RateLimit-Reset": "43200" }))
    const client = new AsaasClient({ ...baseConfig, fetchImpl: fetchMock })

    await expect(client.getPayment("pay_123")).rejects.toMatchObject({
      status: 429,
      rateLimitResetSeconds: 43200,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("treats server errors on writes as inconclusive, but not on reads or deletions", async () => {
    const fetchMock = jest.fn(async () => makeResponse(500)) as unknown as typeof fetch
    const client = new AsaasClient({ ...baseConfig, fetchImpl: fetchMock })

    await expect(client.refundPayment("pay_123", { value: 10 })).rejects.toThrow(
      AsaasUnknownOutcomeError
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await expect(client.getPayment("pay_123")).rejects.toThrow(AsaasApiError)
    await expect(client.deletePayment("pay_123")).rejects.toThrow(AsaasApiError)
  })

  it("NEVER auto-retries POST on timeout and throws AsaasUnknownOutcomeError on network failure", async () => {
    const networkFailMock = jest
      .fn()
      .mockRejectedValue(new Error("The operation was aborted due to timeout")) as unknown as typeof fetch

    const client = new AsaasClient({ ...baseConfig, fetchImpl: networkFailMock })

    await expect(
      client.createPayment(
        {
          customer: "cus_123",
          billingType: "CREDIT_CARD",
          value: 100,
          dueDate: "2026-12-31",
          remoteIp: "200.221.30.15",
        },
        true
      )
    ).rejects.toThrow(AsaasUnknownOutcomeError)

    expect(networkFailMock).toHaveBeenCalledTimes(1)
  })

  it("parses Asaas 400 error envelope into AsaasApiError", async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      makeResponse(400, {
        errors: [
          {
            code: "invalid_creditCard",
            description: "Transação não autorizada.",
          },
        ],
      })
    ) as unknown as typeof fetch

    const client = new AsaasClient({ ...baseConfig, fetchImpl: fetchMock })

    try {
      await client.createPayment(
        {
          customer: "cus_123",
          billingType: "CREDIT_CARD",
          value: 50,
          dueDate: "2026-12-31",
        },
        true
      )
      fail("Expected AsaasApiError")
    } catch (err) {
      expect(err).toBeInstanceOf(AsaasApiError)
      const apiErr = err as AsaasApiError
      expect(apiErr.status).toBe(400)
      expect(apiErr.code).toBe("invalid_creditCard")
      expect(apiErr.message).toBe("Transação não autorizada.")
    }
  })

  it("tolerates empty response bodies on 403/404", async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response("", { status: 404 })) as unknown as typeof fetch
    const client = new AsaasClient({ ...baseConfig, fetchImpl: fetchMock })

    await expect(client.getPayment("pay_missing")).rejects.toMatchObject({
      name: "AsaasApiError",
      status: 404,
      errors: [],
    })
  })

  it("redacts sensitive card data, secrets, and masks CPF/CNPJ", () => {
    const redacted = redactSensitiveData({
      access_token: "$aact_prod_secret",
      cpfCnpj: "24971563792",
      creditCard: {
        number: "4111111111111111",
        ccv: "123",
        holderName: "MARIA SILVA",
      },
      safeField: "keep-me",
    })

    expect(redacted.access_token).toBe("[REDACTED]")
    expect(redacted.cpfCnpj).toBe("***.***.***-92")
    expect(redacted.creditCard).toBe("[REDACTED]")
    expect(redacted.safeField).toBe("keep-me")
  })
})
