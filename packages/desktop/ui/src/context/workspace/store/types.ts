import type {
  AgentProfile,
  AgentSession,
  ApprovalRequest,
  EffectiveSettings,
  FileChange,
  McpServerState,
  MessageBlock,
  PlanItem,
  ProviderInfo,
  QuestionPrompt,
  SessionActivity,
  SessionMessage,
  SlashCommand,
  VcsState,
  Workspace,
  WorkspacePaths,
} from "@ellmgate-ai/sdk"
import type { SetStoreFunction, Store } from "solid-js/store"
import type { InitError } from "../../../pages/crash-screen"

type Keyed<T> = Record<string, T>

export type ProjectMeta = {
  name?: string
  icon?: { override?: string; color?: string }
  commands?: { start?: string }
}

export type Settings = EffectiveSettings | undefined

type LoadPhase = "loading" | "partial" | "complete"

type ReloadPhase = "pending" | "complete"

export type State = {
  status: LoadPhase
  agent: AgentProfile[]
  command: SlashCommand[]
  project: string
  localMeta?: ProjectMeta
  iconOverride?: string
  provider: ProviderInfo[]
  config: Settings
  path: WorkspacePaths
  session: AgentSession[]
  sessionTotal: number
  session_status: Keyed<SessionActivity>
  session_diff: Keyed<FileChange[]>
  todo: Keyed<PlanItem[]>
  permission: Keyed<ApprovalRequest[]>
  question: Keyed<QuestionPrompt[]>
  mcp: Keyed<McpServerState>
  repo?: VcsState
  limit: number
  message: Keyed<SessionMessage[]>
  block: Keyed<MessageBlock[]>
  recoverable: string[]
}

export type GlobalState = {
  ready: boolean
  error?: InitError
  path: WorkspacePaths
  project: Workspace[]
  config: Settings
  provider: ProviderInfo[]
  reload?: ReloadPhase
}

type Boxed<T> = { value: T }

export type PersistedSlot<T> = {
  store: Store<Boxed<T>>
  setStore: SetStoreFunction<Boxed<T>>
  ready(): boolean
}

export type VcsCache = PersistedSlot<VcsState | undefined>
export type MetaCache = PersistedSlot<ProjectMeta | undefined>
export type IconCache = PersistedSlot<string | undefined>

export type ChildOptions = {
  bootstrap?: boolean
}

export type DirState = {
  lastAccessAt: number
}

export type EvictPlan = {
  stores: string[]
  state: Map<string, DirState>
  pins: Set<string>
  max: number
  ttl: number
  now: number
}

export type DisposeCheck = {
  directory: string
  hasStore: boolean
  pinned: boolean
  booting: boolean
  loadingSessions: boolean
}

export type RootQuery = { rootsOnly: true; limit?: number }

export type RootLoadArgs = {
  directory: string
  limit: number
  list: (query: RootQuery) => Promise<{ data?: { data: AgentSession[] } }>
  onFallback: () => void
}

export type RootLoadResult = {
  data?: AgentSession[]
  limit: number
  limited: boolean
}

const MINUTE_MS = 60_000

export const MAX_DIR_STORES = 30
export const DIR_IDLE_TTL_MS = 20 * MINUTE_MS
export const SESSION_RECENT_WINDOW = 240 * MINUTE_MS
export const SESSION_RECENT_LIMIT = 50
