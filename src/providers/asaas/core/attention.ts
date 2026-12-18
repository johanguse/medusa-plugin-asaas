import { IEventBusModuleService, Logger } from "@medusajs/framework/types"

/**
 * Emitted when something needs a person: a chargeback, a refused refund, or a charge that couldn't
 * be deleted and may still be paid. The plugin shows it in the Admin's notifications, and you can
 * subscribe to it to alert your team elsewhere (Slack, email...).
 */
export const ASAAS_ATTENTION_REQUIRED = "asaas.attention_required"

export type AsaasAttentionRequired = {
  /** Identifies the problem, so reporting it again doesn't notify twice. */
  key: string
  title: string
  description: string
  order_id?: string
  payment_session_id?: string
  asaas_payment_id?: string
}

type Reporter = {
  logger?: Pick<Logger, "error" | "warn">
  eventBus?: Pick<IEventBusModuleService, "emit">
}

/** Logs the problem and emits `asaas.attention_required`. Never throws. */
export async function reportAttention(
  { logger, eventBus }: Reporter,
  alert: AsaasAttentionRequired
): Promise<void> {
  logger?.error?.(`${alert.title}. ${alert.description}`)
  try {
    await eventBus?.emit({ name: ASAAS_ATTENTION_REQUIRED, data: alert })
  } catch (error) {
    logger?.warn?.(`Could not emit ${ASAAS_ATTENTION_REQUIRED} for '${alert.key}': ${error}`)
  }
}
