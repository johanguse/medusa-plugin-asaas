import { PaymentProviderContext } from "@medusajs/framework/types"
import { AsaasUnknownOutcomeError } from "../core/asaas-client"
import { resolveOrCreateAsaasCustomer } from "../core/customer-resolver"
import { AsaasCustomerResponse } from "../types/asaas-api"
import { createMockClient, listOf } from "./mock-client"

const CPF = "24971563792"
const CNPJ = "11222333000181"
const EMAIL = "maria@example.com"

const customer = (overrides: Partial<AsaasCustomerResponse>): AsaasCustomerResponse => ({
  id: "cus_found",
  name: "Maria",
  cpfCnpj: CPF,
  ...overrides,
})

function resolve(
  client: ReturnType<typeof createMockClient>,
  inputData: object,
  context?: PaymentProviderContext
) {
  return resolveOrCreateAsaasCustomer({ client, context, inputData, notificationDisabled: false })
}

describe("resolveOrCreateAsaasCustomer", () => {
  it("requires a valid CPF or CNPJ", async () => {
    await expect(resolve(createMockClient(), { cpf_cnpj: "11111111111" })).rejects.toThrow("CPF")
  })

  it("reuses a customer with the same CPF only if it also has the shopper's email", async () => {
    const client = createMockClient()
    const guest = (email?: string) => resolve(client, { cpf_cnpj: CPF, customer_email: email })

    client.listCustomers.mockResolvedValue(listOf(customer({ email: "Maria@Example.com " })))
    expect((await guest(EMAIL)).id).toBe("cus_found")
    expect((await guest("someone@else.com")).id).toBe("cus_1")
    expect((await guest(undefined)).id).toBe("cus_1")

    // Belongs to a registered customer of the store
    client.listCustomers.mockResolvedValue(
      listOf(customer({ email: EMAIL, externalReference: "cust_other" }))
    )
    expect((await guest(EMAIL)).id).toBe("cus_1")
  })

  it("links a registered customer to the one they had as a guest", async () => {
    const client = createMockClient()
    client.listCustomers.mockImplementation(async ({ cpfCnpj }) =>
      cpfCnpj ? listOf(customer({ email: EMAIL })) : listOf()
    )

    await resolve(client, { cpf_cnpj: CPF }, { customer: { id: "cust_1", email: EMAIL } })

    expect(client.updateCustomer).toHaveBeenCalledWith("cus_found", { externalReference: "cust_1" })
    expect(client.createCustomer).not.toHaveBeenCalled()
  })

  it("never rewrites the document of an existing customer", async () => {
    const client = createMockClient()
    client.listCustomers.mockImplementation(async ({ externalReference }) =>
      externalReference ? listOf(customer({ externalReference })) : listOf()
    )
    const context = {
      customer: { id: "cust_1", email: EMAIL },
      account_holder: { data: { id: "cus_holder", cpfCnpj: CPF } },
    }

    expect((await resolve(client, { cpf_cnpj: CPF }, context)).id).toBe("cus_holder")
    expect((await resolve(client, { cpf_cnpj: CNPJ }, context)).id).toBe("cus_1")
    expect(client.updateCustomer).not.toHaveBeenCalled()
    expect(client.createCustomer).toHaveBeenCalledWith(
      expect.objectContaining({ cpfCnpj: CNPJ, externalReference: "cust_1" })
    )
  })

  it("adds the document to an account holder created without one", async () => {
    const client = createMockClient()
    await resolve(client, { cpf_cnpj: CPF }, { account_holder: { data: { id: "cus_holder" } } })

    expect(client.updateCustomer).toHaveBeenCalledWith("cus_holder", { cpfCnpj: CPF })
  })

  it("looks for the customer after a timeout instead of duplicating it", async () => {
    const client = createMockClient()
    client.createCustomer.mockRejectedValue(new AsaasUnknownOutcomeError("POST /customers", null))
    client.listCustomers
      .mockResolvedValueOnce(listOf())
      .mockResolvedValueOnce(listOf(customer({ email: EMAIL })))

    expect((await resolve(client, { cpf_cnpj: CPF, customer_email: EMAIL })).id).toBe("cus_found")
  })
})
