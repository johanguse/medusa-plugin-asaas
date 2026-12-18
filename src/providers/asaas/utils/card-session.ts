import crypto from "crypto"

/** What a tokenized card is charged with: its token, the Asaas customer it's bound to, and the payer's IP. */
export type CardSessionFields = {
  credit_card_token: string
  asaas_customer_id: string
  remote_ip: string
}

/**
 * Signs the fields `POST /store/asaas/credit-cards` returns, because the storefront passes them
 * back as payment session data, where the shopper could change the customer or the IP Asaas uses
 * for its fraud analysis.
 */
export function signCardSession(secret: string, fields: CardSessionFields): string {
  return crypto
    .createHmac("sha256", secret)
    .update(
      ["asaas-card-session", fields.credit_card_token, fields.asaas_customer_id, fields.remote_ip].join(
        "\n"
      )
    )
    .digest("hex")
}

export function isValidCardSessionSignature(
  secret: string,
  fields: Partial<CardSessionFields>,
  signature: unknown
): boolean {
  const { credit_card_token, asaas_customer_id, remote_ip } = fields
  if (!credit_card_token || !asaas_customer_id || !remote_ip || typeof signature !== "string") {
    return false
  }
  const expected = Buffer.from(
    signCardSession(secret, { credit_card_token, asaas_customer_id, remote_ip })
  )
  const received = Buffer.from(signature)
  return expected.length === received.length && crypto.timingSafeEqual(expected, received)
}
