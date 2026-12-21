import { afterEach, beforeAll, describe, expect, it, mock, spyOn } from "bun:test"
import type * as vscode from "vscode"
import type { SignInSettings } from "@vindcom/platform-core/auth/sign-in-settings"
import { TestIsolation } from "@vindcom/platform-core/security/test-isolation"
import type { TokenSet } from "./types"

type Listener<T> = (value: T) => unknown

class FunctionalEventEmitter<T> {
  private readonly listeners = new Set<Listener<T>>()
  readonly event = (listener: Listener<T>) => {
    this.listeners.add(listener)
    return { dispose: () => this.listeners.delete(listener) }
  }
  fire(value: T): void {
    this.listeners.forEach((listener) => listener(value))
  }
  dispose(): void {
    this.listeners.clear()
  }
}

const SESSION_ID = "window-session"
const disposable = () => ({ dispose: () => undefined })

class Unused {}

mock.module("vscode", () => ({
  EventEmitter: FunctionalEventEmitter,
  TreeItem: Unused,
  MarkdownString: Unused,
  ThemeIcon: Unused,
  ThemeColor: Unused,
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ViewColumn: { Active: -1, Beside: -2 },
  ProgressLocation: { Notification: 15 },
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
  FileType: { File: 1, Directory: 2 },
  commands: { registerCommand: disposable, executeCommand: async () => undefined },
  Uri: { parse: (value: string) => value },
  env: {
    sessionId: SESSION_ID,
    openExternal: async () => true,
    asExternalUri: async (value: unknown) => value,
  },
  authentication: { registerAuthenticationProvider: disposable },
  workspace: { getConfiguration: () => ({ get: () => undefined, inspect: () => undefined }) },
  window: {
    showErrorMessage: async () => undefined,
    showInputBox: async () => undefined,
    withProgress: async () => undefined,
  },
}))

const gate = await import("./gate")
const { EllmgateAuthProvider } = await import("./auth-provider")
const { createSessionVault, processSessionVault, LEGACY_SESSION_SECRET_KEY, LEGACY_SESSION_TAG_KEY } = await import(
  "./session-vault"
)

const ISSUER = "https://localhost:5000"
const REVOCATION_ENDPOINT = `${ISSUER}/api/oidc/revoke`

const LOCAL_SETTINGS: SignInSettings.Document = {
  consoleUrl: ISSUER,
  edition: "community",
  provider: "local",
  issuer: ISSUER,
  clientIds: { desktop: "ellmgate-desktop", tui: "ellmgate-tui", vscode: "ellmgate-vscode" },
  scopes: ["openid", "profile", "email", "groups", "offline_access"],
  apiAudience: "ellmgate-gateway",
  tokenExchange: null,
}

const OPTIONS = {
  build: "development" as const,
  signInSettings: async () => ({ ok: true as const, value: LOCAL_SETTINGS }),
}

function idToken(subject: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "none" })}.${encode({ sub: subject, email: `${subject}@example.com` })}.signature`
}

function validTokens(subject: string): TokenSet {
  return {
    accessToken: `access-${subject}`,
    refreshToken: `refresh-${subject}`,
    idToken: idToken(subject),
    expiresAt: Date.now() + 60 * 60 * 1000,
  }
}

type SharedStorage = {
  readonly secrets: Map<string, string>
  readonly state: Map<string, unknown>
  readonly calls: string[]
}

function sharedStorage(): SharedStorage {
  return { secrets: new Map(), state: new Map(), calls: [] }
}

function windowContext(storage: SharedStorage): vscode.ExtensionContext {
  const context = {
    subscriptions: [] as { dispose(): unknown }[],
    secrets: {
      get: async (key: string) => {
        storage.calls.push(`secrets.get ${key}`)
        return storage.secrets.get(key)
      },
      store: async (key: string, value: string) => {
        storage.calls.push(`secrets.store ${key}`)
        storage.secrets.set(key, value)
      },
      delete: async (key: string) => {
        storage.calls.push(`secrets.delete ${key}`)
        storage.secrets.delete(key)
      },
    },
    globalState: {
      get: (key: string) => storage.state.get(key),
      update: async (key: string, value: unknown) => {
        storage.calls.push(`globalState.update ${key}`)
        if (value === undefined) storage.state.delete(key)
        else storage.state.set(key, value)
      },
    },
  }
  return context as unknown as vscode.ExtensionContext
}

function newExtensionHost(): void {
  processSessionVault.forget()
}

async function signInWindow(context: vscode.ExtensionContext, subject: string): Promise<void> {
  expect(await gate.initialize(context, OPTIONS)).toEqual({ kind: "sign_in_required" })
  const state = await gate.completePasswordSignIn(validTokens(subject))
  expect(state?.bootstrap.userObjectId).toBe(subject)
}

type Revocation = { readonly url: string; readonly body: string }

function fakeConsole(): { readonly revocations: Revocation[]; readonly restore: () => void } {
  const revocations: Revocation[] = []
  const spy = spyOn(globalThis, "fetch").mockImplementation((async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = String(input)
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: ISSUER,
        token_endpoint: `${ISSUER}/api/oidc/token`,
        authorization_challenge_endpoint: `${ISSUER}/api/oidc/authorize-challenge`,
        revocation_endpoint: REVOCATION_ENDPOINT,
      })
    }
    if (url === REVOCATION_ENDPOINT) {
      revocations.push({ url, body: String(init?.body ?? "") })
      return new Response(null, { status: 200 })
    }
    return new Response(null, { status: 404 })
  }) as typeof fetch)
  return { revocations, restore: () => spy.mockRestore() }
}

beforeAll(() => {
  expect(TestIsolation.isTestRuntime()).toBe(true)
})

afterEach(async () => {
  await gate.releaseSession()
  newExtensionHost()
})

describe("every launch signs in", () => {
  it("prompts at launch even when an earlier version left a valid saved session, and deletes it unread", async () => {
    const storage = sharedStorage()
    storage.secrets.set(LEGACY_SESSION_SECRET_KEY, JSON.stringify(validTokens("legacy-user")))
    storage.state.set(LEGACY_SESSION_TAG_KEY, SESSION_ID)

    const outcome = await gate.initialize(windowContext(storage), OPTIONS)

    expect(outcome).toEqual({ kind: "sign_in_required" })
    expect(gate.signInRequired()).toEqual({ method: "password" })
    expect(storage.secrets.has(LEGACY_SESSION_SECRET_KEY)).toBe(false)
    expect(storage.state.has(LEGACY_SESSION_TAG_KEY)).toBe(false)
    expect(storage.calls).not.toContain(`secrets.get ${LEGACY_SESSION_SECRET_KEY}`)
    expect(processSessionVault.current()).toBeNull()
    expect(await gate.getRuntimeHandOff()).toBeUndefined()
  })

  it("never writes the session to SecretStorage or global state", async () => {
    const storage = sharedStorage()
    await signInWindow(windowContext(storage), "alice")

    expect(storage.calls.filter((call) => call.startsWith("secrets.store"))).toEqual([])
    expect(storage.secrets.size).toBe(0)
    expect(storage.state.size).toBe(0)
    expect(processSessionVault.current()?.refreshToken).toBe("refresh-alice")
  })

  it("prompts in a second window while the first window is still signed in", async () => {
    const storage = sharedStorage()
    await signInWindow(windowContext(storage), "alice")
    expect((await gate.getRuntimeHandOff())?.bearer).toBeTruthy()

    newExtensionHost()

    expect(await gate.initialize(windowContext(storage), OPTIONS)).toEqual({ kind: "sign_in_required" })
  })

  it("keeps the session when the boot is retried in the same extension host", async () => {
    const storage = sharedStorage()
    const context = windowContext(storage)
    await signInWindow(context, "alice")

    const retried = await gate.initialize(context, OPTIONS)

    expect(retried.kind).toBe("signed_in")
    if (retried.kind === "signed_in") expect(retried.state.bootstrap.userObjectId).toBe("alice")
    expect(gate.signInRequired()).toBeNull()
  })
})

describe("ending the session", () => {
  it("revokes the Community refresh token at the console and forgets the session on sign-out", async () => {
    const issuer = fakeConsole()
    try {
      await signInWindow(windowContext(sharedStorage()), "alice")

      await gate.endSession()

      expect(processSessionVault.current()).toBeNull()
      expect(await gate.getRuntimeHandOff()).toBeUndefined()
      expect(gate.getCurrentToken()).toBe("")
      expect(issuer.revocations).toHaveLength(1)
      const form = new URLSearchParams(issuer.revocations[0].body)
      expect(form.get("token")).toBe("refresh-alice")
      expect(form.get("token_type_hint")).toBe("refresh_token")
      expect(form.get("client_id")).toBe("ellmgate-vscode")
    } finally {
      issuer.restore()
    }
  })

  it("forgets the session when the console cannot be reached", async () => {
    const spy = spyOn(globalThis, "fetch").mockImplementation((async () => {
      throw new TypeError("offline")
    }) as typeof fetch)
    try {
      await signInWindow(windowContext(sharedStorage()), "alice")
      await gate.endSession()
      expect(processSessionVault.current()).toBeNull()
    } finally {
      spy.mockRestore()
    }
  })

  it("forgets the session when the extension host shuts down", async () => {
    const issuer = fakeConsole()
    try {
      await signInWindow(windowContext(sharedStorage()), "alice")

      await gate.releaseSession()

      expect(processSessionVault.current()).toBeNull()
      expect(gate.getCurrentToken()).toBe("")
      expect(issuer.revocations.map((revocation) => revocation.url)).toEqual([REVOCATION_ENDPOINT])
    } finally {
      issuer.restore()
    }
  })
})

describe("the Accounts menu", () => {
  const CONFIG = {
    tenantId: "",
    clientId: "ellmgate-vscode",
    adminConsoleUrl: ISSUER,
    issuer: ISSUER,
    scopes: ["openid"],
    idpType: "entra",
  }

  it("lists only the session held by its own extension host", async () => {
    const first = new EllmgateAuthProvider(CONFIG, "development", async () => undefined, createSessionVault())
    const second = new EllmgateAuthProvider(CONFIG, "development", async () => undefined, createSessionVault())
    try {
      await first.acceptSignIn(validTokens("alice"))
      expect(await first.getSessions()).toHaveLength(1)
      expect(await second.getSessions()).toEqual([])
      expect(second.currentTokens()).toBeNull()
    } finally {
      first.dispose()
      second.dispose()
    }
  })

  it("signs an Enterprise session out without a revocation call", async () => {
    const vault = createSessionVault()
    const provider = new EllmgateAuthProvider(CONFIG, "development", async () => undefined, vault)
    const spy = spyOn(globalThis, "fetch")
    try {
      const session = await provider.acceptSignIn(validTokens("alice"))
      const removed: string[] = []
      provider.onDidChangeSessions((change) => removed.push(...change.removed.map((entry) => entry.id)))

      await provider.removeSession(session.id)

      expect(vault.current()).toBeNull()
      expect(removed).toEqual(["alice"])
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
      provider.dispose()
    }
  })
})
