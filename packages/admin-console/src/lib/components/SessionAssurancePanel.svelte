<script lang="ts">
  import { consoleApiError, consoleFetch } from "#lib/console-fetch.ts"
  import { onMount, untrack } from "svelte"
  import { AlertTriangle, Clock } from "@lucide/svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import {
    describeSessionAssurance,
    sessionAssuranceFailureText,
    type SessionAssuranceView,
  } from "#lib/session-assurance-view.ts"

  const ENDPOINT = "/api/v1/identity-provider/session-assurance"

  let { initialView = null }: { initialView?: SessionAssuranceView | null } = $props()

  let view = $state<SessionAssuranceView | null>(untrack(() => initialView))
  let busy = $state(false)
  let password = $state("")
  let acknowledged = $state(false)

  function pinBody(pinned: boolean): Record<string, unknown> {
    const body = withPassword({ pinned })
    return pinned && acknowledged ? { ...body, acknowledgeUnobserved: true } : body
  }

  function withPassword(body: Record<string, unknown>): Record<string, unknown> {
    return password ? { ...body, password } : body
  }

  async function load() {
    try {
      const res = await consoleFetch(ENDPOINT)
      view = describeSessionAssurance(res.ok ? await res.json() : null)
    } catch {
      view = describeSessionAssurance(null)
    }
  }

  async function act(change: { path: string; method: string; body: Record<string, unknown> }, done: string) {
    busy = true
    try {
      const res = await consoleFetch(`${ENDPOINT}/${change.path}`, {
        method: change.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change.body),
      })
      const refused = res.ok ? null : await consoleApiError(res, "The change could not be saved.")
      const failure = refused ? sessionAssuranceFailureText(refused.code, refused.message) : null
      addToast(failure ?? done, failure ? "error" : "success")
      password = ""
      acknowledged = false
      await load()
    } catch {
      addToast("The change could not be saved.", "error")
    } finally {
      busy = false
    }
  }

  onMount(load)
</script>

{#if view}
  <div class="card p-4 flex items-start gap-3" data-testid="session-assurance">
    <Clock class="h-5 w-5 shrink-0 {view.strong ? 'text-[var(--ellmgate-success)]' : 'text-[var(--ellmgate-warning)]'}" aria-hidden="true" />
    <div class="space-y-2">
      <p class="text-sm font-medium text-[var(--ellmgate-text)]">Agent session timeouts: {view.title}</p>
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">{view.summary}</p>
      {#if view.guidance}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          {view.guidance.text}
          <a class="underline" href={view.guidance.link} target="_blank" rel="noopener noreferrer"
            >Provider documentation</a
          >
        </p>
      {/if}
      {#if view.pendingText}
        <div class="alert alert-warning flex-wrap items-center" role="alert" data-testid="session-assurance-pending">
          <AlertTriangle class="h-4 w-4 shrink-0" aria-hidden="true" />
          <p class="min-w-0 flex-1 font-medium">{view.pendingText}</p>
          <button
            class="btn-secondary"
            disabled={busy}
            onclick={() => act({ path: "downgrade-confirmations", method: "POST", body: withPassword({}) }, "Switched to engine-tracked sessions.")}
          >
            Confirm switch
          </button>
        </div>
      {/if}
      <label class="flex items-center gap-2 text-sm text-[var(--ellmgate-text-secondary)]">
        <input
          type="checkbox"
          checked={view.pinned}
          disabled={busy}
          onchange={(event) =>
            act(
              { path: "pin", method: "PUT", body: pinBody(event.currentTarget.checked) },
              event.currentTarget.checked ? "Strict mode on." : "Strict mode off.",
            )}
        />
        Require auth_time (strict): the gateway always refuses agent tokens without auth_time, and switching to
        engine-tracked is blocked until strict mode is off. Available only while your provider sends auth_time.
      </label>
      {#if view.unobservedWarning}
        <div class="alert alert-warning" role="alert" data-testid="session-assurance-unobserved">
          <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div class="min-w-0 flex-1 space-y-2">
            <p class="font-medium">{view.unobservedWarning}</p>
            <label class="flex items-center gap-2 text-sm text-[var(--ellmgate-text)]">
              <input
                type="checkbox"
                bind:checked={acknowledged}
                disabled={busy}
                data-testid="session-assurance-acknowledge"
              />
              I understand that strict mode may refuse every agent token from this identity provider.
            </label>
          </div>
        </div>
      {/if}
      <label class="flex flex-col gap-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Owner password (local sign-in only), needed to confirm a switch or turn strict mode off. Owners who sign in with
        the identity provider must have signed in within the last five minutes instead.
        <input class="input" type="password" autocomplete="current-password" bind:value={password} disabled={busy} />
      </label>
    </div>
  </div>
{/if}
