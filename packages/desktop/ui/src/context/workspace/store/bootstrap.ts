import type { ApprovalRequest, EngineApi, McpServerState, QuestionPrompt } from "@ellmgate-ai/sdk"
import { batch } from "solid-js"
import { reconcile, type SetStoreFunction, type Store } from "solid-js/store"
import { withBackoff } from "@ellmgate-ai/util/backoff"
import { requestErrorMessage } from "@ellmgate-ai/util/request-error"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { withoutDeprecatedModels } from "./utils"
import { groupBySession, staleSessionKeys, summariseFailures, visibleProjects } from "./grouping"
import type { GlobalState, State, VcsCache } from "./types"
import { listAllWorkspaces } from "./workspace-pages"

type Client = EngineApi
type Task = () => Promise<unknown>

const RECOVERABLE_PAGE_LIMIT = 200

type GlobalBootstrapInput = {
  globalSDK: Client
  connectErrorTitle: string
  connectErrorDescription: string
  requestFailedTitle: string
  unknownErrorText: string
  setGlobalStore: SetStoreFunction<GlobalState>
}

type DirectoryBootstrapInput = {
  directory: string
  sdk: Client
  store: Store<State>
  setStore: SetStoreFunction<State>
  vcsCache: VcsCache
  loadSessions: (directory: string) => Promise<void> | void
  loadFailedTitle: string
  unknownErrorText: string
}

export function mcpByServer(list: readonly McpServerState[]) {
  return Object.fromEntries(list.map((server) => [server.serverName, server]))
}

async function isServerHealthy(client: Client) {
  const health = await client.getSystemHealth().then(
    (response) => response.data,
    () => undefined,
  )
  return health?.data.status === "ok"
}

function globalTasks(input: GlobalBootstrapInput): Task[] {
  const client = input.globalSDK
  const set = input.setGlobalStore
  return [
    () => client.getWorkspacePaths().then((r) => r.data && set("path", reconcile(r.data.data))),
    () => client.getEffectiveSettings().then((r) => set("config", reconcile(r.data?.data))),
    () =>
      client.listProviders().then((r) => r.data && set("provider", reconcile(withoutDeprecatedModels(r.data.data)))),
    () => listAllWorkspaces(client).then((workspaces) => set("project", reconcile(visibleProjects(workspaces)))),
  ]
}

export async function bootstrapGlobal(input: GlobalBootstrapInput) {
  if (!(await isServerHealthy(input.globalSDK))) {
    showToast({ tone: "error", title: input.connectErrorTitle, description: input.connectErrorDescription })
    input.setGlobalStore("ready", true)
    return
  }
  const outcomes = await Promise.allSettled(globalTasks(input).map((task) => withBackoff(task)))
  const failures = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))
  const description = summariseFailures(failures, input.unknownErrorText)
  if (description) showToast({ tone: "error", title: input.requestFailedTitle, description })
  input.setGlobalStore("ready", true)
}

function blockingTasks(input: DirectoryBootstrapInput): Task[] {
  const { sdk, setStore } = input
  return [
    () =>
      sdk.listProviders().then((r) => r.data && setStore("provider", reconcile(withoutDeprecatedModels(r.data.data)))),
    async () => {
      const result = await sdk.getCurrentWorkspace({ throwOnError: false })
      if (result.data || result.response?.status === 404) {
        setStore("project", result.data?.data.id ?? "")
        return
      }
      throw result.error ?? new Error("Workspace metadata could not be loaded")
    },
    () => sdk.listAgentProfiles().then((r) => setStore("agent", reconcile(r.data?.data ?? []))),
    () => sdk.getEffectiveSettings().then((r) => setStore("config", reconcile(r.data?.data))),
  ]
}

function applyApprovals(input: DirectoryBootstrapInput, list: ApprovalRequest[]) {
  const grouped = groupBySession(list)
  batch(() => {
    staleSessionKeys(input.store.permission, grouped).forEach((id) => input.setStore("permission", id, []))
    Object.entries(grouped).forEach(([id, rows]) => input.setStore("permission", id, reconcile(rows, { key: "id" })))
  })
}

function applyQuestions(input: DirectoryBootstrapInput, list: QuestionPrompt[]) {
  const grouped = groupBySession(list)
  batch(() => {
    staleSessionKeys(input.store.question, grouped).forEach((id) => input.setStore("question", id, []))
    Object.entries(grouped).forEach(([id, rows]) => input.setStore("question", id, reconcile(rows, { key: "id" })))
  })
}

function syncVcs(input: DirectoryBootstrapInput) {
  return input.sdk.getWorkspaceVcs().then((r) => {
    const next = r.data?.data ?? input.store.repo
    input.setStore("repo", next)
    if (next?.branch) input.vcsCache.setStore("value", next)
  })
}

function activityBySession(input: DirectoryBootstrapInput) {
  return input.sdk.listSessionActivity().then((r) => {
    const rows = r.data?.data ?? []
    input.setStore("session_status", reconcile(Object.fromEntries(rows.map((row) => [row.sessionId, row]))))
  })
}

function finishFull(input: DirectoryBootstrapInput) {
  const { sdk, setStore } = input
  void Promise.all([
    sdk.getWorkspacePaths().then((r) => r.data && setStore("path", reconcile(r.data.data))),
    sdk.listSlashCommands().then((r) => setStore("command", reconcile(r.data?.data ?? []))),
    activityBySession(input),
    sdk
      .listSessions({ recoverable: true, limit: RECOVERABLE_PAGE_LIMIT })
      .then((r) => setStore("recoverable", reconcile((r.data?.data ?? []).map((session) => session.id)))),
    input.loadSessions(input.directory),
    sdk.listMcpServers().then((r) => setStore("mcp", reconcile(mcpByServer(r.data?.data ?? [])))),
    syncVcs(input),
    sdk.listApprovalRequests().then((r) => applyApprovals(input, r.data?.data ?? [])),
    sdk.listQuestions().then((r) => applyQuestions(input, r.data?.data ?? [])),
  ]).then(() => setStore("status", "complete"))
}

export async function bootstrapDirectory(input: DirectoryBootstrapInput) {
  const outcome = await Promise.all(blockingTasks(input).map((task) => withBackoff(task))).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  if (!outcome.ok) {
    console.error("Failed to bootstrap instance", outcome.error)
    showToast({
      tone: "error",
      title: input.loadFailedTitle,
      description: requestErrorMessage(outcome.error, input.unknownErrorText),
    })
    input.setStore("status", "partial")
    return
  }
  if (input.store.status !== "complete") input.setStore("status", "partial")
  finishFull(input)
}
