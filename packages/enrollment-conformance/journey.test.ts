import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { join } from "node:path"
import { Artefact } from "./harness/artefact"
import { Conformance } from "./harness/context"
import { Engine } from "./harness/engine"
import { Machine } from "./harness/machine"
import { Snapshot } from "./harness/snapshot"
import { Steps, type PropagationRun, type RefusalTiming } from "./harness/steps"
import { Timing } from "./harness/timing"
import { World, type ConformanceUser, type HarnessDevice } from "./harness/world"

const MINUTE = 60_000
const PROPAGATION_TIMEOUT_MS = 2 * MINUTE
const NOTICE_TIMEOUT_MS = 3 * MINUTE
const REGISTRATIONS_PER_USER = 8
const gate = Conformance.gate(process.env)

const state: {
  world?: World
  journeyUser?: ConformanceUser
  activationId?: string
  engineC?: Engine.Handle
  witness?: HarnessDevice
  userKeyRevocation?: RefusalTiming
  machineRevocation?: RefusalTiming
  runs?: readonly PropagationRun[]
  failedPoll?: Parameters<typeof Artefact.propagationReport>[0]["failedPoll"]
  revokedDevice?: { readonly device: HarnessDevice; readonly owner: ConformanceUser }
} = {}

function world(): World {
  if (!state.world) throw new Error("the conformance world did not start")
  return state.world
}

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`an earlier step did not produce ${what}`)
  return value
}

async function userKeyState(engine: Engine.Handle): Promise<string> {
  return (await engine.status()).userKey?.state ?? "none"
}

async function waitForUserKey(engine: Engine.Handle, expected: string): Promise<void> {
  await Steps.awaitState(
    async () => {
      const current = await userKeyState(engine)
      if (current !== expected) await engine.probeGateway()
      return current
    },
    (current) => current === expected,
    { what: `engine ${engine.name} user key state ${expected}`, intervalMs: 2000, timeoutMs: NOTICE_TIMEOUT_MS },
  )
}

async function signInAndRegister(engine: Engine.Handle, user: ConformanceUser): Promise<void> {
  const signIn = await engine.signIn(await user.bearer())
  expect(signIn.status).toBe(200)
}

describe.skipIf(gate === "skip")("enrolment conformance journey 8.23", () => {
  beforeAll(async () => {
    state.world = await World.create(Conformance.config(process.env))
    state.journeyUser = await world().user("journey")
  }, 10 * MINUTE)

  afterAll(async () => {
    const current = state.world
    if (!current) return
    Artefact.write(current.config.artifactDir, "gateway-exchanges", current.proxy.exchanges())
    Artefact.write(current.config.artifactDir, "feed-polls", current.faults.feedPolls())
    await current.stop()
  }, 2 * MINUTE)

  describe("user enrolment lifecycle through the engine API", () => {
    let engine: Engine.Handle | undefined

    const link = async (label: string): Promise<string> =>
      (await world().admin.createToken({ tokenClass: "link", label })).enrollmentLink

    it(
      "refuses a deployment fingerprint the user did not confirm and writes nothing",
      async () => {
        engine = await world().engine("phase-b")
        const prepared = await engine.prepare(await link("phase-b-mismatch"))
        expect(prepared.status).toBe(201)
        const body = Engine.dataOf(prepared) as {
          flowId: string
          enrollment: { state: string; deploymentFingerprint: string }
        }
        expect(body.enrollment.state).toBe("pending")
        expect(body.enrollment.deploymentFingerprint).toBe(world().identity.deploymentFingerprint)
        const refused = await engine.confirm(body.flowId, "f".repeat(32))
        expect(refused.status).toBeGreaterThanOrEqual(400)
        expect(Engine.refusalCode(refused)).toBe("fingerprint_mismatch")
        expect((await engine.status()).state).toBe("unenrolled")
      },
      2 * MINUTE,
    )

    it(
      "enrols after the fingerprint is confirmed, then unenrols and re-enrols with a new activation",
      async () => {
        const current = need(engine, "the enrolled engine")
        const enrol = async (label: string): Promise<string> => {
          const prepared = await current.prepare(await link(label))
          const body = Engine.dataOf(prepared) as { flowId: string; enrollment: { deploymentFingerprint: string } }
          const confirmed = await current.confirm(body.flowId, body.enrollment.deploymentFingerprint)
          expect(confirmed.status).toBe(200)
          const status = await current.status()
          expect(status).toMatchObject({ state: "enrolled", source: "user" })
          return need(status.enrollmentId, "an enrolment id")
        }
        const first = await enrol("phase-b-first")
        expect((await current.unenrol()).status).toBe(200)
        expect((await current.status()).state).toBe("unenrolled")
        const second = await enrol("phase-b-second")
        expect(second).not.toBe(first)
      },
      3 * MINUTE,
    )

    it(
      "learns of an admin revocation with a signed notice and can still unenrol",
      async () => {
        const current = need(engine, "the enrolled engine")
        const enrollmentId = need((await current.status()).enrollmentId, "the user enrolment")
        await world().admin.revokeActivation(enrollmentId)
        const user = need(state.journeyUser, "the journey user")
        await Steps.awaitState(
          async () => {
            await current.signIn(await user.bearer())
            return (await current.status()).state
          },
          (value) => value === "revoked",
          { what: "the revocation notice", intervalMs: 3000, timeoutMs: NOTICE_TIMEOUT_MS },
        )
        expect((await current.signIn(await user.bearer())).status).toBeGreaterThanOrEqual(400)
        expect((await current.unenrol()).status).toBe(200)
        expect((await current.status()).state).toBe("unenrolled")
        Artefact.write(
          world().config.artifactDir,
          "phase-b-snapshot",
          Snapshot.capture([{ label: "profile", path: current.root, documents: false }]),
        )
        await current.stop()
      },
      5 * MINUTE,
    )
  })

  describe("machine enrolment, per-user keys and revocation", () => {
    it(
      "1. enrols the machine (MAK on Windows, asserted on Linux)",
      async () => {
        Machine.assertEphemeral(process.env)
        const { config, admin, identity } = world()
        await Machine.installPolicy({
          mode: config.machineMode,
          workDir: config.workDir,
          policy: Machine.policyDocument(identity, config.consoleUrl),
        })
        const token = await admin.createToken({
          tokenClass: "bulk",
          label: "conformance machine",
          maxActivations: 1,
          expiresInHours: 1,
          hourlyCap: 1,
          makRequirement: process.platform === "win32" ? "required" : "optional",
        })
        const tokenFile = await Machine.writeTokenFile({
          mode: config.machineMode,
          workDir: config.workDir,
          token: token.token,
        })
        const cliRoot = Machine.cliRoot(config.machineMode, config.workDir)
        await Machine.prepareCliRoot(config.machineMode, cliRoot)
        const env = Machine.cliEnvironment(cliRoot, process.platform)
        const requireMak = process.platform === "win32"
        const enrolled = await Machine.runCli(
          Machine.enrolCommand({ mode: config.machineMode, binary: config.engineBinary, tokenFile, requireMak, env }),
          env,
        )
        expect(enrolled.code).toBe(0)
        expect(enrolled.json?.state).toBe("enrolled")
        expect(Machine.expectedAttestation(process.platform)).toContain(String(enrolled.json?.attestation))
        const status = await Machine.runCli(
          Machine.statusCommand({ mode: config.machineMode, binary: config.engineBinary, env }),
          env,
        )
        const machine = (status.json?.machine ?? {}) as {
          deviceKey?: string
          attestation?: { state?: string }
          userKeys?: string
        }
        expect(machine.deviceKey).toBe("present")
        expect(machine.userKeys).toBe("present")
        expect(machine.attestation?.state).toBe(process.platform === "win32" ? "registered" : "unsupported")
        const activation = await world().machineActivation()
        expect(activation.makProtection === null).toBe(process.platform !== "win32")
        state.activationId = activation.id
      },
      5 * MINUTE,
    )

    it(
      "2. signs in, registers a user key, bootstraps with proof and the gateway admits the device certificate",
      async () => {
        const user = need(state.journeyUser, "the journey user")
        const activationId = need(state.activationId, "the machine activation")
        const engineA = await world().engine("user-a")
        await signInAndRegister(engineA, user)
        await waitForUserKey(engineA, "active")
        expect((await engineA.status()).userKey?.binding).toBe(Machine.expectedBinding(process.platform))
        await signInAndRegister(engineA, user)
        const seen = await Steps.awaitState(
          async () =>
            (await world().admin.userKeys(activationId)).keys.find(
              (key) => key.userId === user.id && key.status === "active",
            ),
          (key) => key !== undefined && key.lastSeenAt !== null,
          { what: "the engine's user-key proof at the console", intervalMs: 2000, timeoutMs: 2 * MINUTE },
        )
        expect(seen?.binding).toBe(Machine.expectedBinding(process.platform))
        expect(Steps.admitted(await world().engineProbe(engineA), { requireCertificate: true })).toBe(true)
        state.witness = await world().registered(user, activationId)
        expect(Steps.admitted(await world().directProbe(state.witness, user), { requireCertificate: true })).toBe(true)
      },
      5 * MINUTE,
    )

    it(
      "3. an admin revocation with a block reaches the gateway as 403 device_revoked within 60 s",
      async () => {
        const user = need(state.journeyUser, "the journey user")
        const activationId = need(state.activationId, "the machine activation")
        const witness = need(state.witness, "the witness key")
        const engineKey = (await world().admin.userKeys(activationId)).keys.find(
          (key) => key.userId === user.id && key.status === "active" && key.id !== witness.userKeyId,
        )
        const timing = await Steps.timeRefusal({
          revoke: async () => {
            await world().admin.revokeUserKey(witness.userKeyId, false)
            const revoked = await world().admin.revokeUserKey(need(engineKey, "the engine's user key").id, true)
            expect(revoked.blocked).toBe(true)
          },
          probe: () => world().directProbe(witness, user),
          expectCode: "device_revoked",
          intervalMs: 1000,
          timeoutMs: PROPAGATION_TIMEOUT_MS,
        })
        expect(timing.seconds).toBeLessThanOrEqual(Timing.MAX_PROPAGATION_SECONDS)
        state.userKeyRevocation = timing
      },
      5 * MINUTE,
    )

    it(
      "4. the engine receives the v2 user-key notice and stops presenting the key",
      async () => {
        const engineA = world().engineByName("user-a")
        await waitForUserKey(engineA, "blocked")
        const verdict = await world().engineProbe(engineA)
        expect(verdict.carriedCertificate).toBe(false)
      },
      5 * MINUTE,
    )

    it(
      "5. re-registration is refused with user_key_blocked until the admin clears the block",
      async () => {
        const user = need(state.journeyUser, "the journey user")
        const activationId = need(state.activationId, "the machine activation")
        expect((await world().register(user, activationId)).outcome).toBe("blocked")
        const engineB = await world().engine("user-b")
        await signInAndRegister(engineB, user)
        await waitForUserKey(engineB, "blocked")
        expect((await world().admin.clearBlock(activationId, user.id)).cleared).toBe(true)
        const engineC = await world().engine("user-c")
        await signInAndRegister(engineC, user)
        await waitForUserKey(engineC, "active")
        expect(Steps.admitted(await world().engineProbe(engineC), { requireCertificate: true })).toBe(true)
        state.engineC = engineC
        await Promise.allSettled([world().engineByName("user-a").stop(), engineB.stop()])
      },
      8 * MINUTE,
    )
  })

  describe("negative rows", () => {
    it(
      "a proof-less old engine is still admitted while Require enrolled device is off (documented known gap)",
      async () => {
        const user = need(state.journeyUser, "the journey user")
        const verdict = await world().directProbe(null, user)
        expect(verdict.code).toBeNull()
        expect(Steps.admitted(verdict)).toBe(true)
        expect((await world().admin.agentConfig(await user.bearer(), {})).status).toBe(200)
      },
      2 * MINUTE,
    )

    it(
      "a bearer that fails verification never revokes the key it is presented with",
      async () => {
        const activationId = need(state.activationId, "the machine activation")
        const user = await world().user("negative")
        const device = await world().registered(user, activationId)
        const bearer = await user.bearer()
        const valid = await world().admin.agentConfig(bearer, await world().proofHeaders(device, bearer, activationId))
        expect(valid.status).toBe(200)
        const forged = `${bearer.slice(0, -4)}${bearer.endsWith("AAAA") ? "BBBB" : "AAAA"}`
        const refused = await world().admin.agentConfig(
          forged,
          await world().proofHeaders(device, forged, activationId),
        )
        expect(refused.status).toBe(401)
        const key = (await world().admin.userKeys(activationId)).keys.find((entry) => entry.id === device.userKeyId)
        expect(key?.status).toBe("active")
      },
      2 * MINUTE,
    )
  })

  describe("revocation propagation at the real poll interval", () => {
    it(
      `measures user-key revocations until the gateway refuses (max <= ${Timing.MAX_PROPAGATION_SECONDS} s)`,
      async () => {
        const activationId = need(state.activationId, "the machine activation")
        const runs = world().config.runs
        const pool: ConformanceUser[] = []
        for (let index = 0; index < Math.ceil(runs / REGISTRATIONS_PER_USER); index++)
          pool.push(await world().user(`propagation-${index}`))
        const report = await Steps.propagationRuns({
          count: runs,
          phaseDelayMs: () => Steps.phaseDelayMs(Math.random, Timing.POLL_INTERVAL_SECONDS),
          runOnce: async (index) => {
            const owner = need(pool[Math.floor(index / REGISTRATIONS_PER_USER)], "a propagation user")
            const device = await world().registered(owner, activationId)
            expect(Steps.admitted(await world().directProbe(device, owner), { requireCertificate: true })).toBe(true)
            const timing = await Steps.timeRefusal({
              revoke: async () => {
                await world().admin.revokeUserKey(device.userKeyId, false)
              },
              probe: () => world().directProbe(device, owner),
              expectCode: "device_revoked",
              intervalMs: 1000,
              timeoutMs: PROPAGATION_TIMEOUT_MS,
            })
            state.revokedDevice = { device, owner }
            return timing
          },
        })
        state.runs = report.runs
        expect(Timing.withinBound(report.summary)).toBe(true)
      },
      60 * MINUTE,
    )

    it(
      "documents one revocation whose first feed poll fails (bound not asserted)",
      async () => {
        const activationId = need(state.activationId, "the machine activation")
        const owner = await world().user("failed-poll")
        const device = await world().registered(owner, activationId)
        const since = Date.now()
        const timing = await Steps.timeRefusal({
          revoke: async () => {
            world().faults.failFeedPolls(1)
            await world().admin.revokeUserKey(device.userKeyId, false)
          },
          probe: () => world().directProbe(device, owner),
          expectCode: "device_revoked",
          intervalMs: 1000,
          timeoutMs: 4 * MINUTE,
        })
        const polls = world()
          .faults.feedPolls()
          .filter((poll) => poll.at >= since)
        expect(polls.some((poll) => poll.outcome === "failed")).toBe(true)
        state.failedPoll = {
          injectedFailures: 1,
          seconds: timing.seconds,
          modelWorstCaseSeconds: Timing.worstCaseWithFailedPolls(1),
          feedPolls: polls.map((poll) => ({ at: new Date(poll.at).toISOString(), outcome: poll.outcome })),
        }
      },
      6 * MINUTE,
    )
  })

  describe("report mode (P4.4)", () => {
    const WOULD_REFUSE = 'gateway_device_assertion_total{outcome="would_refuse"}'

    it(
      "report admits what enforce would refuse at the gateway and the console, and counts it",
      async () => {
        const user = need(state.journeyUser, "the journey user")
        const activationId = need(state.activationId, "the machine activation")
        const before = await world().gatewayMetric(WOULD_REFUSE)
        expect((await world().setMode("report", { stepUp: false })).requireEnrolledDeviceMode).toBe("report")
        const applied = await Steps.awaitState(
          async () => {
            const verdict = await world().directProbe(null, user)
            expect(Steps.admitted(verdict)).toBe(true)
            return world().gatewayMetric(WOULD_REFUSE)
          },
          (count) => count > before,
          {
            what: "the gateway applying report mode to a proof-less request",
            intervalMs: 3000,
            timeoutMs: NOTICE_TIMEOUT_MS,
          },
        )
        const asserted = await world().registered(user, activationId)
        expect(Steps.admitted(await world().directProbe(asserted, user), { requireCertificate: true })).toBe(true)
        expect(await world().gatewayMetric(WOULD_REFUSE)).toBeGreaterThan(applied)
        expect((await world().admin.agentConfig(await user.bearer(), {})).status).toBe(200)
      },
      5 * MINUTE,
    )

    it(
      "report still refuses a revoked device",
      async () => {
        const revoked = need(state.revokedDevice, "a revoked propagation device")
        expect((await world().directProbe(revoked.device, revoked.owner)).code).toBe("device_revoked")
      },
      MINUTE,
    )

    it(
      "moving back to off needs the owner's step-up",
      async () => {
        await expect(world().setMode("off", { stepUp: false })).rejects.toThrow(/40[13]/)
        expect((await world().setMode("off", { stepUp: true })).requireEnrolledDeviceMode).toBe("off")
      },
      MINUTE,
    )
  })

  describe("machine revocation and on-disk state", () => {
    it(
      "6. revoking the machine reaches the gateway within 60 s and the engine gets the machine notice",
      async () => {
        const activationId = need(state.activationId, "the machine activation")
        const user = need(state.journeyUser, "the journey user")
        const engineC = need(state.engineC, "engine C")
        const witness = await world().registered(user, activationId)
        const timing = await Steps.timeRefusal({
          revoke: async () => {
            await world().admin.revokeActivation(activationId)
          },
          probe: () => world().directProbe(witness, user),
          expectCode: "device_revoked",
          intervalMs: 1000,
          timeoutMs: PROPAGATION_TIMEOUT_MS,
        })
        expect(timing.seconds).toBeLessThanOrEqual(Timing.MAX_PROPAGATION_SECONDS)
        state.machineRevocation = timing
        await Steps.awaitState(
          async () => {
            await engineC.probeGateway()
            return (await engineC.status()).state
          },
          (value) => value === "revoked",
          { what: "the v2 machine notice at engine C", intervalMs: 2000, timeoutMs: NOTICE_TIMEOUT_MS },
        )
      },
      8 * MINUTE,
    )

    it(
      "7. snapshots the on-disk state: a revocation keeps the machine trust documents",
      async () => {
        const engineC = need(state.engineC, "engine C")
        const captured = Snapshot.capture([
          { label: "machine", path: Machine.machineDir(process.platform), documents: true },
          { label: "profile", path: engineC.root, documents: false },
        ])
        Artefact.write(world().config.artifactDir, "on-disk-snapshot", captured)
        const names = Snapshot.names(captured, "machine")
        expect(names).toContain("enrollment-record.json")
        expect(names).toContain("machine-user-keys.json")
        if (process.platform === "win32") expect(names).toContain("machine-attestation.json")
      },
      2 * MINUTE,
    )

    it("writes the propagation artefact", () => {
      const intervals = Steps.feedPollIntervals(
        world()
          .faults.feedPolls()
          .filter((poll) => poll.outcome === "ok")
          .map((poll) => poll.at),
        { minimumSeconds: 2 },
      )
      const userKey = need(state.userKeyRevocation, "the user-key revocation timing")
      const machine = need(state.machineRevocation, "the machine revocation timing")
      const report = Artefact.propagationReport({
        platform: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux",
        schedule: world().config.schedule,
        generatedAt: new Date(),
        runs: need(state.runs, "the propagation runs"),
        failedPoll: state.failedPoll ?? null,
        feedPollIntervals: intervals,
        journey: { userKeyRevocationSeconds: userKey.seconds, machineRevocationSeconds: machine.seconds },
      })
      const path = Artefact.write(world().config.artifactDir, "revocation-propagation", report)
      expect(path).toBe(join(world().config.artifactDir, "revocation-propagation.json"))
      expect(report.withinBound).toBe(true)
    })
  })
})
