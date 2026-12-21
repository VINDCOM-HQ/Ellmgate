import { createEffect, createMemo, For, mapArray, on, Show, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { ChangeCount } from "@ellmgate-ai/ui/files/change-count"
import { Diff, PatchDiff } from "@ellmgate-ai/ui/files/diff"
import { Spinner } from "@ellmgate-ai/ui/feedback/spinner"
import { fileNameOf, parentDirOf } from "@ellmgate-ai/util/file-path"
import { useConversations } from "@/context/conversation/conversation-store"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useLocale } from "@/context/locale/locale"
import { appliedEdits, groupAppliedEdits, type AppliedEdit } from "./session-changes-model"

export function createSessionChanges(sessionId: Accessor<string | undefined>) {
  const conversations = useConversations()
  const client = useDirectoryClient()
  const context = () => `${client.directory}\n${sessionId() ?? ""}`
  const [state, setState] = createStore({ selected: "", context: "", failed: "" })
  const changesByMessage = mapArray(
    () => conversations.data.message[sessionId() ?? ""] ?? [],
    (message) => createMemo(() => (conversations.data.block[message.id] ?? [])
      .flatMap((block) => appliedEdits(block, sessionId() ?? ""))),
  )
  const files = createMemo(() => groupAppliedEdits(changesByMessage().flatMap((edits) => edits()), client.directory))
  const paths = createMemo(() => [...files().keys()])
  const currentFile = createMemo<{ scope: string; path: string } | undefined>((previous) => {
    const scope = context()
    const selected = state.context === scope ? state.selected : previous?.scope === scope ? previous.path : undefined
    const path = selected && files().has(selected) ? selected : paths()[0]
    return path ? { scope, path } : undefined
  })
  const currentPath = () => currentFile()?.path
  const file = () => files().get(currentPath() ?? "")
  const select = (path: string) => setState({ context: context(), selected: path })
  const loadingOlder = () => conversations.session.history.loadingOlder(sessionId() ?? "")
  const hasOlder = () => conversations.session.history.hasOlder(sessionId() ?? "")
  const capped = () => conversations.session.history.capped(sessionId() ?? "")
  const loading = () => conversations.session.history.loading(sessionId() ?? "")
  const loadOlder = async (load: (id: string) => Promise<void>) => {
    const id = sessionId()
    if (!id || !hasOlder() || loadingOlder()) return
    const key = context()
    setState("failed", "")
    try {
      await load(id)
    } catch {
      if (key === context()) setState("failed", key)
    }
  }
  return {
    files,
    paths,
    file,
    select,
    currentPath,
    count: () => files().size,
    hasOlder,
    capped,
    loading,
    loadingOlder,
    loadOlder,
    failed: () => state.failed === context(),
  }
}

function EditDiff(props: { edit: AppliedEdit; name: string }) {
  const { t } = useLocale()
  const fallback = () => <p class="px-3 py-2 type-body-sm text-muted-foreground">{t("changes.noDiff")}</p>
  return (
    <Show
      when={props.edit.contents}
      fallback={<PatchDiff name={props.name} patch={props.edit.diff} fallback={fallback()} />}
    >
      {(contents) => (
        <Show when={contents().before !== contents().after} fallback={fallback()}>
          <Diff
            before={{ name: props.name, contents: contents().before }}
            after={{ name: props.name, contents: contents().after }}
          />
        </Show>
      )}
    </Show>
  )
}

export function SessionChangesPane(props: {
  changes: ReturnType<typeof createSessionChanges>
  onLoadOlder: (id: string) => Promise<void>
}) {
  const { locale, t } = useLocale()
  const number = createMemo(() => new Intl.NumberFormat(locale()))
  let diffViewport: HTMLDivElement | undefined

  createEffect(on(props.changes.currentPath, () => {
    diffViewport?.scrollTo(0, 0)
  }))

  return (
    <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-component="session-changes">
      <Show
        when={props.changes.count() > 0}
        fallback={
          <div class="grid min-h-24 flex-1 place-items-center px-5 py-4 text-center">
            <Show
              when={!props.changes.loading()}
              fallback={
                <span class="flex items-center gap-2 type-body-sm text-muted-foreground">
                  <Spinner class="size-4" />
                  {t("shared.state.loading")}
                </span>
              }
            >
              <p class="type-body-sm text-muted-foreground">{t("changes.empty")}</p>
            </Show>
          </div>
        }
      >
        <ul
          class="max-h-[min(6rem,30%)] shrink-0 overflow-y-auto px-2 py-1.5"
          aria-label={t("changes.files")}
        >
          <For each={props.changes.paths()}>
            {(path) => {
              const file = () => props.changes.files().get(path)!
              const folder = () => parentDirOf(file().path).replace(/^\/$|\/$/g, "")
              return (
                <li>
                  <button
                    type="button"
                    aria-pressed={props.changes.currentPath() === path}
                    title={file().path}
                    class="flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 py-0.5 text-start type-body-sm text-foreground outline-offset-[-2px] hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-selected"
                    onClick={() => props.changes.select(path)}
                  >
                    <span class="flex min-w-0 flex-1 items-baseline gap-1.5">
                      <span class="truncate font-medium">{fileNameOf(file().path)}</span>
                      <Show when={folder()}>
                        <span class="max-w-[48%] shrink-0 truncate text-muted-foreground">{folder()}</span>
                      </Show>
                    </span>
                    <ChangeCount class="shrink-0 tabular-nums" changes={file().counts} />
                  </button>
                </li>
              )
            }}
          </For>
        </ul>
        <div
          ref={diffViewport}
          class="min-h-0 min-w-0 flex-1 overflow-auto border-t border-border/50 bg-inset outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-ring"
          role="region"
          aria-label={props.changes.file()?.path}
          tabIndex={0}
        >
          <div class="space-y-4 py-2">
            <For each={props.changes.file()?.edits}>
              {(edit, index) => (
                <section>
                  <Show when={(props.changes.file()?.edits.length ?? 0) > 1}>
                    <div class="px-3 pb-1.5 type-label-sm text-muted-foreground">
                      {t("changes.edit", { count: number().format(index() + 1) })}
                    </div>
                  </Show>
                  <EditDiff edit={edit} name={props.changes.file()?.path ?? edit.path} />
                </section>
              )}
            </For>
          </div>
        </div>
      </Show>
      <Show when={props.changes.hasOlder()} fallback={
        <Show when={props.changes.capped()}>
          <p class="shrink-0 px-3 py-1.5 type-body-sm text-muted-foreground">{t("changes.loaded")}</p>
        </Show>
      }>
        <div class="flex shrink-0 justify-end px-2 py-1">
          <Button
            size="sm"
            look="quiet"
            disabled={props.changes.loadingOlder()}
            onClick={() => void props.changes.loadOlder(props.onLoadOlder)}
          >
            {t(props.changes.loadingOlder() ? "shared.state.loading" : props.changes.failed() ? "shared.btn.retry" : "changes.loadOlder")}
          </Button>
        </div>
      </Show>
    </div>
  )
}
