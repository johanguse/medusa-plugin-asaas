import { PaymentProviderContext } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { AsaasCustomerRequest, AsaasCustomerResponse } from "../types/asaas-api"
import { AsaasCardTokenizationInput, AsaasCheckoutInputData } from "../types/session-data"
import { normalizeCpfCnpj } from "../utils/cpf-cnpj"
import { AsaasClient, AsaasUnknownOutcomeError } from "./asaas-client"

/** Checkout data, optionally with the card holder data available while tokenizing a card. */
export type CustomerInputData = AsaasCheckoutInputData &
  Pick<Partial<AsaasCardTokenizationInput>, "credit_card_holder_info">

export interface ResolveCustomerParams {
  client: AsaasClient
  context?: PaymentProviderContext
  inputData: CustomerInputData
  notificationDisabled: boolean
}

function readCustomerMetadata(
  context?: PaymentProviderContext
): Record<string, unknown> | undefined {
  const customer = context?.customer as
    | (NonNullable<PaymentProviderContext["customer"]> & {
        metadata?: Record<string, unknown>
      })
    | undefined
  return customer?.metadata
}

export function extractCpfCnpj(
  inputData: CustomerInputData,
  context?: PaymentProviderContext
): string | null {
  const metadata = readCustomerMetadata(context)
  const candidates = [
    inputData.cpf_cnpj,
    inputData.credit_card_holder_info?.cpfCnpj,
    typeof metadata?.cpf_cnpj === "string" ? metadata.cpf_cnpj : undefined,
    typeof metadata?.cpfCnpj === "string" ? metadata.cpfCnpj : undefined,
    typeof metadata?.tax_id === "string" ? metadata.tax_id : undefined,
  ]

  for (const candidate of candidates) {
    const normalized = normalizeCpfCnpj(candidate)
    if (normalized) {
      return normalized
    }
  }
  return null
}

function buildCustomerName(
  inputData: CustomerInputData,
  context?: PaymentProviderContext
): string {
  const fromInput = inputData.customer_name?.trim()
  if (fromInput) return fromInput

  const fromCardHolder = inputData.credit_card_holder_info?.name?.trim()
  if (fromCardHolder) return fromCardHolder

  const customer = context?.customer
  const fullName = [customer?.first_name, customer?.last_name]
    .filter((p): p is string => Boolean(p && p.trim()))
    .join(" ")
    .trim()
  if (fullName) return fullName

  if (customer?.company_name?.trim()) return customer.company_name.trim()
  if (customer?.email?.trim()) return customer.email.trim()
  if (inputData.customer_email?.trim()) return inputData.customer_email.trim()

  return "Medusa Customer"
}

function resolveEmail(
  inputData: CustomerInputData,
  context?: PaymentProviderContext
): string | undefined {
  return (
    inputData.customer_email ??
    inputData.credit_card_holder_info?.email ??
    context?.customer?.email ??
    undefined
  )
}

export function buildAsaasCustomerPayload(
  cpfCnpj: string,
  inputData: CustomerInputData,
  context?: PaymentProviderContext,
  notificationDisabled = false
): AsaasCustomerRequest {
  const customer = context?.customer
  const billing = customer?.billing_address
  const holder = inputData.credit_card_holder_info

  const payload: AsaasCustomerRequest = {
    name: buildCustomerName(inputData, context),
    cpfCnpj,
    notificationDisabled,
  }

  const email = resolveEmail(inputData, context)
  if (email) payload.email = email

  const phone = inputData.customer_phone ?? holder?.mobilePhone ?? holder?.phone ?? customer?.phone
  if (phone) {
    const cleanPhone = phone.replace(/\D/g, "")
    if (cleanPhone) {
      payload.mobilePhone = cleanPhone
    }
  }

  if (billing?.address_1) payload.address = billing.address_1
  if (billing?.address_2) payload.complement = billing.address_2.slice(0, 255)
  if (billing?.postal_code) payload.postalCode = billing.postal_code.replace(/\D/g, "")
  if (holder?.postalCode && !payload.postalCode) {
    payload.postalCode = holder.postalCode.replace(/\D/g, "")
  }
  if (holder?.addressNumber) payload.addressNumber = holder.addressNumber
  if (billing?.province) payload.province = billing.province
  if (customer?.company_name) payload.company = customer.company_name
  if (customer?.id) payload.externalReference = customer.id

  return payload
}

/** Finds the Asaas customer already linked to a registered Medusa customer for this CPF/CNPJ. */
async function findRegisteredCustomer(
  client: AsaasClient,
  medusaCustomerId: string,
  cpfCnpj: string
): Promise<AsaasCustomerResponse | undefined> {
  const { data = [] } = await client.listCustomers({
    externalReference: medusaCustomerId,
    limit: 100,
  })
  const active = data.filter((c) => !c.deleted)

  const sameDocument = active.find((c) => normalizeCpfCnpj(c.cpfCnpj) === cpfCnpj)
  if (sameDocument) {
    return sameDocument
  }

  const withoutDocument = active.find((c) => !c.cpfCnpj)
  return withoutDocument && client.updateCustomer(withoutDocument.id, { cpfCnpj })
}

/**
 * Finds a reusable Asaas customer by CPF/CNPJ.
 *
 * A CPF is not proof of identity: anyone can type someone else's. Only a customer that also has
 * the shopper's email, and isn't linked to another record in the store, is reused.
 */
async function findCustomerByDocument(
  client: AsaasClient,
  cpfCnpj: string,
  email: string | undefined
): Promise<AsaasCustomerResponse | undefined> {
  if (!email) {
    return undefined
  }
  const { data = [] } = await client.listCustomers({ cpfCnpj, limit: 100 })
  return data.find(
    (c) =>
      !c.deleted &&
      !c.externalReference &&
      c.email?.trim().toLowerCase() === email.trim().toLowerCase()
  )
}

/**
 * Resolves an existing Asaas customer or creates one.
 *
 * Asaas allows several customers with the same CPF/CNPJ, so they are resolved in order:
 * 1. The Medusa account holder, when it has the same CPF/CNPJ (or none yet)
 * 2. `externalReference={customer.id}` with the same CPF/CNPJ, for registered customers
 * 3. Same CPF/CNPJ **and** same email
 * 4. `POST /v3/customers` (reconciled after a timeout before surfacing the error)
 *
 * A registered customer paying with a different document (e.g. their company's CNPJ) gets a
 * separate Asaas customer, so the document of past charges is never rewritten.
 */
export async function resolveOrCreateAsaasCustomer({
  client,
  context,
  inputData,
  notificationDisabled,
}: ResolveCustomerParams): Promise<AsaasCustomerResponse> {
  const cpfCnpj = extractCpfCnpj(inputData, context)
  if (!cpfCnpj) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "A valid Brazilian CPF or CNPJ is required for Asaas payments."
    )
  }

  const holder = context?.account_holder?.data
  if (typeof holder?.id === "string" && holder.id.startsWith("cus_")) {
    const holderDocument = typeof holder.cpfCnpj === "string" ? holder.cpfCnpj : undefined

    if (!holderDocument) {
      return client.updateCustomer(holder.id, { cpfCnpj })
    }
    if (normalizeCpfCnpj(holderDocument) === cpfCnpj) {
      return {
        id: holder.id,
        name: buildCustomerName(inputData, context),
        cpfCnpj,
        email: resolveEmail(inputData, context),
      }
    }
  }

  const medusaCustomerId = context?.customer?.id
  const email = resolveEmail(inputData, context)

  const registered =
    medusaCustomerId && (await findRegisteredCustomer(client, medusaCustomerId, cpfCnpj))
  if (registered) {
    return registered
  }

  const byDocument = await findCustomerByDocument(client, cpfCnpj, email)
  if (byDocument) {
    return medusaCustomerId
      ? client.updateCustomer(byDocument.id, { externalReference: medusaCustomerId })
      : byDocument
  }

  const payload = buildAsaasCustomerPayload(cpfCnpj, inputData, context, notificationDisabled)
  try {
    return await client.createCustomer(payload)
  } catch (err) {
    if (err instanceof AsaasUnknownOutcomeError) {
      // Timeout does not guarantee customer wasn't created; reconcile before failing
      const existing = medusaCustomerId
        ? await findRegisteredCustomer(client, medusaCustomerId, cpfCnpj)
        : await findCustomerByDocument(client, cpfCnpj, email)
      if (existing) {
        return existing
      }
    }
    throw err
  }
}
