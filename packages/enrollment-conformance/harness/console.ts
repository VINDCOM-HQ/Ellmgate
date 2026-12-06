import { createHash, randomBytes } from "node:crypto"
import { z } from "zod"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"

const ErrorBody = z.object({ error: z.string().optional(), code: z.string().optional() }).passthrough()
const TokenResponse = z.object({ access_token: z.string().min(1) }).passthrough()
const SetupStateReply = z.object({ data: z.object({ available: z.boolean(), completed: z.boolean() }) })
const CreatedUser = z.object({ id: z.string().uuid(), email: z.string() }).passthrough()
const UserKeyRevoked = z.object({ id: z.string(), revoked: z.boolean(), blocked: z.boolean() }).passthrough()
const ActivationRevoked = z.object({ id: z.string(), status: z.string() }).passthrough()
const BlockCleared = z.object({ cleared: z.boolean() }).passthrough()

const BROWSER_SESSIONS_PATH = "/api/v1/browser-sessions"
const SETUP_PATH = "/api/v1/setup"
const PASSWORD_PATH = "/api/v1/me/password"
const AGENT_CLIENT_ID = "ellmgate-tui"
const AuthorizationCodeReply = z.object({ authorization_code: z.string().min(1) })

export class CookieJar {
  private readonly cookies = new Map<string, string>()

  absorb(headers: Headers): void {
    for (const line of headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(";")
      const separator = pair?.indexOf("=") ?? -1
      if (!pair || separator <= 0) continue
      const name = pair.slice(0, separator).trim()
      const value = pair.slice(separator + 1).trim()
      const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute))
      if (value === "" || expired) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  get(name: string): string | null {
    return this.cookies.get(name) ?? null
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ")
  }
}

export type Credentials = { readonly email: string; readonly password: string }

export type AgentAnswer = { readonly status: number; readonly body: unknown; readonly certificate?: string }

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text === "") return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function passwordSignIn(credentials: Credentials): Record<string, string> {
  return { grant: "password", email: credentials.email, password: credentials.password }
}

function describeFailure(label: string, status: number, body: unknown): Error {
  const parsed = ErrorBody.safeParse(body)
  const code = parsed.success ? (parsed.data.code ?? parsed.data.error ?? "") : ""
  return new Error(`${label} answered ${status} ${code}`.trim())
}

export namespace ConsoleClient {
  export type Client = ReturnType<typeof create>

  export function create(baseUrl: string, setupCode: string | undefined = process.env.ADMIN_SETUP_TOKEN) {
    const jar = new CookieJar()
    const origin = baseUrl.replace(/\/+$/, "")

    async function session(path: string, payload: Record<string, string>): Promise<void> {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(payload),
      })
      jar.absorb(response.headers)
      const body = await readJson(response)
      if (!response.ok) throw describeFailure(`POST ${path}`, response.status, body)
      if (!jar.get("__Host-session") && !jar.get("__session")) throw new Error(`POST ${path} set no session cookie`)
    }

    async function admin<T>(
      method: string,
      path: string,
      body: unknown,
      schema: z.ZodType<T>,
      unwrap = true,
    ): Promise<T> {
      const headers: Record<string, string> = { accept: "application/json", origin }
      const cookie = jar.header()
      if (cookie) headers.cookie = cookie
      const csrf = jar.get("__Host-csrf") ?? jar.get("__csrf")
      if (csrf) headers["x-csrf-token"] = csrf
      if (body !== undefined) headers["content-type"] = "application/json"
      const response = await fetch(`${origin}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      jar.absorb(response.headers)
      const parsed = await readJson(response)
      if (!response.ok) throw describeFailure(`${method} ${path}`, response.status, parsed)
      const payload =
        unwrap && typeof parsed === "object" && parsed !== null && "data" in parsed
          ? (parsed as { data: unknown }).data
          : parsed
      return schema.parse(payload)
    }

    return {
      origin,
      jar,
      admin,
      signInAdmin: async (credentials: Credentials) => {
        const state = SetupStateReply.parse(await (await fetch(`${origin}${SETUP_PATH}`)).json()).data
        if (!state.available || state.completed) return session(BROWSER_SESSIONS_PATH, passwordSignIn(credentials))
        if (!setupCode)
          throw new Error("first-run setup is open but ADMIN_SETUP_TOKEN is not set, so the owner cannot be created")
        return session(SETUP_PATH, { ...credentials, setupCode })
      },
      signInLocal: (credentials: Credentials) => session(BROWSER_SESSIONS_PATH, passwordSignIn(credentials)),
      agentToken: async (credentials: Credentials) => {
        const verifier = randomBytes(32).toString("base64url")
        const challenge = createHash("sha256").update(verifier).digest("base64url")
        const challenged = await fetch(`${origin}/api/oidc/authorize-challenge`, {
          method: "POST",
          body: new URLSearchParams({
            client_id: AGENT_CLIENT_ID,
            response_type: "code",
            scope: "openid",
            code_challenge: challenge,
            code_challenge_method: "S256",
            username: credentials.email,
            password: credentials.password,
          }),
        })
        const issued = AuthorizationCodeReply.safeParse(await readJson(challenged))
        if (!challenged.ok || !issued.success) throw new Error(`authorization challenge answered ${challenged.status}`)
        const response = await fetch(`${origin}/api/oidc/token`, {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: AGENT_CLIENT_ID,
            code: issued.data.authorization_code,
            code_verifier: verifier,
          }),
        })
        const body = await readJson(response)
        if (!response.ok) throw new Error(`token exchange answered ${response.status}`)
        return TokenResponse.parse(body).access_token
      },
      changePassword: async (credentials: Credentials, newPassword: string) => {
        const own = new CookieJar()
        const signedIn = await fetch(`${origin}${BROWSER_SESSIONS_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify(passwordSignIn(credentials)),
        })
        own.absorb(signedIn.headers)
        if (!signedIn.ok || (!own.get("__Host-session") && !own.get("__session")))
          throw new Error(`local sign-in answered ${signedIn.status}`)
        const response = await fetch(`${origin}${PASSWORD_PATH}`, {
          method: "PUT",
          headers: {
            cookie: own.header(),
            "x-csrf-token": own.get("__Host-csrf") ?? own.get("__csrf") ?? "",
            "content-type": "application/json",
            origin,
          },
          body: JSON.stringify({ currentPassword: credentials.password, newPassword }),
        })
        const body = await readJson(response)
        if (!response.ok) throw describeFailure(`PUT ${PASSWORD_PATH}`, response.status, body)
      },
      deployment: () => admin("GET", "/api/v1/enrollment-deployment", undefined, EnrollmentToken.DeploymentIdentity),
      createToken: (request: EnrollmentToken.Create) =>
        admin("POST", "/api/v1/enrollments", request, EnrollmentToken.Created),
      activations: () =>
        admin("GET", "/api/v1/enrollment-activations?status=active", undefined, z.array(EnrollmentToken.Activation)),
      userKeys: async (activationId: string) => ({
        keys: await admin(
          "GET",
          `/api/v1/enrollment-activations/${encodeURIComponent(activationId)}/user-keys?limit=${EnrollmentUserKeyAdmin.PAGE_LIMITS.maxLimit}`,
          undefined,
          EnrollmentUserKeyAdmin.UserKeyPage,
          false,
        ).then((page) => page.data),
      }),
      revokeUserKey: (userKeyId: string, block: boolean) =>
        admin("POST", `/api/v1/user-keys/${encodeURIComponent(userKeyId)}/revocation`, { block }, UserKeyRevoked),
      clearBlock: (activationId: string, userId: string) =>
        admin(
          "DELETE",
          `/api/v1/enrollment-activations/${encodeURIComponent(activationId)}/user-key-blocks/${encodeURIComponent(userId)}`,
          undefined,
          BlockCleared,
        ),
      revokeActivation: (activationId: string) =>
        admin(
          "POST",
          `/api/v1/enrollment-activations/${encodeURIComponent(activationId)}/revocation`,
          undefined,
          ActivationRevoked,
        ),
      createUser: (credentials: Credentials) => admin("POST", "/api/v1/users", credentials, CreatedUser),
      registerUserKey: async (bearer: string, request: unknown): Promise<AgentAnswer> => {
        const response = await fetch(`${origin}/api/v1/device/user-keys`, {
          method: "POST",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
          body: JSON.stringify(request),
        })
        const certificate = response.headers.get("x-ellmgate-device-cert")
        const body = await readJson(response)
        return certificate ? { status: response.status, body, certificate } : { status: response.status, body }
      },
      agentConfig: async (bearer: string, proof: Record<string, string>): Promise<AgentAnswer> => {
        const response = await fetch(`${origin}/api/v1/device/config`, {
          headers: { authorization: `Bearer ${bearer}`, ...proof },
        })
        return { status: response.status, body: await readJson(response) }
      },
    }
  }
}
