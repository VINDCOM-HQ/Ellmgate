import { loadBotHostView } from "#lib/enterprise-ui/loaders/bot-hosts.ts"
import type { PageLoad } from "./$types"

export const load: PageLoad = async ({ data }) => ({
  ...data,
  enterpriseView: await loadBotHostView("discord-callback"),
})
