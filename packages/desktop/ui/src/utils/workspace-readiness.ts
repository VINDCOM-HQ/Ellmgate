type Readiness = { status: "pending" } | { status: "ready" } | { status: "failed"; message: string }

type Outcome = Exclude<Readiness, { status: "pending" }>

type Waiter = { promise: Promise<Readiness>; resolve: (outcome: Readiness) => void }

const normalise = (directory: string) => directory.replace(/[\/]+$/, "")

const known = new Map<string, Readiness>()
const waiters = new Map<string, Waiter>()

const isSettled = (entry: Readiness | undefined): entry is Outcome => !!entry && entry.status !== "pending"

function waiterFor(key: string): Waiter {
  const existing = waiters.get(key)
  if (existing) return existing
  const handle: { resolve: (outcome: Readiness) => void } = { resolve: () => undefined }
  const promise = new Promise<Readiness>((resolve) => {
    handle.resolve = resolve
  })
  const waiter = { promise, resolve: (outcome: Readiness) => handle.resolve(outcome) }
  waiters.set(key, waiter)
  return waiter
}

function record(directory: string, outcome: Outcome) {
  const key = normalise(directory)
  known.set(key, outcome)
  const waiter = waiters.get(key)
  if (!waiter) return
  waiters.delete(key)
  waiter.resolve(outcome)
}

function markPending(directory: string) {
  const key = normalise(directory)
  if (isSettled(known.get(key))) return
  known.set(key, { status: "pending" })
}

function whenSettled(directory: string): Promise<Readiness> {
  const key = normalise(directory)
  const entry = known.get(key)
  return isSettled(entry) ? Promise.resolve(entry) : waiterFor(key).promise
}

export const WorkspaceReadiness = {
  lookup: (directory: string) => known.get(normalise(directory)),
  markPending,
  markReady: (directory: string) => record(directory, { status: "ready" }),
  markFailed: (directory: string, message: string) => record(directory, { status: "failed", message }),
  whenSettled,
}
