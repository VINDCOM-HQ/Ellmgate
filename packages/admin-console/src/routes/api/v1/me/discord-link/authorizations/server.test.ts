import {
  describeBotHostAccountRoute,
  installBotHostAccountRouteMocks,
} from "#lib/server/bot-host-account-route.test-support.ts"

installBotHostAccountRouteMocks()

const route = await import("./+server")

describeBotHostAccountRoute({
  route,
  path: "/api/v1/me/discord-link/authorizations",
  cases: [{ method: "POST", handler: "discordConnect" }],
})
