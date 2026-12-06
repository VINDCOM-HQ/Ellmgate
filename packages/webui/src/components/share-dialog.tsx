import { For, Show, createEffect, createResource, createSignal, onCleanup } from "solid-js"
import { Portal } from "solid-js/web"
import { GatewayRequestError } from "@/api/gateway-client"
import type {
  CreateShareRequest,
  ShareAudienceResponse,
  ShareInfo,
  SharePurpose,
} from "@vindcom/platform-core/gateway-api/schemas.gen"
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
  userLabel,
  type AudienceEntry,
  type ShareSelection,
} from "@/utils/share-form"

const SEARCH_DEBOUNCE_MS = 250
const buttonClass =
  "px-3 py-1.5 type-label-sm rounded-lg border border-border text-muted-foreground hover:bg-[color:var(--webui-hover-subtle)] disabled:opacity-50"
const primaryButtonClass =
  "px-3 py-1.5 type-label-sm rounded-lg bg-(--webui-button-primary) text-card hover:opacity-90 disabled:opacity-50"
const chipClass =
  "flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-11-regular text-foreground"

type Status =
  | { kind: "editing" }
  | { kind: "sharing" }
  | { kind: "shared"; info: ShareInfo }
  | { kind: "error"; message: string }

function statusOf(error: unknown): number | null {
  return error instanceof GatewayRequestError ? error.status : null
}

export function ShareDialog(props: {
  sessionTitle: string
  origin: string
  onClose: () => void
  loadAudience: (query: string) => Promise<ShareAudienceResponse>
  share: (request: CreateShareRequest) => Promise<ShareInfo>
  unshare: () => Promise<boolean>
}) {
  const [draft, setDraft] = createSignal("")
  const [query, setQuery] = createSignal("")
  const [selection, setSelection] = createSignal<ShareSelection>([])
  const [purpose, setPurpose] = createSignal<SharePurpose | null>(null)
  const [ttlDays, setTtlDays] = createSignal<number | null>(null)
  const [status, setStatus] = createSignal<Status>({ kind: "editing" })
  const [copied, setCopied] = createSignal(false)

  let timer: ReturnType<typeof setTimeout> | undefined
  createEffect(() => {
    const next = draft()
    clearTimeout(timer)
    timer = setTimeout(() => setQuery(next.trim()), SEARCH_DEBOUNCE_MS)
  })
  onCleanup(() => clearTimeout(timer))

  const [audience] = createResource(query, async (q) => {
    try {
      return { ok: true as const, value: await props.loadAudience(q) }
    } catch (error) {
      return { ok: false as const, status: statusOf(error) }
    }
  })

  const loaded = () => {
    const current = audience.latest
    return current?.ok ? current.value : null
  }
  const policy = () => loaded()?.policy ?? null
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

  const stopSharing = async () => {
    if (await props.unshare()) props.onClose()
  }

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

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
        aria-label="Share chat"
        onClick={() => props.onClose()}
      >
        <div
          class="flex max-h-[90dvh] w-full max-w-md flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-[var(--webui-composer-bg)] p-5 shadow-xl"
          onClick={(event) => event.stopPropagation()}
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <h2 class="type-label text-foreground">Share chat</h2>
              <p class="truncate text-11-regular text-subtle-foreground">{props.sessionTitle}</p>
            </div>
            <button type="button" class={buttonClass} aria-label="Close" onClick={() => props.onClose()}>
              Esc
            </button>
          </div>

          <Show
            when={status().kind === "shared" ? (status() as { kind: "shared"; info: ShareInfo }).info : null}
            fallback={
              <Show
                when={loaded()}
                fallback={
                  <Show
                    when={audience.latest && !audience.latest.ok}
                    fallback={<p class="type-body-sm text-subtle-foreground">Loading sharing options…</p>}
                  >
                    <p class="type-body-sm text-muted-foreground" role="alert">
                      {shareErrorMessage(audience.latest && !audience.latest.ok ? audience.latest.status : null)}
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
                      Only the people you choose can open this link, and only until it expires. Messages you add after
                      sharing are not included.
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
                                    toggle({
                                      kind: "roles",
                                      id: role.id,
                                      label: role.name,
                                      includeSubDepartments: false,
                                    })
                                  }
                                />
                                {role.name}
                              </label>
                            )}
                          </For>
                        </div>
                      }
                    >
                      <label class="flex flex-col gap-1 text-11-regular text-muted-foreground">
                        Share with
                        <input
                          type="search"
                          class="rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground outline-none"
                          placeholder="Search people, roles or departments"
                          maxLength={100}
                          value={draft()}
                          onInput={(event) => setDraft(event.currentTarget.value)}
                        />
                      </label>

                      <Show when={selection().length > 0}>
                        <ul class="flex flex-wrap gap-1" aria-label="Selected audience">
                          <For each={selection()}>
                            {(entry) => (
                              <li class={chipClass}>
                                <span class="truncate">{entry.label}</span>
                                <Show
                                  when={entry.kind === "departments" && view().policy.audience.includeSubDepartments}
                                >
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

                      <div class="flex max-h-48 flex-col gap-0.5 overflow-y-auto" role="listbox" aria-label="Audience">
                        <For each={view().users}>
                          {(user) => (
                            <button
                              type="button"
                              role="option"
                              aria-selected={isSelected(selection(), "users", user.id)}
                              class="flex items-center justify-between rounded-md px-2 py-1 text-left type-body-sm text-foreground hover:bg-[color:var(--webui-hover-subtle)]"
                              onClick={() =>
                                toggle({
                                  kind: "users",
                                  id: user.id,
                                  label: userLabel(user),
                                  includeSubDepartments: false,
                                })
                              }
                            >
                              <span class="truncate">{userLabel(user)}</span>
                              <span class="text-11-regular text-subtle-foreground">
                                {isSelected(selection(), "users", user.id) ? "Added" : "Person"}
                              </span>
                            </button>
                          )}
                        </For>
                        <For each={view().roles}>
                          {(role) => (
                            <button
                              type="button"
                              role="option"
                              aria-selected={isSelected(selection(), "roles", role.id)}
                              class="flex items-center justify-between rounded-md px-2 py-1 text-left type-body-sm text-foreground hover:bg-[color:var(--webui-hover-subtle)]"
                              onClick={() =>
                                toggle({ kind: "roles", id: role.id, label: role.name, includeSubDepartments: false })
                              }
                            >
                              <span class="truncate">{role.name}</span>
                              <span class="text-11-regular text-subtle-foreground">
                                {isSelected(selection(), "roles", role.id) ? "Added" : "Role"}
                              </span>
                            </button>
                          )}
                        </For>
                        <For each={view().departments}>
                          {(department) => (
                            <button
                              type="button"
                              role="option"
                              aria-selected={isSelected(selection(), "departments", department.id)}
                              class="flex items-center justify-between rounded-md px-2 py-1 text-left type-body-sm text-foreground hover:bg-[color:var(--webui-hover-subtle)]"
                              onClick={() =>
                                toggle({
                                  kind: "departments",
                                  id: department.id,
                                  label: department.name,
                                  includeSubDepartments: false,
                                })
                              }
                            >
                              <span class="truncate">{department.name}</span>
                              <span class="text-11-regular text-subtle-foreground">
                                {isSelected(selection(), "departments", department.id) ? "Added" : "Department"}
                              </span>
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>

                    <Show
                      when={status().kind === "error" ? (status() as { kind: "error"; message: string }).message : null}
                    >
                      {(message) => (
                        <p class="type-body-sm text-muted-foreground" role="alert">
                          {message()}
                        </p>
                      )}
                    </Show>

                    <div class="flex items-center justify-between gap-2 pt-1">
                      <button type="button" class={buttonClass} onClick={() => void stopSharing()}>
                        Stop sharing
                      </button>
                      <button
                        type="button"
                        class={primaryButtonClass}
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
                  Link ready for {purposeLabel(info().purpose).toLowerCase()}. It expires{" "}
                  {formatExpiry(info().expiresAt)}.
                </p>
                <div class="flex gap-2">
                  <input
                    type="text"
                    readOnly
                    class="min-w-0 flex-1 rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground"
                    value={shareUrl(props.origin, info().shareId)}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <button
                    type="button"
                    class={primaryButtonClass}
                    onClick={() => void copyLink(shareUrl(props.origin, info().shareId))}
                  >
                    {copied() ? "Copied" : "Copy"}
                  </button>
                </div>
                <p class="text-11-regular text-subtle-foreground">
                  Sharing again replaces this link. Anyone outside the audience who opens it sees "not available".
                </p>
                <div class="flex justify-end">
                  <button type="button" class={buttonClass} onClick={() => props.onClose()}>
                    Done
                  </button>
                </div>
              </div>
            )}
          </Show>
        </div>
      </div>
    </Portal>
  )
}
