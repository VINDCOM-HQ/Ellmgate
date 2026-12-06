import { createGatewayClient, GatewayRequestError } from "@/api/gateway-client"
import type { SharedView } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { getGatewayUrl } from "@/config/gateway-url"
import { useEnterpriseConfig } from "@/context/enterprise-config"
import { sharedViewOutcome, type SharedViewOutcome } from "@/utils/shared-view-outcome"
import { formatExpiry, purposeLabel } from "@/utils/share-form"
import { Markdown } from "@ellmgate-ai/ui/files/markdown"
import { useParams } from "@solidjs/router"
import { For, Match, Show, Suspense, Switch, createMemo, createResource, createSignal } from "solid-js"
import {
  canLoadOlder,
  firstTranscript,
  stoppedAtCap,
  withOlderPage,
  type SharedTranscript,
} from "@/utils/shared-transcript"

function Notice(props: { title: string; detail: string }) {
  return (
    <div class="flex flex-col items-center gap-2 py-16 text-center" role="alert">
      <p class="type-title">{props.title}</p>
      <p class="max-w-md type-body-sm text-subtle-foreground">{props.detail}</p>
    </div>
  )
}

function Provenance(props: { view: SharedView }) {
  const owner = () => props.view.provenance.ownerDisplayName ?? "A colleague"
  return (
    <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-11-regular text-subtle-foreground">
      <dt>Shared by</dt>
      <dd class="text-muted-foreground">{owner()}</dd>
      <dt>Purpose</dt>
      <dd class="text-muted-foreground">{purposeLabel(props.view.provenance.purpose)}</dd>
      <dt>Expires</dt>
      <dd class="text-muted-foreground">{formatExpiry(props.view.provenance.expiresAt)}</dd>
    </dl>
  )
}

export default function SharedChat() {
  const params = useParams()
  const enterprise = useEnterpriseConfig()
  const client = createMemo(() => createGatewayClient({ baseUrl: getGatewayUrl(), enterprise }))

  const [transcript, setTranscript] = createSignal<SharedTranscript | null>(null)
  const [loadingOlder, setLoadingOlder] = createSignal(false)
  const [olderFailed, setOlderFailed] = createSignal(false)
  const [outcome] = createResource<SharedViewOutcome, string>(
    () => params.id,
    async (id) => {
      try {
        const [view, newest] = await Promise.all([client().getShared(id), client().getSharedMessages(id, null)])
        setTranscript(firstTranscript(newest))
        return sharedViewOutcome({ view })
      } catch (error) {
        return sharedViewOutcome({ status: error instanceof GatewayRequestError ? error.status : null })
      }
    },
  )
  const olderAvailable = () => {
    const current = transcript()
    return current !== null && canLoadOlder(current)
  }
  const capReached = () => {
    const current = transcript()
    return current !== null && stoppedAtCap(current)
  }
  const loadOlder = async () => {
    const current = transcript()
    const shareId = params.id
    if (!current || !shareId || !canLoadOlder(current) || loadingOlder()) return
    setLoadingOlder(true)
    setOlderFailed(false)
    try {
      const page = await client().getSharedMessages(shareId, current.nextCursor)
      setTranscript(withOlderPage(current, page))
    } catch {
      setOlderFailed(true)
    } finally {
      setLoadingOlder(false)
    }
  }
  const readyView = () => {
    const current = outcome()
    return current?.kind === "ready" ? current.view : null
  }

  return (
    <div class="webui-chat-theme min-h-dvh bg-card text-foreground">
      <div class="mx-auto flex max-w-[min(100%,46rem)] flex-col gap-4 px-4 py-8">
        <Suspense fallback={<p class="type-body-sm text-subtle-foreground">Loading…</p>}>
          <Switch>
            <Match when={outcome()?.kind === "unavailable"}>
              <Notice
                title="This shared chat isn’t available"
                detail="It may have expired or been revoked, or it was not shared with you. Ask the person who shared it to add you."
              />
            </Match>
            <Match when={outcome()?.kind === "error"}>
              <Notice
                title="This shared chat couldn’t be loaded"
                detail="Ellmgate could not confirm your access right now, so nothing is shown. Try again shortly."
              />
            </Match>
            <Match when={readyView()}>
              {(view) => (
                <>
                  <header class="border-b border-border pb-3">
                    <h1 class="text-18-medium text-foreground">{view().title}</h1>
                    <p class="mt-1 text-11-regular text-subtle-foreground">Shared chat · read-only snapshot</p>
                    <Provenance view={view()} />
                  </header>
                  <Show when={olderAvailable()}>
                    <button
                      type="button"
                      class="self-center text-11-regular text-subtle-foreground underline"
                      disabled={loadingOlder()}
                      onClick={() => void loadOlder()}
                    >
                      {loadingOlder() ? "Loading…" : "Show earlier messages"}
                    </button>
                  </Show>
                  <Show when={olderFailed()}>
                    <p class="self-center text-11-regular text-subtle-foreground" role="alert">
                      Earlier messages couldn’t be loaded. Try again.
                    </p>
                  </Show>
                  <Show when={capReached()}>
                    <p class="self-center text-11-regular text-subtle-foreground">
                      Older messages in this shared chat are not shown.
                    </p>
                  </Show>
                  <For each={transcript()?.messages ?? []}>
                    {(m) => (
                      <article
                        class="flex w-full min-w-0"
                        classList={{ "justify-end": m.role === "user", "justify-start": m.role !== "user" }}
                      >
                        <Show
                          when={m.role === "user"}
                          fallback={
                            <div class="min-w-0 max-w-full break-words px-0 py-0.5 type-body">
                              <Markdown text={m.content} class="webui-chat-markdown" />
                            </div>
                          }
                        >
                          <div class="min-w-0 max-w-[min(85%,28rem)] break-words whitespace-pre-wrap rounded-[var(--webui-user-bubble-radius,18px)] bg-[color:var(--webui-user-msg-bg)] px-4 py-2.5 type-body shadow-sm">
                            {m.content}
                          </div>
                        </Show>
                      </article>
                    )}
                  </For>
                </>
              )}
            </Match>
          </Switch>
        </Suspense>
      </div>
    </div>
  )
}
