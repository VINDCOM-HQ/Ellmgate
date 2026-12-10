import { For, Show, createSignal, onCleanup } from "solid-js"
import { Portal } from "solid-js/web"
import type {
  CreateShareRequest,
  ShareAccess,
  ShareAudienceResponse,
  ShareInfo,
  SharePurpose,
  UpdateShareRequest,
} from "@vindcom/platform-core/gateway-api/schemas.gen"
import {
  AudienceCandidates,
  AudienceSearchInput,
  createAudienceSearch,
  statusOf,
} from "@/components/share-audience-picker"
import { ShareManageAccess, shareButtonClass, sharePrimaryButtonClass } from "@/components/share-manage-access"
import {
  buildShareRequest,
  canSubmit,
  formatExpiry,
  isSelected,
  purposeLabel,
  setIncludeSubDepartments,
  shareErrorMessage,
  shareUrl,
  toggleEntry,
  ttlLabel,
  ttlOptions,
  type AudienceEntry,
  type ShareSelection,
} from "@/utils/share-form"

const chipClass =
  "flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-11-regular text-foreground"

type Status =
  | { kind: "editing" }
  | { kind: "sharing" }
  | { kind: "shared"; info: ShareInfo }
  | { kind: "error"; message: string }

type ShareDialogProps = {
  sessionTitle: string
  origin: string
  shared: boolean
  onClose: () => void
  loadAudience: (query: string) => Promise<ShareAudienceResponse>
  share: (request: CreateShareRequest) => Promise<ShareInfo>
  loadAccess: () => Promise<ShareAccess>
  updateAccess: (request: UpdateShareRequest) => Promise<ShareAccess>
  unshare: () => Promise<boolean>
}

function CreateShare(props: ShareDialogProps) {
  const search = createAudienceSearch((query) => props.loadAudience(query))
  const [selection, setSelection] = createSignal<ShareSelection>([])
  const [purpose, setPurpose] = createSignal<SharePurpose | null>(null)
  const [ttlDays, setTtlDays] = createSignal<number | null>(null)
  const [status, setStatus] = createSignal<Status>({ kind: "editing" })
  const [copied, setCopied] = createSignal(false)

  const policy = () => search.loaded()?.policy ?? null
  const effectivePurpose = (): SharePurpose => {
    const chosen = purpose()
    const allowed = policy()?.allowedPurposes ?? ["colleague"]
    if (chosen && allowed.includes(chosen)) return chosen
    return allowed.includes("colleague") ? "colleague" : (allowed[0] ?? "colleague")
  }
  const effectiveTtl = (): number => ttlDays() ?? policy()?.defaultTtlDays ?? 30
  const isSupport = () => effectivePurpose() === "support"

  const toggle = (entry: AudienceEntry) => setSelection((current) => toggleEntry(current, entry))

  const submit = async () => {
    if (!canSubmit(selection(), effectivePurpose())) return
    setStatus({ kind: "sharing" })
    try {
      const info = await props.share(buildShareRequest(selection(), effectiveTtl(), effectivePurpose()))
      setStatus({ kind: "shared", info })
    } catch (error) {
      setStatus({ kind: "error", message: shareErrorMessage(statusOf(error)) })
    }
  }

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <Show
      when={status().kind === "shared" ? (status() as { kind: "shared"; info: ShareInfo }).info : null}
      fallback={
        <Show
          when={search.loaded()}
          fallback={
            <Show
              when={search.failure() !== undefined}
              fallback={<p class="type-body-sm text-subtle-foreground">Loading sharing options…</p>}
            >
              <p class="type-body-sm text-muted-foreground" role="alert">
                {shareErrorMessage(search.failure() ?? null)}
              </p>
            </Show>
          }
        >
          {(view) => (
            <Show
              when={view().policy.enabled}
              fallback={
                <p class="type-body-sm text-muted-foreground" role="alert">
                  Sharing is turned off by your administrator.
                </p>
              }
            >
              <p class="text-11-regular text-subtle-foreground">
                Only the people you choose can open this link, and only until it expires. Messages you add after sharing
                are not included.
              </p>

              <div class="flex gap-2">
                <label class="flex flex-1 flex-col gap-1 text-11-regular text-muted-foreground">
                  Purpose
                  <select
                    class="rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground"
                    value={effectivePurpose()}
                    onChange={(event) => setPurpose(event.currentTarget.value as SharePurpose)}
                  >
                    <For each={view().policy.allowedPurposes}>
                      {(option) => <option value={option}>{purposeLabel(option)}</option>}
                    </For>
                  </select>
                </label>
                <label class="flex flex-1 flex-col gap-1 text-11-regular text-muted-foreground">
                  Expires after
                  <select
                    class="rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground"
                    value={String(effectiveTtl())}
                    onChange={(event) => setTtlDays(Number(event.currentTarget.value))}
                  >
                    <For each={ttlOptions(view().policy)}>
                      {(days) => <option value={String(days)}>{ttlLabel(days)}</option>}
                    </For>
                  </select>
                </label>
              </div>

              <Show
                when={!isSupport()}
                fallback={
                  <div class="flex flex-col gap-1">
                    <p class="text-11-regular text-subtle-foreground">
                      Support shares go to your organisation's support roles.
                    </p>
                    <For each={view().supportRoles}>
                      {(role) => (
                        <label class="flex items-center gap-2 type-body-sm text-foreground">
                          <input
                            type="checkbox"
                            checked={isSelected(selection(), "roles", role.id)}
                            onChange={() =>
                              toggle({ kind: "roles", id: role.id, label: role.name, includeSubDepartments: false })
                            }
                          />
                          {role.name}
                        </label>
                      )}
                    </For>
                  </div>
                }
              >
                <AudienceSearchInput label="Share with" value={search.draft()} onInput={search.setDraft} />

                <Show when={selection().length > 0}>
                  <ul class="flex flex-wrap gap-1" aria-label="Selected audience">
                    <For each={selection()}>
                      {(entry) => (
                        <li class={chipClass}>
                          <span class="truncate">{entry.label}</span>
                          <Show when={entry.kind === "departments" && view().policy.audience.includeSubDepartments}>
                            <label class="flex items-center gap-1 text-subtle-foreground">
                              <input
                                type="checkbox"
                                checked={entry.includeSubDepartments}
                                onChange={(event) =>
                                  setSelection((current) =>
                                    setIncludeSubDepartments(current, entry.id, event.currentTarget.checked),
                                  )
                                }
                              />
                              sub-departments
                            </label>
                          </Show>
                          <button
                            type="button"
                            class="text-subtle-foreground hover:text-foreground"
                            aria-label={`Remove ${entry.label}`}
                            onClick={() => toggle(entry)}
                          >
                            ×
                          </button>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>

                <AudienceCandidates
                  view={view()}
                  isChosen={(kind, id) => isSelected(selection(), kind, id)}
                  chosenLabel="Added"
                  onPick={toggle}
                />
              </Show>

              <Show when={status().kind === "error" ? (status() as { kind: "error"; message: string }).message : null}>
                {(message) => (
                  <p class="type-body-sm text-muted-foreground" role="alert">
                    {message()}
                  </p>
                )}
              </Show>

              <div class="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  class={sharePrimaryButtonClass}
                  disabled={status().kind === "sharing" || !canSubmit(selection(), effectivePurpose())}
                  onClick={() => void submit()}
                >
                  {status().kind === "sharing" ? "Sharing…" : "Create link"}
                </button>
              </div>
            </Show>
          )}
        </Show>
      }
    >
      {(info) => (
        <div class="flex flex-col gap-2">
          <p class="type-body-sm text-foreground">
            Link ready for {purposeLabel(info().purpose).toLowerCase()}. It expires {formatExpiry(info().expiresAt)}.
          </p>
          <div class="flex gap-2">
            <input
              type="text"
              readOnly
              aria-label="Share link"
              class="min-w-0 flex-1 rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground"
              value={shareUrl(props.origin, info().shareId)}
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              class={sharePrimaryButtonClass}
              onClick={() => void copyLink(shareUrl(props.origin, info().shareId))}
            >
              {copied() ? "Copied" : "Copy"}
            </button>
          </div>
          <p class="text-11-regular text-subtle-foreground">
            Choose Manage access in the chat menu to add or remove people, or to stop sharing.
          </p>
          <div class="flex justify-end">
            <button type="button" class={shareButtonClass} onClick={() => props.onClose()}>
              Done
            </button>
          </div>
        </div>
      )}
    </Show>
  )
}

export function ShareDialog(props: ShareDialogProps) {
  const managing = props.shared
  const title = managing ? "Manage access" : "Share chat"

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") props.onClose()
  }
  document.addEventListener("keydown", onKeyDown)
  onCleanup(() => document.removeEventListener("keydown", onKeyDown))

  return (
    <Portal>
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={() => props.onClose()}
      >
        <div
          class="flex max-h-[90dvh] w-full max-w-md flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-[var(--webui-composer-bg)] p-5 shadow-xl"
          onClick={(event) => event.stopPropagation()}
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <h2 class="type-label text-foreground">{title}</h2>
              <p class="truncate text-11-regular text-subtle-foreground">{props.sessionTitle}</p>
            </div>
            <button type="button" class={shareButtonClass} aria-label="Close" onClick={() => props.onClose()}>
              Esc
            </button>
          </div>
          <Show when={managing} fallback={<CreateShare {...props} />}>
            <ShareManageAccess
              origin={props.origin}
              onClose={props.onClose}
              loadAccess={props.loadAccess}
              updateAccess={props.updateAccess}
              loadAudience={props.loadAudience}
              unshare={props.unshare}
            />
          </Show>
        </div>
      </div>
    </Portal>
  )
}
