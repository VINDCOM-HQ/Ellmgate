import { createResource, createSignal, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Tabs } from "@ellmgate-ai/ui/controls/tabs"
import { Chip } from "@ellmgate-ai/ui/feedback/chip"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useLocale } from "@/context/locale/locale"
import { useSessionExportClient } from "./use-session-export-client"
import { FailureMessage } from "./dialog-share-session"
import type { SessionExportFailure } from "./client"
import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import { canRevokeExport, markRevoked, ownerLabel, sortExports, type ExportScope } from "./list-state"
import { failureMessageKey } from "./share-state"

export function DialogSharedSessions(props: { directory: string }) {
  const i18n = useLocale()
  const [scope, setScope] = createSignal<ExportScope>("shared")

  return (
    <Dialog title={i18n.t("sharing.shared.title")} size="lg">
      <div class="flex flex-col gap-3 p-6 pt-2 w-full">
        <Tabs value={scope()} onChange={(value: string) => setScope(value === "mine" ? "mine" : "shared")}>
          <Tabs.List>
            <Tabs.Trigger value="shared">{i18n.t("sharing.shared.tab.shared")}</Tabs.Trigger>
            <Tabs.Trigger value="mine">{i18n.t("sharing.shared.tab.mine")}</Tabs.Trigger>
          </Tabs.List>
        </Tabs>
        <Show when={scope() === "shared"}>
          <ExportListView scope="shared" directory={props.directory} />
        </Show>
        <Show when={scope() === "mine"}>
          <ExportListView scope="mine" directory={props.directory} />
        </Show>
      </div>
    </Dialog>
  )
}

function ExportListView(props: { scope: ExportScope; directory: string }) {
  const i18n = useLocale()
  const client = useSessionExportClient(() => props.directory)
  const [busy, setBusy] = createStore<Record<string, "revoke" | undefined>>({})
  const [failure, setFailure] = createSignal<SessionExportFailure | undefined>()

  const [list, { mutate, refetch }] = createResource(
    () => props.scope,
    async (scope) => {
      const result = await client().list(scope)
      if (!result.ok) {
        setFailure(result)
        return []
      }
      setFailure(undefined)
      return sortExports(result.data.data)
    },
  )

  async function revokeExport(summary: SessionExportApi.Summary) {
    if (busy[summary.id]) return
    setBusy(summary.id, "revoke")
    const result = await client().revoke(summary.id)
    setBusy(summary.id, undefined)
    if (!result.ok) {
      showToast({ title: i18n.t(failureMessageKey(result)), tone: "error" })
      return
    }
    mutate((current) => markRevoked(current ?? [], summary.id, result.data.revokedAt))
    showToast({ title: i18n.t("sharing.toast.revoked"), tone: "success" })
  }

  const emptyText = () =>
    props.scope === "shared" ? i18n.t("sharing.shared.empty.shared") : i18n.t("sharing.shared.empty.mine")

  return (
    <div class="flex flex-col gap-2">
      <div class="flex justify-end">
        <Button look="quiet" size="sm" type="button" disabled={list.loading} onClick={() => void refetch()}>
          {i18n.t("sharing.action.refresh")}
        </Button>
      </div>
      <FailureMessage failure={failure()} />
      <Show
        when={!list.loading}
        fallback={<span class="type-body-sm text-muted-foreground">{i18n.t("sharing.shared.loading")}</span>}
      >
        <Show
          when={(list() ?? []).length > 0}
          fallback={<span class="type-body-sm text-muted-foreground">{emptyText()}</span>}
        >
          <ul class="flex flex-col gap-2 max-h-[60vh] overflow-y-auto">
            <For each={list()}>
              {(summary) => (
                <li class="flex flex-col gap-2 rounded-md border border-border bg-raised p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div class="flex min-w-0 flex-col gap-1">
                    <span class="type-label text-foreground truncate">{summary.title}</span>
                    <div class="flex flex-wrap items-center gap-1.5 type-body-sm text-muted-foreground">
                      <Chip>{i18n.t(`sharing.purpose.${summary.purpose}`)}</Chip>
                      <Chip>{i18n.t(`sharing.status.${summary.status}`)}</Chip>
                      <Show when={ownerLabel(summary)}>
                        {(owner) => <span>{i18n.t("sharing.shared.owner", { owner: owner() })}</span>}
                      </Show>
                      <span>
                        {i18n.t("sharing.shared.expires", {
                          date: new Date(summary.expiresAt).toLocaleDateString(),
                        })}
                      </span>
                    </div>
                  </div>
                  <div class="flex shrink-0 gap-2">
                    <Show when={canRevokeExport(summary)}>
                      <Button
                        look="outlined"
                        size="sm"
                        type="button"
                        disabled={!!busy[summary.id]}
                        onClick={() => void revokeExport(summary)}
                      >
                        {busy[summary.id] === "revoke"
                          ? i18n.t("sharing.action.revoking")
                          : i18n.t("sharing.action.revoke")}
                      </Button>
                    </Show>
                  </div>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </div>
  )
}
