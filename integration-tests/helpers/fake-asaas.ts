type Refund = { value: number; status: string; description?: string; paymentId?: string }
export type Charge = {
  id: string
  customer: string
  billingType: string
  status: string
  value: number
  dueDate: string
  externalReference: string
  installment: string | null
  installmentNumber: number | null
  deleted: boolean
  refunds: Refund[]
  [key: string]: unknown
}

/**
 * In-memory Asaas API v3 that behaves as docs.asaas.com describes. In particular:
 * - an installment plan has one charge per installment, and creating it returns only the first
 * - installment plans are refunded at `/installments/{id}/refund`
 * - a declined card replies `400` and creates nothing
 * - a paid charge can't be deleted
 * - a card token only works with the customer it was created for
 */
export class FakeAsaas {
  charges = new Map<string, Charge>()
  customers = new Map<string, Record<string, unknown>>()
  tokens = new Map<string, { customer: string; last4: string }>()
  requests: string[] = []
  /** Operations that are applied but whose response never arrives, e.g. "POST /payments". */
  timeouts: RegExp[] = []
  failures: RegExp[] = []
  /** Operations that time out and that Asaas only applies on `applyLate()`, after any check. */
  late: RegExp[] = []
  private lateOperations: Array<() => void> = []
  private sequence = 0

  reset() {
    this.charges.clear()
    this.customers.clear()
    this.tokens.clear()
    this.requests = []
    this.timeouts = []
    this.failures = []
    this.late = []
    this.lateOperations = []
  }

  applyLate() {
    this.lateOperations.splice(0).forEach((apply) => apply())
  }

  get open(): Charge[] {
    return [...this.charges.values()].filter((c) => !c.deleted)
  }

  fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input))
    if (!url.hostname.endsWith("asaas.com")) {
      throw new Error(`Unexpected request to ${url}`)
    }
    const method = init.method ?? "GET"
    const path = url.pathname.replace(/^\/v3/, "")
    const operation = `${method} ${path}`
    this.requests.push(operation)

    const failure = this.failures.findIndex((f) => f.test(operation))
    if (failure >= 0) {
      this.failures.splice(failure, 1)
      return this.error("invalid_action", "Não foi possível completar a operação.")
    }

    const body = init.body && JSON.parse(String(init.body))
    const late = this.late.findIndex((l) => l.test(operation))
    if (late >= 0) {
      this.late.splice(late, 1)
      this.lateOperations.push(() => this.handle(method, path, url.searchParams, body))
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError")
    }

    const response = this.handle(method, path, url.searchParams, body)

    const timeout = this.timeouts.findIndex((t) => t.test(operation))
    if (timeout >= 0) {
      this.timeouts.splice(timeout, 1)
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError")
    }
    return response
  }

  private json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), { status })
  }

  private error(code: string, description: string, status = 400) {
    return this.json({ errors: [{ code, description }] }, status)
  }

  private list(data: unknown[]) {
    return this.json({ object: "list", hasMore: false, totalCount: data.length, data })
  }

  private plan(id: string) {
    const charges = [...this.charges.values()].filter((c) => c.installment === id)
    return {
      id,
      value: Math.round(charges.reduce((sum, c) => sum + c.value, 0) * 100) / 100,
      installmentCount: charges.length,
      refunds: charges.flatMap((c) => c.refunds),
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handle(method: string, path: string, query: URLSearchParams, body: any): Response {
    const [, resource, id, action, subaction] = path.split("/")
    const operation = [method, resource, id && ":id", action, subaction].filter(Boolean).join(" ")

    switch (operation) {
      case "GET customers":
        return this.list(
          [...this.customers.values()].filter(
            (c) =>
              (!query.get("cpfCnpj") || c.cpfCnpj === query.get("cpfCnpj")) &&
              (!query.get("externalReference") ||
                c.externalReference === query.get("externalReference"))
          )
        )
      case "POST customers": {
        const customer = { id: `cus_${++this.sequence}`, ...body }
        this.customers.set(customer.id, customer)
        return this.json(customer)
      }
      case "PUT customers :id": {
        const customer = { ...this.customers.get(id), ...body }
        this.customers.set(id, customer)
        return this.json(customer)
      }
      case "POST creditCard :id": {
        // The test cards that Asaas always declines
        if (body.creditCard.number === "5184019740373151") {
          return this.error("invalid_creditCard", "Transação não autorizada.")
        }
        const token = `token_${++this.sequence}`
        const last4 = body.creditCard.number.slice(-4)
        this.tokens.set(token, { customer: body.customer, last4 })
        return this.json({
          creditCardToken: token,
          creditCardNumber: last4,
          creditCardBrand: "VISA",
        })
      }
      case "GET payments":
        return this.list(
          this.open.filter((c) => c.externalReference === query.get("externalReference"))
        )
      case "POST payments":
        return this.createCharge(body)
      case "GET installments :id":
        return this.json(this.plan(id))
      case "GET installments :id payments":
        return this.list([...this.charges.values()].filter((c) => c.installment === id))
      case "POST installments :id refund": {
        let left = body?.value ?? this.plan(id).value
        for (const charge of this.charges.values()) {
          if (charge.installment === id && left > 0) {
            const value = Math.min(left, charge.value)
            charge.refunds.push({ value, status: "DONE", paymentId: charge.id })
            left -= value
          }
        }
        return this.json(this.plan(id))
      }
    }

    const charge = this.charges.get(id)
    if (resource !== "payments" || !charge) {
      return this.json({}, 404)
    }

    switch (operation) {
      case "GET payments :id":
        return this.json(charge)
      case "DELETE payments :id":
        if (!["PENDING", "OVERDUE"].includes(charge.status)) {
          return this.error("invalid_action", "Cobrança recebida não pode ser removida.")
        }
        charge.deleted = true
        return this.json({ deleted: true, id })
      case "GET payments :id pixQrCode":
        return this.json({
          encodedImage: "aW1hZ2U=",
          payload: `pix-${id}`,
          expirationDate: "2099-12-31 23:59:59",
        })
      case "GET payments :id identificationField":
        return this.json({ identificationField: "23793.38128", nossoNumero: "1", barCode: "2379" })
      case "POST payments :id captureAuthorizedPayment":
        charge.status = "CONFIRMED"
        return this.json(charge)
      case "POST payments :id refund": {
        const value = body?.value ?? charge.value
        charge.refunds.push({ value, status: "DONE", description: body?.description })
        if (charge.refunds.reduce((sum, r) => sum + r.value, 0) >= charge.value) {
          charge.status = "REFUNDED"
        }
        return this.json(charge)
      }
      case "POST payments :id bankSlip refund":
        return this.json({ requestUrl: `https://sandbox.asaas.com/refund/${id}` })
    }
    return this.json({}, 404)
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private createCharge(body: any): Response {
    const card = this.tokens.get(body.creditCardToken)
    if (body.creditCardToken && card?.customer !== body.customer) {
      return this.error("invalid_creditCardToken", "Token inválido para o cliente.")
    }

    const count = body.installmentCount ?? 1
    const plan = count > 1 ? `plan_${++this.sequence}` : null
    const value = plan ? Math.floor((body.totalValue / count) * 100) / 100 : body.value

    const created = Array.from({ length: count }, (_, i): Charge => {
      const id = `pay_${++this.sequence}`
      return {
        id,
        customer: body.customer,
        billingType: body.billingType,
        status: body.creditCardToken ? (body.authorizeOnly ? "AUTHORIZED" : "CONFIRMED") : "PENDING",
        // The last installment takes the rounding difference
        value:
          plan && i === count - 1
            ? Math.round((body.totalValue - value * (count - 1)) * 100) / 100
            : value,
        dueDate: body.dueDate,
        externalReference: body.externalReference,
        installment: plan,
        installmentNumber: plan ? i + 1 : null,
        deleted: false,
        refunds: [],
        invoiceUrl: `https://sandbox.asaas.com/i/${id}`,
        bankSlipUrl: body.billingType === "BOLETO" ? `https://sandbox.asaas.com/b/${id}` : null,
        creditCard: card ? { creditCardNumber: card.last4, creditCardBrand: "VISA" } : null,
      }
    })
    created.forEach((c) => this.charges.set(c.id, c))
    return this.json(created[0])
  }
}
