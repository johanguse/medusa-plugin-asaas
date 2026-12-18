import { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  ASAAS_ATTENTION_REQUIRED,
  AsaasAttentionRequired,
} from "../providers/asaas/core/attention"

/**
 * Shows problems that need a person in the Admin's notifications, once per problem.
 *
 * `defineConfig` registers a Notification Module provider for the Admin's `feed` channel by
 * default. Stores that removed it still get the problem in the logs, where it was reported.
 */
export default async function asaasAttentionRequiredHandler({
  event,
  container,
}: SubscriberArgs<AsaasAttentionRequired>) {
  const { key, title, description } = event.data
  try {
    await container.resolve(Modules.NOTIFICATION).createNotifications({
      to: "",
      channel: "feed",
      template: "admin-ui",
      data: { title, description },
      idempotency_key: key,
    })
  } catch (error) {
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .warn(`Could not show '${title}' in the Admin notifications: ${error}`)
  }
}

export const config: SubscriberConfig = {
  event: ASAAS_ATTENTION_REQUIRED,
}
