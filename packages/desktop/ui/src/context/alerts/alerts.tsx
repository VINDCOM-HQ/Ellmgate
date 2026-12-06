import { createStore } from "solid-js/store"
import { createEffect, createMemo, onCleanup } from "solid-js"
import { useParams } from "@solidjs/router"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { tryDecodeBase64 } from "@/utils/safe-base64"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { playChime } from "@/utils/chime"
import { useHost } from "@/context/host/host-bridge"
import { useLocale } from "@/context/locale/locale"
import { usePreferences } from "@/context/preferences/preferences"
import { useEngineClient } from "../engine/engine-client"
import { useWorkspaceStore } from "../workspace/workspace-store"
import { locateById } from "../workspace/store/sorted-slot"
import { buildAlertIndex } from "./alert-index"
import { planAlert, pruneAlerts, WATCHED_EVENTS, type AlertChannel, type AlertRecord, type Reaction } from "./plan"

export type { AlertRecord } from "./plan"

const NONE: AlertRecord[] = []
const ALERT_STORE = StoreScope.app("notification")

function createAlerts() {
  const params = useParams()
  const openDirectory = createMemo(() => tryDecodeBase64(params.dir))
  const openSession = createMemo(() => params.id)
  const prefs = usePreferences()
  const { t } = useLocale()
  const host = useHost()
  const events = useEngineClient().event
  const workspaceStore = useWorkspaceStore()

  const [saved, setSaved, , ready] = createStoredState(ALERT_STORE, createStore({ list: [] as AlertRecord[] }))

  const pruneOnce = { done: false }
  createEffect(() => {
    if (!ready() || pruneOnce.done) return
    pruneOnce.done = true
    setSaved("list", (list) => pruneAlerts(list))
  })

  const index = createMemo(() => buildAlertIndex(saved.list))

  const soundFor: Record<AlertChannel, () => string> = {
    agent: () => prefs.sounds.agent(),
    errors: () => prefs.sounds.errors(),
    permissions: () => prefs.sounds.permissions(),
  }
  const notifyEnabled: Record<AlertChannel, () => boolean> = {
    agent: () => prefs.notifications.agent(),
    errors: () => prefs.notifications.errors(),
    permissions: () => prefs.notifications.permissions(),
  }

  const perform = (reaction: Reaction) => {
    const record = reaction.record
    if (record) setSaved("list", (list) => pruneAlerts([...list, record]))
    if (reaction.sound) playChime(soundFor[reaction.sound]())
    reaction.toasts.forEach((toast) => showToast(toast))
    const notify = reaction.notify
    if (notify && notifyEnabled[notify.channel]()) void host.notify(notify.title, notify.body, notify.href)
  }

  const stop = events.listen((message) => {
    const frame = message.details
    if (!WATCHED_EVENTS.has(frame.event)) return
    const directory = message.name
    const sessions = () => workspaceStore.child(directory, { bootstrap: false })[0].session
    perform(
      planAlert(
        {
          directory,
          now: Date.now(),
          t: (key) => t(key),
          isViewed: (sessionId) =>
            !!sessionId &&
            !!openSession() &&
            !!openDirectory() &&
            openDirectory() === directory &&
            sessionId === openSession(),
          findSession: (sessionId) => {
            const list = sessions()
            const hit = locateById(list, sessionId)
            return hit.found ? list[hit.index] : undefined
          },
        },
        frame,
      ),
    )
  })
  onCleanup(stop)

  const view = (field: "session" | "project", markKey: "session" | "directory") => ({
    all: (key: string) => index()[field].all.get(key) ?? NONE,
    unseen: (key: string) => index()[field].unseen.get(key) ?? NONE,
    unseenCount: (key: string) => index()[field].unseenCount.get(key) ?? 0,
    unseenHasError: (key: string) => index()[field].unseenHasError.get(key) ?? false,
    markViewed: (key: string) => setSaved("list", (entry) => entry[markKey] === key, "viewed", true),
  })

  return {
    ready,
    session: view("session", "session"),
    project: view("project", "directory"),
  }
}

const alertsContext = defineScopedContext({ label: "Alerts", build: createAlerts })

export const useAlerts = alertsContext.use
export const AlertsProvider = alertsContext.Provider
