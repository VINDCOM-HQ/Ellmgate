import { request, type FullConfig } from "@playwright/test"
import { z } from "zod"
import { SESSION_COOKIE } from "./helpers/cookie-names"

const SetupStateReply = z.object({ data: z.object({ available: z.boolean(), completed: z.boolean() }) })

type Credentials = { readonly email: string; readonly password: string }

function configuredCredentials(): Credentials | null {
  const email = process.env.E2E_ADMIN_EMAIL?.trim()
  const password = process.env.E2E_ADMIN_PASSWORD
  return email && password ? { email, password } : null
}

function generatedCredentials(): Credentials {
  const suffix = Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex")
  return {
    email: `e2e-owner-${suffix}@e2e.test`,
    password: Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url"),
  }
}

function baseUrlOf(config: FullConfig): string {
  const fromProject = config.projects[0]?.use.baseURL
  if (fromProject) return fromProject
  const port = process.env.PLAYWRIGHT_PORT ?? "5000"
  return process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`
}

async function setupState(
  context: Awaited<ReturnType<typeof request.newContext>>,
): Promise<{ available: boolean; completed: boolean }> {
  const response = await context.get("/api/v1/setup")
  if (!response.ok()) return { available: false, completed: true }
  const body = SetupStateReply.safeParse(await response.json())
  if (!body.success) return { available: false, completed: true }
  return body.data.data
}

async function mintSession(baseURL: string): Promise<string | null> {
  const context = await request.newContext({ baseURL })
  try {
    const state = await setupState(context)
    const configured = configuredCredentials()
    const firstRun = state.available && !state.completed
    const credentials = firstRun ? (configured ?? generatedCredentials()) : configured
    if (!credentials) return null
    const setupCode = process.env.ADMIN_SETUP_TOKEN
    if (firstRun && !setupCode) {
      throw new Error("first-run setup is open but ADMIN_SETUP_TOKEN is not set, so the e2e owner cannot be created")
    }
    const response = firstRun
      ? await context.post("/api/v1/setup", { data: { ...credentials, setupCode } })
      : await context.post("/api/v1/browser-sessions", { data: { grant: "password", ...credentials } })
    if (!response.ok()) throw new Error(`admin sign-in for the e2e session answered ${response.status()}`)
    const cookie = (await context.storageState()).cookies.find((entry) => entry.name === SESSION_COOKIE)
    if (!cookie) throw new Error("admin sign-in for the e2e session set no session cookie")
    process.env.E2E_ADMIN_EMAIL = credentials.email
    process.env.E2E_ADMIN_PASSWORD = credentials.password
    return cookie.value
  } finally {
    await context.dispose()
  }
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  if (process.env.E2E_ADMIN_SESSION?.trim()) return
  const session = await mintSession(baseUrlOf(config))
  if (session) {
    process.env.E2E_ADMIN_SESSION = session
    return
  }
  if (process.env.E2E_REQUIRE_ADMIN_SESSION === "1") {
    throw new Error(
      "E2E_REQUIRE_ADMIN_SESSION is set but no admin session could be minted: the console already has an owner and E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD are not set",
    )
  }
}
