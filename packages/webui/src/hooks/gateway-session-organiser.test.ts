import { describe, expect, it } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import type { GatewayClient, GatewayFolder, GatewaySession } from "@/api/gateway-client"
import type { SessionBroadcast, SessionBroadcastHandlers, SessionBroadcastKind } from "@/utils/session-broadcast"
import { createGatewaySessionOrganiser } from "./gateway-session-organiser"

type Recorder = {
  broadcast: SessionBroadcast
  sent: SessionBroadcastKind[]
  receive(kind: SessionBroadcastKind): void
}

function recordingBroadcast(): Recorder {
  const sent: SessionBroadcastKind[] = []
  const subscribers: SessionBroadcastHandlers[] = []
  return {
    sent,
    broadcast: {
      notify: (kind) => sent.push(kind),
      listen(handlers) {
        subscribers.push(handlers)
        return () => subscribers.splice(subscribers.indexOf(handlers), 1)
      },
      close() {},
    },
    receive(kind) {
      for (const handlers of subscribers) handlers[kind]?.()
    },
  }
}

const folder: GatewayFolder = {
  id: "7f2c3a52-5d7e-4b55-9d8e-0d2b1c5a9e11",
  name: "Work",
  createdAt: "2026-11-17T01:30:00Z",
}

function fakeClient(calls: string[]): GatewayClient {
  const partial: Partial<GatewayClient> = {
    listFolders: async () => {
      calls.push("listFolders")
      return [folder]
    },
    createFolder: async () => folder,
    renameFolder: async () => folder,
    deleteFolder: async () => undefined,
  }
  return partial as GatewayClient
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function harness() {
  const calls: string[] = []
  const recorder = recordingBroadcast()
  let sessionRefetches = 0
  const [rawSessions] = createSignal<GatewaySession[]>([])
  const [selected, setSelected] = createSignal<string | null>(null)
  let dispose = () => {}
  const organiser = createRoot((d) => {
    dispose = d
    return createGatewaySessionOrganiser({
      client: fakeClient(calls),
      broadcast: recorder.broadcast,
      rawSessions,
      refetchSessions: () => {
        sessionRefetches++
      },
      selectedSessionId: selected,
      setSelectedSessionId: setSelected,
      setFlowError: () => {},
    })
  })
  return { organiser, recorder, calls, sessionRefetches: () => sessionRefetches, dispose }
}

describe("createGatewaySessionOrganiser folder broadcasts", () => {
  it("broadcasts folder.list.changed after creating and renaming a folder", async () => {
    const h = harness()
    await settle()
    await h.organiser.createFolder("Work")
    await h.organiser.renameFolder("f1", "Projects")
    expect(h.recorder.sent).toEqual(["folder.list.changed", "folder.list.changed"])
    h.dispose()
  })

  it("broadcasts both folder and session list changes after deleting a folder", async () => {
    const h = harness()
    await settle()
    await h.organiser.deleteFolder("f1")
    expect(h.recorder.sent).toEqual(["folder.list.changed", "session.list.changed"])
    h.dispose()
  })

  it("refetches folders when another view changes them", async () => {
    const h = harness()
    await settle()
    const before = h.calls.filter((c) => c === "listFolders").length
    h.recorder.receive("folder.list.changed")
    await settle()
    expect(h.calls.filter((c) => c === "listFolders").length).toBe(before + 1)
    h.dispose()
  })

  it("stops listening when its owner is disposed", async () => {
    const h = harness()
    await settle()
    h.dispose()
    const before = h.calls.length
    h.recorder.receive("folder.list.changed")
    await settle()
    expect(h.calls.length).toBe(before)
  })
})
