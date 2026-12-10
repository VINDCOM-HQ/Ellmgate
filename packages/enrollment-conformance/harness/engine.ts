import { mkdirSync } from "node:fs"
import { isAbsolute, join, parse, relative, resolve } from "node:path"
import { EngineErrorResponse } from "@ellmgate-ai/sdk/engine-http"
import { CLIENT_HEADER as ENGINE_CLIENT_HEADER, clientHeaderValue } from "@ellmgate-ai/sdk/handshake"
import { REQUEST_ID_HEADER, uuidV7 } from "@ellmgate-ai/sdk/request-id"
import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import { z } from "zod"
import { Processes, type Managed } from "./processes"

const ENGINE_USER = "ellmgate"
const ENROLLMENT_PATH = "/api/v1/device-enrollment"
const AUTHORIZATIONS_PATH = `${ENROLLMENT_PATH}/authorizations`
const CREDENTIAL_PATH = `${ENROLLMENT_PATH}/credential`
const SIGN_IN_PATH = "/api/v1/sign-in"
const HEALTH_PATH = "/api/v1/system/health"
const PROBE_PATH = "/api/v1/mcp-servers/conformance-probe/credential"
const CLIENT_HEADER = clientHeaderValue({ type: "tui", version: "0.1.0+conformance" })

export type EngineAnswer = { readonly status: number; readonly body: unknown }

async function answer(response: Response): Promise<EngineAnswer> {
  const text = await response.text()
  if (text === "") return { status: response.status, body: null }
  try {
    return { status: response.status, body: JSON.parse(text) as unknown }
  } catch {
    return { status: response.status, body: text }
  }
}

function assertScratch(root: string, workDir: string): void {
  const work = resolve(workDir)
  if (parse(work).root === work)
    throw new Error("the conformance work directory must not be a drive or filesystem root")
  const inside = relative(work, resolve(root))
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
    throw new Error("an engine profile must live inside the conformance work directory")
  }
}

export namespace Engine {
  export type ProfileInput = {
    readonly root: string
    readonly workDir: string
    readonly consoleUrl: string
    readonly gatewayUrl: string
    readonly password: string
    readonly platform: NodeJS.Platform
  }

  export type Client = ReturnType<typeof client>

  export type Handle = Client & {
    readonly name: string
    readonly root: string
    readonly url: string
    readonly managed: Managed
    readonly stop: () => Promise<void>
  }

  export function profileEnvironment(input: ProfileInput): Record<string, string> {
    assertScratch(input.root, input.workDir)
    const at = (name: string) => join(input.root, name)
    const userDirs: Record<string, string> =
      input.platform === "win32"
        ? { USERPROFILE: at("home"), HOME: at("home"), LOCALAPPDATA: at("localappdata"), APPDATA: at("appdata") }
        : {
            HOME: at("home"),
            XDG_DATA_HOME: at("data"),
            XDG_CONFIG_HOME: at("config"),
            XDG_CACHE_HOME: at("cache"),
            XDG_STATE_HOME: at("state"),
          }
    return {
      ...userDirs,
      ELLMGATE_TEST_HOME: at("home"),
      ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR: at("keys"),
      ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE: "1",
      ELLMGATE_TEST_ASSUME_ADMINISTRATOR: "1",
      ELLMGATE_SERVER_PASSWORD: input.password,
      ELLMGATE_ADMIN_CONSOLE_URL: input.consoleUrl,
      ELLMGATE_GATEWAY_URL: input.gatewayUrl,
      NODE_ENV: "test",
    }
  }

  export function authorization(password: string): string {
    return `Basic ${Buffer.from(`${ENGINE_USER}:${password}`).toString("base64")}`
  }

  export function refusalCode(result: EngineAnswer): string | undefined {
    const parsed = EngineErrorResponse.safeParse(result.body)
    return parsed.success && parsed.data.error.status === result.status ? parsed.data.error.code : undefined
  }

  const DataEnvelope = z.strictObject({ data: z.unknown() })

  export function dataOf(result: EngineAnswer): unknown {
    if (result.status < 200 || result.status >= 300) throw new Error(`engine answered ${result.status}`)
    return DataEnvelope.parse(result.body).data
  }

  export function client(url: string, password: string) {
    const auth = authorization(password)
    const call = async (method: string, path: string, body?: unknown): Promise<EngineAnswer> =>
      answer(
        await fetch(`${url}${path}`, {
          method,
          headers: {
            authorization: auth,
            accept: "application/json",
            [ENGINE_CLIENT_HEADER]: CLIENT_HEADER,
            [REQUEST_ID_HEADER]: uuidV7(),
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(60_000),
        }),
      )
    return {
      call,
      status: async () => {
        const result = await call("GET", ENROLLMENT_PATH)
        if (result.status !== 200) throw new Error(`engine status answered ${result.status}`)
        return EngineEnrollment.Status.parse(Engine.dataOf(result))
      },
      signIn: (bearer: string) => call("PUT", SIGN_IN_PATH, { bearer }),
      signOut: () => call("DELETE", SIGN_IN_PATH),
      probeGateway: () => call("DELETE", PROBE_PATH),
      prepare: (link: string) => call("POST", AUTHORIZATIONS_PATH, { link }),
      confirm: (flowId: string, deploymentFingerprint: string) =>
        call("POST", `${AUTHORIZATIONS_PATH}/${encodeURIComponent(flowId)}/completion`, { deploymentFingerprint }),
      unenrol: () => call("DELETE", CREDENTIAL_PATH),
    }
  }

  export async function start(input: {
    readonly name: string
    readonly binary: string
    readonly workDir: string
    readonly consoleUrl: string
    readonly gatewayUrl: string
    readonly logDir: string
  }): Promise<Handle> {
    const root = join(input.workDir, "profiles", input.name)
    const password = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url")
    const env = profileEnvironment({ ...input, root, password, platform: process.platform })
    for (const key of [
      "ELLMGATE_TEST_HOME",
      "HOME",
      "XDG_DATA_HOME",
      "XDG_CONFIG_HOME",
      "LOCALAPPDATA",
      "APPDATA",
      "ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR",
    ]) {
      const value = env[key]
      if (value) mkdirSync(value, { recursive: true })
    }
    const port = await Processes.freePort()
    const url = `http://127.0.0.1:${port}`
    const managed = Processes.spawnLogged(
      [input.binary, "serve", "--hostname", "127.0.0.1", "--port", String(port)],
      { ...Processes.baseEnv(), ...env },
      join(input.logDir, `engine-${input.name}.log`),
    )
    await Processes.waitForHttp(`${url}${HEALTH_PATH}`, 120_000, (status) => status !== 0)
    return { ...client(url, password), name: input.name, root, url, managed, stop: managed.stop }
  }
}
