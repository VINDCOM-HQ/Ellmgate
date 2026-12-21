import fs from "node:fs/promises"
import path from "node:path"
import { CLIENT_HEADER, clientHeaderValue, connectEngine, type EngineApi } from "@ellmgate-ai/sdk"
import {
  readServeCredential,
  serveCredentialAuthorization,
  serveCredentialStateDirectories,
} from "@ellmgate-ai/sdk/serve-credential"
import {
  engineEnvironment,
  engineExecutableFromCargoMessages,
  insecureStorageProbeArgs,
  reportsIsolatedTestEngine,
  sandboxLayout,
  seedModel,
} from "./e2e-engine"
import {
  definedEnvironment,
  passthroughArgs,
  reservePorts,
  waitUntilHealthy,
  warmSnapshotStore,
  type SnapshotStorePort,
} from "./e2e-local-support"
import { fakeModelEnvironment, startFakeGateway, type FakeGateway } from "./e2e-fake-gateway"
import { initialiseTestProject } from "../e2e/support/scratch-projects"
import { ENGINE_PROXY_PREFIX } from "./vite-engine-proxy"
import { createScratchDir, removeScratchDir } from "@vindcom/platform-core/testing/scratch-dir"

const LOOPBACK = "127.0.0.1"
const HEALTH_DEADLINE_MS = 120_000
const HEALTH_INTERVAL_MS = 250
const PROBE_TIMEOUT_MS = 30_000
const TEST_ENGINE_FEATURES = "testing,insecure-test-storage"
const WARM_UP_CHECKPOINT = "e2e snapshot warm-up"
const CHECKPOINT_UNAVAILABLE = 422

const announce = (line: string) => process.stdout.write(`[e2e] ${line}\n`)

function cargoBuildArgs(repoDir: string) {
  const manifest = path.join(repoDir, "packages", "ellmgate-engine", "Cargo.toml")
  return [
    "cargo",
    "build",
    "--manifest-path",
    manifest,
    "-p",
    "ellmgate-engine",
    "--bin",
    "ellmgate-engine",
    "--features",
    TEST_ENGINE_FEATURES,
    "--message-format=json-render-diagnostics",
  ]
}

async function resolveEngineBinary(repoDir: string) {
  const prebuilt = process.env.ELLMGATE_E2E_ENGINE
  if (prebuilt) return prebuilt
  announce(`building ellmgate-engine with ${TEST_ENGINE_FEATURES}...`)
  const cargo = Bun.spawn(cargoBuildArgs(repoDir), { stdout: "pipe", stderr: "inherit" })
  const messages = await new Response(cargo.stdout).text()
  const status = await cargo.exited
  if (status !== 0) throw new Error(`cargo build of ellmgate-engine failed with code ${status}`)
  return engineExecutableFromCargoMessages(messages)
}

async function requireIsolatedTestEngine(binary: string, env: Record<string, string>) {
  const probe = Bun.spawn([binary, ...insecureStorageProbeArgs()], { env, stdout: "pipe", stderr: "pipe" })
  const watchdog = setTimeout(() => probe.kill(), PROBE_TIMEOUT_MS)
  const transcript = await Promise.all([new Response(probe.stdout).text(), new Response(probe.stderr).text()])
  await probe.exited
  clearTimeout(watchdog)
  if (reportsIsolatedTestEngine(transcript.join(""))) return
  throw new Error(
    `Refusing to start ${binary} without isolated machine policy and test storage. Rebuild with --features ${TEST_ENGINE_FEATURES}.`,
  )
}

function snapshotStorePort(client: EngineApi, sessionId: string): SnapshotStorePort {
  return {
    firstMessageId: async () => (await client.listMessages({ sessionId, limit: 1 })).data?.data[0]?.id,
    createCheckpoint: async (messageId) => {
      const created = await client.createCheckpoint(
        { sessionId, createCheckpointRequest: { messageId, name: WARM_UP_CHECKPOINT } },
        { throwOnError: false },
      )
      if (created.data) return created.data.data.id
      const status = created.response?.status
      if (status === CHECKPOINT_UNAVAILABLE) return undefined
      throw new Error(`the engine refused the snapshot warm-up checkpoint with status ${status ?? "unknown"}`)
    },
    deleteCheckpoint: async (checkpointId) => {
      await client.deleteCheckpoint({ sessionId, checkpointId })
    },
  }
}

async function warmProjectSnapshots(client: EngineApi, sessionId: string) {
  announce("warming the engine snapshot store with a first capture of the project...")
  const started = Date.now()
  const warmed = await warmSnapshotStore(snapshotStorePort(client, sessionId))
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  announce(warmed ? `snapshot store warm after ${seconds}s` : "the engine takes no snapshots of this project")
}

async function seedProject(baseUrl: string, projectDir: string, authorization: string) {
  const headers = { Authorization: authorization }
  const client = connectEngine({ baseUrl, workspace: projectDir, headers, throwOnError: true })
  const title = process.env.ELLMGATE_E2E_SESSION_TITLE ?? "E2E Session"
  const created = await client.createSession({ createSessionRequest: { title } })
  const session = created.data?.data
  if (!session) throw new Error("the engine did not return the seeded session")
  await client.startTurn({
    sessionId: session.id,
    sendMessageRequest: {
      noReply: true,
      agent: "build",
      model: seedModel(process.env.ELLMGATE_E2E_MODEL ?? "openai/gpt-5-nano"),
      blocks: [{ type: "text", text: process.env.ELLMGATE_E2E_MESSAGE ?? "Seeded for UI e2e" }],
    },
  })
  await warmProjectSnapshots(client, session.id)
  const workspace = (await client.getCurrentWorkspace()).data?.data
  if (!workspace) throw new Error("the engine did not return the current workspace")
  await client.updateWorkspace({ workspaceId: workspace.id, updateWorkspaceRequest: { name: "E2E Project" } })
}

type Plan = {
  appDir: string
  repoDir: string
  projectDir: string
  serverPort: number
  webPort: number
  serverUrl: string
}

function planRun(sandboxRoot: string): Plan {
  const appDir = process.cwd()
  const [serverPort, webPort] = reservePorts(2)
  return {
    appDir,
    repoDir: path.resolve(appDir, "../../.."),
    projectDir: path.join(sandboxRoot, "project"),
    serverPort,
    webPort,
    serverUrl: `http://${LOOPBACK}:${serverPort}`,
  }
}

function playwrightEnvironment(plan: Plan, sandbox: { path: string; token: string }) {
  return {
    ...definedEnvironment(process.env),
    ELLMGATE_E2E_PROJECT_DIR: plan.projectDir,
    ELLMGATE_E2E_SANDBOX_DIR: sandbox.path,
    ELLMGATE_E2E_SANDBOX_TOKEN: sandbox.token,
    PLAYWRIGHT_SERVER_HOST: LOOPBACK,
    PLAYWRIGHT_SERVER_PORT: String(plan.serverPort),
    VITE_ELLMGATE_SERVER_HOST: LOOPBACK,
    VITE_ELLMGATE_SERVER_PORT: String(plan.serverPort),
    PLAYWRIGHT_PORT: String(plan.webPort),
    PLAYWRIGHT_ENGINE_PROXY_PREFIX: ENGINE_PROXY_PREFIX,
  }
}

async function waitForCredential(serverUrl: string, engineEnv: Record<string, string>): Promise<string> {
  const directories = serveCredentialStateDirectories(engineEnv, engineEnv.ELLMGATE_TEST_HOME)
  for (let attempt = 0; attempt < 100; attempt++) {
    const credential = readServeCredential(serverUrl, directories)
    if (credential) return serveCredentialAuthorization(credential)
    await Bun.sleep(HEALTH_INTERVAL_MS)
  }
  throw new Error("the engine did not write its serve credential")
}

async function runSuite(
  plan: Plan,
  engine: Bun.Subprocess,
  env: Record<string, string>,
  engineEnv: Record<string, string>,
) {
  const authorization = await waitForCredential(plan.serverUrl, engineEnv)
  await waitUntilHealthy({
    url: `${plan.serverUrl}/api/v1/system/health`,
    fetcher: (url) => fetch(url, { headers: { [CLIENT_HEADER]: clientHeaderValue(), Authorization: authorization } }),
    deadlineMs: HEALTH_DEADLINE_MS,
    intervalMs: HEALTH_INTERVAL_MS,
    exitCode: () => engine.exitCode,
  })
  announce("health check passed, seeding through the engine API")
  await seedProject(plan.serverUrl, plan.projectDir, authorization)
  announce(`starting playwright (webPort=${plan.webPort})...`)
  const playwright = Bun.spawn(["bun", "test:e2e", ...passthroughArgs(process.argv)], {
    cwd: plan.appDir,
    env: { ...env, ELLMGATE_E2E_ENGINE_AUTHORIZATION: authorization },
    stdout: "inherit",
    stderr: "inherit",
  })
  return await playwright.exited
}

async function main(): Promise<number> {
  const sandbox = await createScratchDir("ellmgate-e2e")
  let gateway: FakeGateway | undefined
  let engine: Bun.Subprocess | undefined
  try {
    const plan = planRun(sandbox.path)
    await Promise.all(Object.values(sandboxLayout(sandbox.path)).map((dir) => fs.mkdir(dir, { recursive: true })))
    const desktopPackage = path.join(plan.projectDir, "packages", "desktop")
    await fs.mkdir(desktopPackage, { recursive: true })
    await Promise.all(
      [plan.projectDir, desktopPackage].map((directory) =>
        fs.writeFile(path.join(directory, "package.json"), '{"private":true}\n'),
      ),
    )
    await initialiseTestProject(plan.projectDir)
    gateway = startFakeGateway(LOOPBACK)
    announce(`scripted fake model gateway on ${gateway.url}`)
    const engineEnv = {
      ...engineEnvironment(sandbox.path, plan.projectDir, process.env),
      ...fakeModelEnvironment(gateway),
      ELLMGATE_ALLOWED_ORIGINS: `http://${LOOPBACK}:${plan.webPort}`,
    }
    const binary = await resolveEngineBinary(plan.repoDir)
    await requireIsolatedTestEngine(binary, engineEnv)
    engine = Bun.spawn([binary, "serve", "--hostname", LOOPBACK, "--port", String(plan.serverPort)], {
      cwd: plan.projectDir,
      env: engineEnv,
      stdout: "inherit",
      stderr: "inherit",
    })
    announce(`ellmgate-engine starting on ${plan.serverUrl} (sandbox ${sandbox.path})`)
    return await runSuite(plan, engine, playwrightEnvironment(plan, sandbox), engineEnv)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`)
    return 1
  } finally {
    engine?.kill()
    await engine?.exited
    gateway?.stop()
    await removeScratchDir(sandbox)
  }
}

process.exit(await main())
