import {
  CreateAccountHolderInput,
  CreateAccountHolderOutput,
  DeleteAccountHolderInput,
  DeleteAccountHolderOutput,
  ListPaymentMethodsInput,
  ListPaymentMethodsOutput,
  RetrieveAccountHolderInput,
  RetrieveAccountHolderOutput,
  SavePaymentMethodInput,
  SavePaymentMethodOutput,
  UpdateAccountHolderInput,
  UpdateAccountHolderOutput,
} from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { ResolvedAsaasOptions } from "../types/options"
import { AsaasCardTokenizationInput } from "../types/session-data"
import { signCardSession } from "../utils/card-session"
import { normalizeCpfCnpj } from "../utils/cpf-cnpj"
import { isValidRemoteIp } from "../utils/remote-ip"
import { AsaasApiError, AsaasClient } from "./asaas-client"
import { extractCpfCnpj, resolveOrCreateAsaasCustomer } from "./customer-resolver"
import { mapAsaasErrorToMedusaError } from "./error-mapper"
import { extractCheckoutInputData } from "./session-mapper"

/** The Asaas customers of registered Medusa customers, and their saved cards. */
export class AsaasAccountHolders {
  constructor(
    private readonly client: AsaasClient,
    private readonly options: ResolvedAsaasOptions
  ) {}

  async retrieve({
    id,
  }: RetrieveAccountHolderInput): Promise<RetrieveAccountHolderOutput> {
    try {
      const found = await this.client.listCustomers({ externalReference: id, limit: 1 })
      const customer = found.data?.find((c) => !c.deleted)
      if (!customer) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `Asaas account holder '${id}' not found.`
        )
      }
      return {
        id: customer.id,
        data: {
          id: customer.id,
          cpfCnpj: customer.cpfCnpj ?? undefined,
          email: customer.email ?? undefined,
          name: customer.name,
          environment: this.options.environment,
        },
      }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  /**
   * Medusa calls this for every logged-in customer before creating a payment session, without the
   * checkout `data`. So the CPF/CNPJ is often unknown here, and the Asaas customer is created
   * later by `initiatePayment`. An empty result tells Medusa no account holder was created.
   */
  async create({
    context,
    data,
  }: CreateAccountHolderInput): Promise<CreateAccountHolderOutput> {
    try {
      const existing = context.account_holder?.data
      if (typeof existing?.id === "string" && existing.id.startsWith("cus_")) {
        return { id: existing.id, data: existing }
      }

      const checkoutData = extractCheckoutInputData(data)
      if (!extractCpfCnpj(checkoutData, context)) {
        return {} as CreateAccountHolderOutput
      }

      const customer = await resolveOrCreateAsaasCustomer({
        client: this.client,
        context,
        inputData: checkoutData,
        notificationDisabled: this.options.notificationDisabled,
      })

      return {
        id: customer.id,
        data: {
          id: customer.id,
          cpfCnpj: customer.cpfCnpj ?? undefined,
          environment: this.options.environment,
          saved_cards: [],
        },
      }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  async update({
    context,
    data,
  }: UpdateAccountHolderInput): Promise<UpdateAccountHolderOutput> {
    try {
      const accountHolderId = context.account_holder?.data?.id
      if (typeof accountHolderId !== "string" || !accountHolderId.startsWith("cus_")) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Missing Asaas account holder ID."
        )
      }

      const checkoutData = extractCheckoutInputData(data)
      const cpfCnpj = extractCpfCnpj(checkoutData, context)
      const customer = context.customer
      const fullName = [customer?.first_name, customer?.last_name]
        .filter((p): p is string => Boolean(p && p.trim()))
        .join(" ")
        .trim()

      const updated = await this.client.updateCustomer(accountHolderId, {
        ...(fullName ? { name: fullName } : {}),
        ...(customer?.email ? { email: customer.email } : {}),
        ...(customer?.phone ? { mobilePhone: customer.phone.replace(/\D/g, "") } : {}),
        ...(cpfCnpj ? { cpfCnpj } : {}),
      })

      return {
        data: {
          ...context.account_holder.data,
          id: updated.id,
          cpfCnpj: updated.cpfCnpj ?? cpfCnpj ?? undefined,
        },
      }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  async delete({
    context,
  }: DeleteAccountHolderInput): Promise<DeleteAccountHolderOutput> {
    try {
      const accountHolderId = context.account_holder?.data?.id
      if (typeof accountHolderId !== "string" || !accountHolderId.startsWith("cus_")) {
        return {}
      }

      try {
        await this.client.deleteCustomer(accountHolderId)
      } catch (err) {
        if (!(err instanceof AsaasApiError && err.status === 404)) {
          throw err
        }
      }

      return {}
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  /**
   * Tokenizes a card in Asaas, creating the Asaas customer the token is bound to if needed.
   * The card data only travels to Asaas: it's neither stored nor returned.
   */
  async savePaymentMethod({
    context,
    data,
  }: SavePaymentMethodInput): Promise<SavePaymentMethodOutput> {
    try {
      const { credit_card: card, credit_card_holder_info: holder } = (data ??
        {}) as Partial<AsaasCardTokenizationInput>
      if (!card || !holder) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "`credit_card` and `credit_card_holder_info` are required to tokenize a card in Asaas."
        )
      }

      const checkoutData = extractCheckoutInputData(data)
      if (!isValidRemoteIp(checkoutData.remote_ip)) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "The payer's public IP is required in `remote_ip` (never a server, private, or loopback address)."
        )
      }

      const holderDocument = normalizeCpfCnpj(holder.cpfCnpj)
      if (!holderDocument) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "A valid CPF or CNPJ is required in `credit_card_holder_info.cpfCnpj`."
        )
      }

      const customer = await resolveOrCreateAsaasCustomer({
        client: this.client,
        context,
        inputData: { ...checkoutData, credit_card_holder_info: holder },
        notificationDisabled: this.options.notificationDisabled,
      })

      const tokenized = await this.client.tokenizeCreditCard({
        customer: customer.id,
        creditCard: {
          ...card,
          expiryMonth: String(card.expiryMonth).padStart(2, "0"),
        },
        creditCardHolderInfo: {
          ...holder,
          cpfCnpj: holderDocument,
        },
        remoteIp: checkoutData.remote_ip.trim(),
      })

      return {
        id: tokenized.creditCardToken,
        data: {
          creditCardToken: tokenized.creditCardToken,
          creditCardNumber: tokenized.creditCardNumber,
          creditCardBrand: tokenized.creditCardBrand,
          customer: customer.id,
          signature: signCardSession(this.options.apiKey, {
            credit_card_token: tokenized.creditCardToken,
            asaas_customer_id: customer.id,
            remote_ip: checkoutData.remote_ip.trim(),
          }),
        },
      }
    } catch (err) {
      throw mapAsaasErrorToMedusaError(err)
    }
  }

  async listPaymentMethods({
    context,
  }: ListPaymentMethodsInput): Promise<ListPaymentMethodsOutput> {
    // Asaas does not expose a list-tokens endpoint; return masked card metadata stored on account_holder.data if present
    const savedCards = context?.account_holder?.data?.saved_cards
    if (!Array.isArray(savedCards)) {
      return []
    }

    return savedCards
      .filter(
        (item): item is Record<string, unknown> & { creditCardToken: string } =>
          Boolean(item && typeof item === "object" && typeof (item as Record<string, unknown>).creditCardToken === "string")
      )
      .map((card) => ({
        id: card.creditCardToken,
        data: {
          creditCardToken: card.creditCardToken,
          creditCardNumber: card.creditCardNumber,
          creditCardBrand: card.creditCardBrand,
        },
      }))
  }
}
