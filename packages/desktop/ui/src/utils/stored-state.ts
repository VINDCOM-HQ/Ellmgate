import { useHost, type Host } from "@/context/host/host-bridge"
import { makePersisted, type AsyncStorage, type SyncStorage } from "@solid-primitives/storage"
import { contentHash } from "@ellmgate-ai/util/content-hash"
import { createResource, type Accessor } from "solid-js"
import type { SetStoreFunction, Store } from "solid-js/store"
import { cloneJson, createReviser, type Reviser } from "./stored-state-merge"
import { localBackend } from "./stored-state-local"
import { hydrateAsync, hydrateSync, type AnyStorage } from "./stored-state-hydrate"

type PendingInit = Promise<string> | string | null
type StoredState<T> = [Store<T>, SetStoreFunction<T>, PendingInit, Accessor<boolean>]

type StoreTarget = {
  storage?: string
  key: string
}

type Medium = {
  readonly attach: (target: StoreTarget, revise: Reviser) => SyncStorage | AsyncStorage
  readonly forget: (target: Pick<StoreTarget, "storage" | "key">) => unknown
}

const FILES = Object.freeze({
  app: "ellmgate.global.dat",
  workspacePrefix: "ellmgate.workspace",
  workspaceHeadLength: 12,
})

function workspaceFile(directory: string): string {
  const head = directory.slice(0, FILES.workspaceHeadLength) || "workspace"
  return [FILES.workspacePrefix, head, contentHash(directory) ?? "0", "dat"].join(".")
}

function inWorkspace(directory: string, segments: readonly string[]): StoreTarget {
  return { storage: workspaceFile(directory), key: segments.join(":") }
}

export const StoreScope = Object.freeze({
  app: (key: string): StoreTarget => ({ storage: FILES.app, key }),
  workspace: (dir: string, key: string): StoreTarget => inWorkspace(dir, ["workspace", key]),
  session: (dir: string, session: string, key: string): StoreTarget => inWorkspace(dir, ["session", session, key]),
  nearest: (dir: string, session: string | undefined, key: string): StoreTarget =>
    session === undefined || session === ""
      ? inWorkspace(dir, ["workspace", key])
      : inWorkspace(dir, ["session", session, key]),
})

function browserMedium(): Medium {
  const fileFor = (storage: string | undefined): SyncStorage =>
    storage ? localBackend.namespaced(storage) : localBackend.direct()
  return {
    attach: (target, revise) => {
      const current = fileFor(target.storage)
      return {
        getItem: (key) => hydrateSync({ current, key, revise }),
        setItem: (key, value) => current.setItem(key, value),
        removeItem: (key) => current.removeItem(key),
      }
    },
    forget: (target) => fileFor(target.storage).removeItem(target.key),
  }
}

function desktopMedium(open: NonNullable<Host["storage"]>): Medium {
  return {
    attach: (target, revise) => {
      const current: AnyStorage | undefined = open(target.storage)
      return {
        getItem: (key) => hydrateAsync({ current, key, revise }),
        setItem: async (key, value) => {
          await current?.setItem(key, value)
        },
        removeItem: async (key) => {
          await current?.removeItem(key)
        },
      }
    },
    forget: (target) => open(target.storage)?.removeItem(target.key),
  }
}

function mediumFor(host: Host): Medium {
  return host.platform === "desktop" && host.storage ? desktopMedium(host.storage) : browserMedium()
}

export function forgetStoredState(target: Pick<StoreTarget, "storage" | "key">) {
  return mediumFor(useHost()).forget(target)
}

function settledFlag(init: PendingInit): Accessor<boolean> {
  const [settled] = createResource(
    () => init,
    async (pending) => {
      await pending
      return true
    },
    { initialValue: !(init instanceof Promise) },
  )
  return () => settled() === true
}

export function createStoredState<T>(
  where: string | StoreTarget,
  initial: [Store<T>, SetStoreFunction<T>],
): StoredState<T> {
  const target: StoreTarget = typeof where === "string" ? { key: where } : where
  const revise = createReviser(cloneJson(initial[0]))
  const storage = mediumFor(useHost()).attach(target, revise)
  const [value, setValue, init] = makePersisted(initial, { name: target.key, storage })
  return [value, setValue, init, settledFlag(init)]
}
