import {
  describeBotHostAccountRoute,
  installBotHostAccountRouteMocks,
} from "#lib/server/bot-host-account-route.test-support.ts"

installBotHostAccountRouteMocks()

const route = await import("./+server")

describeBotHostAccountRoute({
  route,
  path: "/api/v1/me/discord-link/authorizations/flow-1/completion",
  params: { flowId: "flow-1" },
  cases: [{ method: "POST", handler: "discordCallback" }],
})
