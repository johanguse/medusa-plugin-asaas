import { AsaasClient } from "../core/asaas-client"
import { AsaasListResponse, AsaasPaymentResponse } from "../types/asaas-api"
import { AsaasOptions } from "../types/options"

export const VALID_OPTIONS: AsaasOptions = {
  apiKey: "$aact_hmlg_valid_sandbox_key_1234567890",
  environment: "sandbox",
  webhookToken: "a_very_strong_random_webhook_token_with_32_plus_chars",
}

export function listOf<T>(...data: T[]): AsaasListResponse<T> {
  return { object: "list", hasMore: false, totalCount: data.length, limit: 100, offset: 0, data }
}

export function charge(overrides: Partial<AsaasPaymentResponse> = {}): AsaasPaymentResponse {
  return {
    id: "pay_1",
    customer: "cus_1",
    billingType: "PIX",
    status: "PENDING",
    value: 100,
    dueDate: "2026-12-16",
    externalReference: "payses_1",
    ...overrides,
  }
}

/** A client whose lookups find nothing, so only what matters to each test has to be mocked. */
export function createMockClient(): jest.Mocked<AsaasClient> {
  return {
    listCustomers: jest.fn().mockResolvedValue(listOf()),
    createCustomer: jest.fn().mockResolvedValue({ id: "cus_1", name: "Maria" }),
    updateCustomer: jest.fn((id, payload) => Promise.resolve({ id, name: "Maria", ...payload })),
    deleteCustomer: jest.fn(),
    createPayment: jest.fn(),
    getPayment: jest.fn(),
    getPaymentStatus: jest.fn(),
    listPayments: jest.fn().mockResolvedValue(listOf()),
    updatePayment: jest.fn(),
    deletePayment: jest.fn().mockResolvedValue({ deleted: true, id: "pay_1" }),
    captureAuthorizedPayment: jest.fn(),
    refundPayment: jest.fn(),
    refundBankSlip: jest.fn(),
    getInstallment: jest.fn(),
    listInstallmentPayments: jest.fn(),
    refundInstallment: jest.fn(),
    getPixQrCode: jest.fn().mockResolvedValue({
      encodedImage: "BASE64_PNG_DATA",
      payload: "00020126580014BR.GOV.BCB.PIX...",
      expirationDate: "2099-12-16 12:00:00",
    }),
    getIdentificationField: jest.fn(),
    tokenizeCreditCard: jest.fn(),
  } as unknown as jest.Mocked<AsaasClient>
}
