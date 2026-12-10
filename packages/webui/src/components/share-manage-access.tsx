import { For, Show, createResource, createSignal } from "solid-js"
import type {
  ShareAccess,
  ShareAudienceEntry,
  ShareAudienceResponse,
  UpdateShareRequest,
} from "@vindcom/platform-core/gateway-api/schemas.gen"
import {
  AudienceCandidates,
  AudienceSearchInput,
  createAudienceSearch,
  statusOf,
} from "@/components/share-audience-picker"
import {
  accessErrorMessage,
  canAddPeople,
  canRemove,
  entryDetail,
  entryKey,
  entryLabel,
  hasAccess,
  updateRequestFor,
  withEntry,
  withoutEntry,
} from "@/utils/share-access"
import { formatExpiry, purposeLabel, shareUrl, type AudienceEntry } from "@/utils/share-form"

export const shareButtonClass =
  "px-3 py-1.5 type-label-sm rounded-lg border border-border text-muted-foreground hover:bg-[color:var(--webui-hover-subtle)] disabled:opacity-50"
export const sharePrimaryButtonClass =
  "px-3 py-1.5 type-label-sm rounded-lg bg-(--webui-button-primary) text-card hover:opacity-90 disabled:opacity-50"

type Loaded = { ok: true; value: ShareAccess } | { ok: false; status: number | null }

const LAST_ENTRY_HINT = "A shared chat needs at least one person, role or department. Use Stop sharing instead."

export function ShareManageAccess(props: {
  origin: string
  onClose: () => void
  loadAccess: () => Promise<ShareAccess>
  updateAccess: (request: UpdateShareRequest) => Promise<ShareAccess>
  loadAudience: (query: string) => Promise<ShareAudienceResponse>
  unshare: () => Promise<boolean>
}) {
  const [current, setCurrent] = createSignal<ShareAccess | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [problem, setProblem] = createSignal<string | null>(null)
  const [confirmingStop, setConfirmingStop] = createSignal(false)
  const [copied, setCopied] = createSignal(false)
  const search = createAudienceSearch((query) => props.loadAudience(query))

  const [initial] = createResource(async (): Promise<Loaded> => {
    try {
      const value = await props.loadAccess()
      setCurrent(value)
      return { ok: true, value }
    } catch (error) {
      return { ok: false, status: statusOf(error) }
    }
  })

  const apply = async (audience: readonly ShareAudienceEntry[]) => {
    setBusy(true)
    setProblem(null)
    try {
      setCurrent(await props.updateAccess(updateRequestFor(audience)))
    } catch (error) {
      setProblem(accessErrorMessage(statusOf(error)))
    } finally {
      setBusy(false)
    }
  }

  const add = (access: ShareAccess, entry: AudienceEntry) => {
    if (hasAccess(access.audience, entry.kind, entry.id)) return
    void apply(withEntry(access.audience, entry))
  }

  const remove = (access: ShareAccess, entry: ShareAudienceEntry) => {
    if (!canRemove(access.audience)) return
    void apply(withoutEntry(access.audience, entry))
  }

  const stopSharing = async () => {
    setBusy(true)
    const stopped = await props.unshare()
    setBusy(false)
    if (stopped) props.onClose()
    else setProblem(accessErrorMessage(null))
  }

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const failed = () => {
    const loaded = initial()
    return loaded && !loaded.ok ? loaded : null
  }

  return (
    <Show
      when={current()}
      fallback={
        <Show when={failed()} fallback={<p class="type-body-sm text-subtle-foreground">Loading who has access…</p>}>
          {(failure) => (
            <div class="flex flex-col gap-2">
              <p class="type-body-sm text-muted-foreground" role="alert">
                {accessErrorMessage(failure().status)}
              </p>
              <div class="flex justify-end">
                <button type="button" class={shareButtonClass} onClick={() => props.onClose()}>
                  Close
                </button>
              </div>
            </div>
          )}
        </Show>
      }
    >
      {(access) => (
        <div class="flex flex-col gap-3">
          <div class="flex gap-2">
            <input
              type="text"
              readOnly
              aria-label="Share link"
              class="min-w-0 flex-1 rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground"
              value={shareUrl(props.origin, access().shareId)}
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              class={sharePrimaryButtonClass}
              onClick={() => void copyLink(shareUrl(props.origin, access().shareId))}
            >
              {copied() ? "Copied" : "Copy link"}
            </button>
          </div>
          <p class="text-11-regular text-subtle-foreground">
            {purposeLabel(access().purpose)} · Expires {formatExpiry(access().expiresAt)}
          </p>
          <Show when={access().legalHold}>
            <p class="type-body-sm text-muted-foreground" role="status">
              This shared copy is on legal hold. Your administrator must release it before access can change.
            </p>
          </Show>

          <section class="flex flex-col gap-1" aria-label="People with access">
            <h3 class="type-label-sm text-foreground">People with access</h3>
            <ul class="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
              <For each={access().audience}>
                {(entry) => (
                  <li class="flex items-center justify-between gap-2 rounded-md px-2 py-1" data-entry={entryKey(entry)}>
                    <div class="flex min-w-0 flex-col">
                      <span class="truncate type-body-sm text-foreground">{entryLabel(entry)}</span>
                      <span class="truncate text-11-regular text-subtle-foreground">{entryDetail(entry)}</span>
                    </div>
                    <button
                      type="button"
                      class="shrink-0 rounded-md px-2 py-1 text-11-regular text-subtle-foreground hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground disabled:opacity-50"
                      aria-label={`Remove ${entryLabel(entry)}`}
                      title={canRemove(access().audience) ? undefined : LAST_ENTRY_HINT}
                      disabled={busy() || access().legalHold === true || !canRemove(access().audience)}
                      onClick={() => remove(access(), entry)}
                    >
                      Remove
                    </button>
                  </li>
                )}
              </For>
            </ul>
            <Show when={!canRemove(access().audience)}>
              <p class="text-11-regular text-subtle-foreground">{LAST_ENTRY_HINT}</p>
            </Show>
          </section>

          <Show when={canAddPeople(access())}>
            <AudienceSearchInput label="Add people" value={search.draft()} onInput={search.setDraft} />
            <Show when={search.loaded()}>
              {(view) => (
                <AudienceCandidates
                  view={view()}
                  isChosen={(kind, id) => hasAccess(access().audience, kind, id)}
                  chosenLabel="Has access"
                  disabled={busy()}
                  onPick={(entry) => add(access(), entry)}
                />
              )}
            </Show>
          </Show>

          <Show when={problem()}>
            {(message) => (
              <p class="type-body-sm text-muted-foreground" role="alert">
                {message()}
              </p>
            )}
          </Show>

          <Show
            when={confirmingStop()}
            fallback={
              <div class="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  class={shareButtonClass}
                  disabled={busy()}
                  onClick={() => setConfirmingStop(true)}
                >
                  Stop sharing
                </button>
                <button type="button" class={sharePrimaryButtonClass} onClick={() => props.onClose()}>
                  Done
                </button>
              </div>
            }
          >
            <div class="flex flex-col gap-2 rounded-lg border border-destructive bg-destructive-soft p-3" role="group">
              <p class="type-body-sm text-foreground">
                Stop sharing this chat? The link stops working for everyone straight away.
              </p>
              <div class="flex justify-end gap-2">
                <button
                  type="button"
                  class={shareButtonClass}
                  disabled={busy()}
                  onClick={() => setConfirmingStop(false)}
                >
                  Keep sharing
                </button>
                <button
                  type="button"
                  class="px-3 py-1.5 type-label-sm rounded-lg border border-destructive text-destructive hover:bg-destructive-soft disabled:opacity-50"
                  disabled={busy()}
                  onClick={() => void stopSharing()}
                >
                  Stop sharing
                </button>
              </div>
            </div>
          </Show>
        </div>
      )}
    </Show>
  )
}
