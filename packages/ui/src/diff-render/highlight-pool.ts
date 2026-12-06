import { WorkerPoolManager } from "@pierre/diffs/worker"
import highlighterWorkerUrl from "@pierre/diffs/worker/worker.js?worker&url"
import { SYNTAX_THEME } from "./syntax-theme"

export type DiffLayout = "unified" | "split"

const pools = new Map<DiffLayout, WorkerPoolManager>()

function spawnHighlighter(): Worker {
  return new Worker(highlighterWorkerUrl, { type: "module" })
}

function openPool(style: DiffLayout): WorkerPoolManager {
  const pool = new WorkerPoolManager(
    { workerFactory: spawnHighlighter, poolSize: 2 },
    { theme: SYNTAX_THEME, lineDiffType: style === "split" ? "word-alt" : "none" },
  )
  pool.initialize()
  return pool
}

export function highlightPool(style: DiffLayout = "unified"): WorkerPoolManager | undefined {
  if (typeof window === "undefined") return undefined
  const existing = pools.get(style)
  if (existing) return existing
  const created = openPool(style)
  pools.set(style, created)
  return created
}
