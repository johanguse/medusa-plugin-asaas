import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Button, Container, Copy, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import type { AsaasSessionData } from "../../providers/asaas/types/session-data"
import { sdk } from "../lib/sdk"

type BadgeColor = "green" | "orange" | "red" | "blue" | "purple" | "grey"

function formatBrl(value?: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "-"
  }
  // Medusa v2 and Asaas both store amounts in major units (49.99 = R$ 49,99). Never divide by 100.
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value)
}

function getStatusColor(status?: string): BadgeColor {
  switch ((status ?? "").toUpperCase()) {
    case "RECEIVED":
    case "CONFIRMED":
    case "RECEIVED_IN_CASH":
      return "green"
    case "AUTHORIZED":
      return "blue"
    case "PENDING":
    case "AWAITING_RISK_ANALYSIS":
      return "orange"
    case "OVERDUE":
    case "CHARGEBACK_REQUESTED":
    case "CHARGEBACK_DISPUTE":
      return "red"
    case "REFUNDED":
    case "REFUND_REQUESTED":
    case "REFUND_IN_PROGRESS":
    case "DELETED":
      return "purple"
    default:
      return "grey"
  }
}

function isUnpaid(status?: string): boolean {
  return ["PENDING", "OVERDUE"].includes((status ?? "").toUpperCase())
}

/** Only charged payments are shown: card sessions have no Asaas ID until the cart is completed. */
type ChargedSessionData = AsaasSessionData & { id: string }

function extractAsaasPayments(order?: AdminOrder): Array<{
  providerId: string
  data: ChargedSessionData
}> {
  if (!order?.payment_collections?.length) {
    return []
  }

  const results: Array<{ providerId: string; data: ChargedSessionData }> = []

  for (const collection of order.payment_collections) {
    const payments = collection.payments ?? []
    for (const payment of payments) {
      if (
        payment.provider_id?.startsWith("pp_asaas") &&
        payment.data &&
        typeof (payment.data as Record<string, unknown>).id === "string"
      ) {
        results.push({
          providerId: payment.provider_id,
          data: payment.data as unknown as ChargedSessionData,
        })
      }
    }

    if (results.length === 0) {
      const sessions = collection.payment_sessions ?? []
      for (const session of sessions) {
        if (
          session.provider_id?.startsWith("pp_asaas") &&
          session.data &&
          typeof (session.data as Record<string, unknown>).id === "string"
        ) {
          results.push({
            providerId: session.provider_id,
            data: session.data as unknown as ChargedSessionData,
          })
        }
      }
    }
  }

  return results
}

const AsaasPaymentWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const { data: orderDetail, isLoading } = useQuery({
    queryKey: ["asaas-order-payment", order.id],
    queryFn: async () => {
      const response = await sdk.admin.order.retrieve(order.id, {
        fields: "+payment_collections.payments.*,+payment_collections.payment_sessions.*",
      })
      return response.order
    },
  })

  if (isLoading) {
    return (
      <Container className="divide-y p-0">
        <div className="px-6 py-4">
          <Text size="small" leading="compact" className="text-ui-fg-subtle">
            Loading Asaas payment details...
          </Text>
        </div>
      </Container>
    )
  }

  const asaasPayments = extractAsaasPayments(orderDetail ?? order)
  if (asaasPayments.length === 0) {
    return null
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Text size="base" leading="compact" weight="plus">
          Asaas Payment
        </Text>
        <Badge
          size="2xsmall"
          color={asaasPayments[0].data.environment === "production" ? "green" : "orange"}
        >
          {(asaasPayments[0].data.environment ?? "sandbox").toUpperCase()}
        </Badge>
      </div>

      {asaasPayments.map(({ data: payment }) => (
        <div key={payment.id} className="flex flex-col gap-3 px-6 py-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Text size="small" leading="compact" weight="plus">
                {payment.id}
              </Text>
              <Copy content={payment.id} />
            </div>
            <Badge size="2xsmall" color={getStatusColor(payment.status)}>
              {payment.status}
            </Badge>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
                Method
              </Text>
              <Text size="small" leading="compact">
                {payment.billing_type === "UNDEFINED" ? "HOSTED" : payment.billing_type}
              </Text>
            </div>

            <div className="flex flex-col gap-1">
              <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
                Amount
              </Text>
              <Text size="small" leading="compact">
                {formatBrl(payment.value)}
              </Text>
            </div>

            {typeof payment.net_value === "number" && (
              <div className="flex flex-col gap-1">
                <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
                  Net Value
                </Text>
                <Text size="small" leading="compact">
                  {formatBrl(payment.net_value)}
                </Text>
              </div>
            )}

            <div className="flex flex-col gap-1">
              <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
                Due Date
              </Text>
              <Text size="small" leading="compact">
                {payment.due_date}
              </Text>
            </div>

            {payment.expires_at && isUnpaid(payment.status) && (
              <div className="flex flex-col gap-1">
                <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
                  Canceled If Unpaid By
                </Text>
                <Text size="small" leading="compact">
                  {new Date(payment.expires_at).toLocaleString()}
                </Text>
              </div>
            )}
          </div>

          {payment.credit_card && (
            <div className="flex flex-col gap-1">
              <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
                Card Details
              </Text>
              <Text size="small" leading="compact">
                {[
                  payment.credit_card.brand,
                  payment.credit_card.last4 ? `•••• ${payment.credit_card.last4}` : undefined,
                  payment.credit_card.installment_count && payment.credit_card.installment_count > 1
                    ? `${payment.credit_card.installment_count}x ${formatBrl(payment.credit_card.installment_value)}`
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(" · ") || "Credit Card"}
              </Text>
            </div>
          )}

          {payment.pix?.payload && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
                  PIX Copy &amp; Paste
                </Text>
                <Copy content={payment.pix.payload} />
              </div>
              <Text size="xsmall" leading="compact" className="text-ui-fg-subtle truncate">
                {payment.pix.payload}
              </Text>
            </div>
          )}

          {payment.boleto?.identification_field && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
                  Boleto Digitable Line
                </Text>
                <Copy content={payment.boleto.identification_field} />
              </div>
              <Text size="xsmall" leading="compact" className="text-ui-fg-subtle break-all">
                {payment.boleto.identification_field}
              </Text>
            </div>
          )}

          {payment.boleto?.refund_request_url && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <Text size="small" leading="compact" weight="plus">
                  Boleto Refund Requested
                </Text>
                <Copy content={payment.boleto.refund_request_url} />
              </div>
              <Text size="small" leading="compact" className="text-ui-fg-subtle">
                Send this link to the customer. Asaas only pays the refund after they inform their
                bank account there.
              </Text>
              <Text size="xsmall" leading="compact" className="text-ui-fg-subtle break-all">
                {payment.boleto.refund_request_url}
              </Text>
            </div>
          )}

          {payment.chargeback?.status && (
            <div className="flex items-center justify-between rounded-md bg-ui-bg-subtle px-3 py-2">
              <Text size="xsmall" leading="compact" weight="plus" className="text-ui-fg-error">
                Chargeback Active
              </Text>
              <Badge size="2xsmall" color="red">
                {payment.chargeback.status}
              </Badge>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {payment.invoice_url && (
              <Button size="small" variant="secondary" asChild>
                <a href={payment.invoice_url} target="_blank" rel="noreferrer">
                  Open Invoice
                </a>
              </Button>
            )}
            {payment.boleto?.bank_slip_url && (
              <Button size="small" variant="secondary" asChild>
                <a href={payment.boleto.bank_slip_url} target="_blank" rel="noreferrer">
                  Boleto PDF
                </a>
              </Button>
            )}
            {payment.transaction_receipt_url && (
              <Button size="small" variant="secondary" asChild>
                <a href={payment.transaction_receipt_url} target="_blank" rel="noreferrer">
                  Receipt
                </a>
              </Button>
            )}
          </div>
        </div>
      ))}
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.side.after",
})

export default AsaasPaymentWidget
