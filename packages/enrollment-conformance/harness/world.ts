import { join } from "node:path"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { DeviceClient } from "./client-key"
import { ConsoleClient, type Credentials } from "./console"
import type { ConformanceConfig } from "./context"
import { Engine } from "./engine"
import { FaultProxy, Gateway, RecordingProxy } from "./gateway"
import { LicenceFixture } from "./licence"
import { Steps, type GatewayVerdict, type RegistrationOutcome } from "./steps"

const BEARER_REUSE_MS = 4 * 60 * 1000
const DIRECT_PROBE_PATH = "/api/v1/sessions"
const ENGINE_PROBE_PATH = "/api/v1/mcp-inventory"
const WARM_UP_TIMEOUT_MS = 180_000

export type ConformanceUser = {
  readonly id: string
  readonly email: string
  readonly bearer: () => Promise<string>
}

export type HarnessDevice = {
  readonly key: DeviceClient.Key
  readonly userKeyId: string
  readonly certificate: string
}

export type Registration =
  | { readonly outcome: "registered"; readonly device: HarnessDevice }
  | { readonly outcome: Exclude<RegistrationOutcome, "registered">; readonly status: number }

function secret(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url")
}

function platformName(): "windows" | "macos" | "linux" {
  return process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux"
}

export type World = Awaited<ReturnType<typeof World.create>>

export namespace World {
  export async function create(config: ConformanceConfig) {
    const logDir = join(config.artifactDir, "logs")
    const admin = ConsoleClient.create(config.consoleUrl)
    const owner: Credentials = { email: "owner@conformance.test", password: secret() }
    await admin.signInAdmin(owner)
    const identity = await admin.deployment()
    await LicenceFixture.seedCommunity(config.databaseAdminUrl, identity.deploymentId)
    const faults = FaultProxy.start({ target: config.consoleUrl, port: config.faultProxyPort })
    const gateway = await Gateway.start({
      binary: config.gatewayBinary,
      logDir,
      environment: Gateway.environment({
        port: config.gatewayPort,
        metricsPort: config.gatewayMetricsPort,
        consoleUrl: faults.url,
        anchor: identity.pinnedKey,
        databaseUrl: config.gatewayDatabaseUrl,
        redisUrl: config.gatewayRedisUrl,
        gatewayToConsoleToken: config.gatewayToConsoleToken,
        consoleToGatewayToken: config.consoleToGatewayToken,
        encryptionKey: config.gatewayEncryptionKey,
        logDir,
      }),
    })
    const proxy = RecordingProxy.start({ target: gateway.url, port: config.proxyPort })
    await gateway.waitFeedSynced(180_000)
    const ownerBearer = await admin.agentToken(owner)
    for (const path of [DIRECT_PROBE_PATH, ENGINE_PROBE_PATH]) {
      await Gateway.probe({
        baseUrl: gateway.url,
        path,
        bearer: ownerBearer,
        device: null,
        timeoutMs: WARM_UP_TIMEOUT_MS,
      })
    }
    const engines: Engine.Handle[] = []

    async function user(label: string): Promise<ConformanceUser> {
      const temporary: Credentials = { email: `${label}@conformance.test`, password: secret() }
      const created = await admin.createUser(temporary)
      const password = secret()
      await admin.changePassword(temporary, password)
      let cached: { readonly token: string; readonly at: number } | null = null
      return {
        id: created.id,
        email: temporary.email,
        bearer: async () => {
          if (cached && Date.now() - cached.at < BEARER_REUSE_MS) return cached.token
          const token = await admin.agentToken({ email: temporary.email, password })
          cached = { token, at: Date.now() }
          return token
        },
      }
    }

    async function engine(name: string): Promise<Engine.Handle> {
      const started = await Engine.start({
        name,
        binary: config.engineBinary,
        workDir: config.workDir,
        consoleUrl: config.consoleUrl,
        gatewayUrl: config.proxyUrl,
        logDir,
      })
      engines.push(started)
      return started
    }

    async function register(owner: ConformanceUser, activationId: string): Promise<Registration> {
      const key = await DeviceClient.generateKey()
      const bearer = await owner.bearer()
      const request = await DeviceClient.registrationRequest(key, {
        consoleUrl: config.consoleUrl,
        enrollmentId: activationId,
        bearer,
        osAccount: DeviceClient.randomOsAccount(),
        platform: platformName(),
      })
      const answer = await admin.registerUserKey(bearer, request)
      const outcome = Steps.registrationOutcome(answer.status, answer.body)
      if (outcome !== "registered") return { outcome, status: answer.status }
      const response = UserKeyProtocol.RegisterResponse.parse(answer.body)
      return {
        outcome,
        device: {
          key,
          userKeyId: response.userKeyId,
          certificate: DeviceClient.certificateHeader(response.deviceCert),
        },
      }
    }

    async function registered(owner: ConformanceUser, activationId: string): Promise<HarnessDevice> {
      const result = await register(owner, activationId)
      if (result.outcome !== "registered")
        throw new Error(`harness registration answered ${result.status} (${result.outcome})`)
      return result.device
    }

    async function directProbe(device: HarnessDevice | null, owner: ConformanceUser): Promise<GatewayVerdict> {
      return Gateway.probe({
        baseUrl: gateway.url,
        path: DIRECT_PROBE_PATH,
        bearer: await owner.bearer(),
        device: device ? { key: device.key, certificate: device.certificate } : null,
      })
    }

    async function engineProbe(target: Engine.Handle): Promise<GatewayVerdict> {
      const mark = proxy.mark()
      await target.probeGateway()
      const exchange = await proxy.nextExchange({ after: mark, pathPrefix: ENGINE_PROBE_PATH, timeoutMs: 30_000 })
      return {
        status: exchange.status,
        code: exchange.code,
        carriedCertificate: exchange.carriedCertificate,
        at: exchange.at,
      }
    }

    function engineByName(name: string): Engine.Handle {
      const found = engines.find((handle) => handle.name === name)
      if (!found) throw new Error(`engine ${name} was not started`)
      return found
    }

    function proofHeaders(
      device: HarnessDevice,
      bearer: string,
      activationId: string,
    ): Promise<Record<string, string>> {
      return DeviceClient.proofHeaders(device.key, {
        purpose: "config",
        enrollmentId: activationId,
        userKeyId: device.userKeyId,
        bearer,
      })
    }

    async function machineActivation(): Promise<EnrollmentToken.Activation> {
      const machine = (await admin.activations()).filter((activation) => activation.scope === "machine")
      if (machine.length !== 1)
        throw new Error(`expected exactly one active machine activation, found ${machine.length}`)
      const [only] = machine
      if (!only) throw new Error("no machine activation")
      return only
    }

    async function setMode(mode: EnrollmentUserKeyAdmin.EnrolledDeviceMode, options: { readonly stepUp: boolean }) {
      const body = options.stepUp
        ? { requireEnrolledDeviceMode: mode, password: owner.password }
        : { requireEnrolledDeviceMode: mode }
      return admin.admin("PUT", "/api/v1/user-key-settings", body, EnrollmentUserKeyAdmin.Settings)
    }

    async function gatewayMetric(series: string): Promise<number> {
      return Gateway.metric(await gateway.metrics(), series) ?? 0
    }

    async function stop(): Promise<void> {
      await Promise.allSettled(engines.map((handle) => handle.stop()))
      await gateway.stop()
      proxy.stop()
      faults.stop()
    }

    return {
      config,
      admin,
      identity,
      gateway,
      proxy,
      faults,
      logDir,
      user,
      engine,
      engineByName,
      proofHeaders,
      register,
      registered,
      directProbe,
      engineProbe,
      machineActivation,
      setMode,
      gatewayMetric,
      stop,
    }
  }
}
