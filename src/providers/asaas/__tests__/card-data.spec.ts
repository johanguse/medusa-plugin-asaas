import { containsRawCardData } from "../utils/card-data"

describe("containsRawCardData", () => {
  it.each([
    [{ credit_card: { number: "4111111111111111" } }],
    [{ creditCard: { number: "4111 1111 1111 1111" } }],
    [{ number: 4111111111111111 }],
    [{ card_number: "5111-1111-1111-8829" }],
    [{ credit_card: { ccv: "123" } }],
    [{ client: { nested: [{ cvv: 737 }] } }],
    [{ credit_card_holder_info: { name: "Maria" } }],
  ])("detects %j", (data) => {
    expect(containsRawCardData(data)).toBe(true)
  })

  it.each([
    [undefined],
    [{}],
    [{ credit_card_token: "token_1", asaas_customer_id: "cus_1", installment_count: 3 }],
    // The summary stored in the session, which Medusa passes back when it recreates a session
    [{ credit_card: { brand: "VISA", last4: "1111", installment_count: 3 } }],
    [{ creditCardNumber: "1111" }],
    [{ address: { number: "1000" } }],
    [{ cpf_cnpj: "11222333000181", boleto: { bar_code: "23791843400000250003381260000000" } }],
  ])("allows %j", (data) => {
    expect(containsRawCardData(data)).toBe(false)
  })
})
