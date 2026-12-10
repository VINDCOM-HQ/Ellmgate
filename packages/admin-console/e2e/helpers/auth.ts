import { test, type BrowserContext, type APIRequestContext } from "@playwright/test"
import { WIKI_FIXTURE_PATH, WIKI_FIXTURE_SESSIONS_PATH } from "../../scripts/vite-e2e-wiki-fixture"
import { sessionCookieFor } from "./cookie-names"

export function hasAdminSession(): boolean {
  return Boolean(process.env.E2E_ADMIN_SESSION?.trim())
}

export function hasCommunitySession(): boolean {
  return Boolean(process.env.E2E_COMMUNITY_SESSION?.trim())
}

async function applySessionCookie(context: BrowserContext, sessionId: string): Promise<void> {
  await context.addCookies([sessionCookieFor(sessionId)])
}

export async function applyAdminSession(context: BrowserContext): Promise<boolean> {
  const sessionId = process.env.E2E_ADMIN_SESSION?.trim()
  if (!sessionId) return false
  await applySessionCookie(context, sessionId)
  return true
}

export async function applyCommunitySession(context: BrowserContext): Promise<boolean> {
  const sessionId = process.env.E2E_COMMUNITY_SESSION?.trim()
  if (!sessionId) return false
  await applySessionCookie(context, sessionId)
  return true
}

export type WikiFixtureRole = "community" | "enterprise"

export type MintedWikiFixture = {
  sessionId: string
  csrfToken: string
  tenantId: string
  role: WikiFixtureRole
  enterprise: boolean
}

export async function probeWikiFixture(request: APIRequestContext): Promise<boolean> {
  const response = await request.get(WIKI_FIXTURE_PATH)
  return response.status() === 200
}

export type WikiFixtureSessionOptions = {
  readonly withAiAdministrator?: boolean
}

export async function mintWikiFixtureSession(
  request: APIRequestContext,
  role: WikiFixtureRole,
  options: WikiFixtureSessionOptions = {},
): Promise<MintedWikiFixture | null> {
  const response = await request.post(WIKI_FIXTURE_SESSIONS_PATH, {
    data: { role, worker: test.info().parallelIndex, ...options },
  })
  if (response.status() === 404) return null
  if (!response.ok()) {
    throw new Error(`wiki fixture mint failed: ${response.status()} ${await response.text()}`)
  }
  const body = (await response.json()) as { data: MintedWikiFixture }
  return body.data
}

export async function applyWikiFixtureSession(
  context: BrowserContext,
  request: APIRequestContext,
  role: WikiFixtureRole,
  options: WikiFixtureSessionOptions = {},
): Promise<MintedWikiFixture | null> {
  const minted = await mintWikiFixtureSession(request, role, options)
  if (!minted) return null
  await applySessionCookie(context, minted.sessionId)
  return minted
}
