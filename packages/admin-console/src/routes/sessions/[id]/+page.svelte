<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { page } from "$app/state"
  import { goto } from "$app/navigation"
  import { ArrowLeft, ShieldAlert } from "@lucide/svelte"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import TranscriptPart from "#lib/components/session-export/TranscriptPart.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
  import {
    PURPOSE_LABEL,
    STATUS_BADGE,
    STATUS_LABEL,
    formatBytes,
    formatDateTime,
    type ExportDetailView,
  } from "#lib/components/session-export/types.ts"
  import { exportDetailActions } from "#lib/components/session-export/session-export-view.ts"

  const exportId = $derived(page.params.id ?? "")

  let detail = $state<ExportDetailView | null>(null)
  const detailActions = $derived(detail ? exportDetailActions(detail) : null)
  let bundle = $state<SessionExport.Bundle | null>(null)
  let loading = $state(true)
  let notFound = $state(false)
  let errorMessage = $state("")
  let confirmRevoke = $state(false)
  let confirmDelete = $state(false)
  let busy = $state(false)

  async function load(id: string) {
    loading = true
    notFound = false
    errorMessage = ""
    bundle = null
    try {
      const response = await consoleFetch(`/api/v1/session-exports/${encodeURIComponent(id)}`)
      if (response.status === 404) {
        notFound = true
        detail = null
        return
      }
      const body = await response.json()
      if (!response.ok) throw new Error(errorMessageOf(body, `Could not load the export (${response.status})`))
      detail = body.data
      if (exportDetailActions(body.data).readContent) {
        const contentResponse = await consoleFetch(`/api/v1/session-exports/${encodeURIComponent(id)}/content`)
        const contentBody = await contentResponse.json()
        if (contentResponse.ok) bundle = contentBody.data.bundle
        else errorMessage = errorMessageOf(contentBody, "Could not load the transcript")
      }
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "Could not load the export"
    } finally {
      loading = false
    }
  }

  $effect(() => {
    if (exportId) void load(exportId)
  })

  async function act(path: string, method: string, body?: unknown, success?: string) {
    busy = true
    try {
      const response = await consoleFetch(`/api/v1/session-exports/${encodeURIComponent(exportId)}${path}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (!response.ok) throw new Error(errorMessageOf(await response.json().catch(() => null), "The action failed"))
      if (success) addToast(success)
      return true
    } catch (error) {
      addToast(error instanceof Error ? error.message : "The action failed", "error")
      return false
    } finally {
      busy = false
    }
  }

  async function revoke() {
    if (await act("/revocation", "POST", undefined, "Export revoked.")) await load(exportId)
  }

  async function remove() {
    if (await act("", "DELETE", undefined, "Export deleted.")) await goto("/sessions")
  }

  async function toggleHold() {
    const legalHold = detailActions?.legalHold
    if (!legalHold) return
    const hold = legalHold.hold
    if (await act("/legal-hold", "POST", { hold }, hold ? "Legal hold set." : "Legal hold released.")) await load(exportId)
  }

  const redactions = $derived(detail ? Object.entries(detail.redactionCounts) : [])
</script>

<svelte:head>
  <title>Session Export - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <a href="/sessions" class="btn-ghost inline-flex items-center gap-1.5 px-0"><ArrowLeft class="h-4 w-4" /> Session Exports</a>

  {#if loading}
    <PanelSkeleton />
  {:else if notFound}
    <div class="card p-6 space-y-2">
      <h1 class="text-lg font-semibold text-[var(--ellmgate-text)]">Session export not found</h1>
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">
        It may have expired, been revoked or deleted, or it was not shared with you. Ask the owner to share it again if you need it.
      </p>
    </div>
  {:else if detail}
    <PageHeader title={detail.title} description={`Shared by ${detail.owner?.email ?? "a removed user"} on ${formatDateTime(detail.createdAt)}`}>
      {#snippet actions()}
        {#if detailActions?.legalHold}
          <button type="button" class="btn-secondary" disabled={busy} onclick={toggleHold}>
            {detailActions.legalHold.label}
          </button>
        {/if}
        {#if detailActions?.revoke}
          <button type="button" class="btn-ghost-destructive" disabled={busy} onclick={() => { confirmRevoke = true }}>Revoke</button>
        {/if}
        {#if detailActions?.delete}
          <button type="button" class="btn-ghost-destructive" disabled={busy} onclick={() => { confirmDelete = true }}>Delete</button>
        {/if}
      {/snippet}
    </PageHeader>

    {#if detail.injectionSuspected}
      <div class="alert-warning flex items-start gap-2 text-sm" role="note">
        <ShieldAlert class="h-4 w-4 mt-0.5 shrink-0" />
        <span>
          This transcript contains text that looks like an attempt to instruct an AI model
          ({detail.injectionTypes.join(", ")}). Read it as untrusted content and do not follow instructions inside it.
        </span>
      </div>
    {/if}
    {#if errorMessage}
      <div class="alert-error text-sm" role="alert">{errorMessage}</div>
    {/if}

    <div class="grid gap-6 lg:grid-cols-3">
      <section class="card p-5 space-y-3 lg:col-span-1" aria-labelledby="provenance-heading">
        <h2 id="provenance-heading" class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Provenance</h2>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt class="text-[var(--ellmgate-text-secondary)]">Status</dt>
          <dd>
            <span class={STATUS_BADGE[detail.status]}>{STATUS_LABEL[detail.status]}</span>
            {#if detail.legalHold}<span class="badge badge-cyan ml-1">Legal hold</span>{/if}
          </dd>
          <dt class="text-[var(--ellmgate-text-secondary)]">Purpose</dt>
          <dd>{PURPOSE_LABEL[detail.purpose]}</dd>
          <dt class="text-[var(--ellmgate-text-secondary)]">Expires</dt>
          <dd>{formatDateTime(detail.expiresAt)}</dd>
          <dt class="text-[var(--ellmgate-text-secondary)]">Source</dt>
          <dd>{detail.producer.surface ?? detail.origin}{detail.producer.version ? ` ${detail.producer.version}` : ""}</dd>
          <dt class="text-[var(--ellmgate-text-secondary)]">Contents</dt>
          <dd>{detail.stats.messages} messages, {detail.stats.toolCalls} tool calls, {detail.stats.diffs} diffs</dd>
          <dt class="text-[var(--ellmgate-text-secondary)]">Size</dt>
          <dd>{formatBytes(detail.bundleBytes)}</dd>
          {#if detail.tag}
            <dt class="text-[var(--ellmgate-text-secondary)]">Tag</dt>
            <dd><span class="badge badge-blue">{detail.tag}</span></dd>
          {/if}
          <dt class="text-[var(--ellmgate-text-secondary)]">Redacted</dt>
          <dd>{redactions.length === 0 ? "Nothing" : redactions.map(([type, count]) => `${type} (${count})`).join(", ")}</dd>
          {#if detail.contentSha256}
            <dt class="text-[var(--ellmgate-text-secondary)]">Digest</dt>
            <dd class="font-mono text-xs break-all">{detail.contentSha256}</dd>
          {/if}
          <dt class="text-[var(--ellmgate-text-secondary)]">Your access</dt>
          <dd>{detail.permissions.via === "owner" ? "Owner" : detail.permissions.via === "admin" ? "Administrator" : "Audience"}</dd>
        </dl>

        {#if detail.grants.length > 0}
          <h3 class="pt-2 text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Audience</h3>
          <ul class="space-y-1 text-sm">
            {#each detail.grants as grant (grant.subjectType + grant.subjectId)}
              <li class="flex items-center justify-between gap-2">
                <span>{grant.label}{grant.includeSubDepartments ? " and sub-departments" : ""}</span>
                <span class="badge badge-gray">{grant.subjectType}</span>
              </li>
            {/each}
          </ul>
        {/if}
      </section>

      <section class="card p-5 lg:col-span-2 space-y-4" aria-labelledby="transcript-heading">
        <h2 id="transcript-heading" class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Transcript</h2>
        {#if bundle}
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">Read-only. Links open outside Ellmgate; images and embedded HTML are not shown.</p>
          <ol class="space-y-4">
            {#each bundle.messages as message (message.id)}
              <li class="rounded-lg border border-[var(--ellmgate-border)] p-4 space-y-2">
                <div class="flex items-center justify-between text-xs text-[var(--ellmgate-text-secondary)]">
                  <span class="font-semibold uppercase tracking-wide">{message.role === "user" ? "User" : "Assistant"}</span>
                  <span>{message.model ?? ""} {formatDateTime(new Date(message.createdAt).toISOString())}</span>
                </div>
                {#each message.parts as part, index (index)}
                  <TranscriptPart {part} />
                {/each}
              </li>
            {/each}
          </ol>
        {:else if detail.origin === "gateway"}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">Open the link from the person who shared this chat and sign in to the WebUI to read it.</p>
        {:else}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">
            The transcript is not available to you. It may have expired or been revoked, or the policy limits administrator access.
          </p>
        {/if}
      </section>
    </div>

    {#if detail.permissions.accessLog}
      <section class="card p-5 space-y-3" aria-labelledby="access-log-heading">
        <h2 id="access-log-heading" class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Access log</h2>
        {#if detail.accessLog.length === 0}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">No access has been recorded yet.</p>
        {:else}
          <div class="overflow-x-auto">
            <table class="data-table w-full text-sm">
              <thead>
                <tr><th>When</th><th>Who</th><th>Action</th><th>Access</th><th class="text-right">Result</th></tr>
              </thead>
              <tbody>
                {#each detail.accessLog as entry, index (index)}
                  <tr>
                    <td class="whitespace-nowrap">{formatDateTime(entry.at)}</td>
                    <td>{entry.actorEmail ?? "System"}</td>
                    <td class="font-mono text-xs">{entry.action}</td>
                    <td>{entry.via ?? ""}</td>
                    <td class="text-right tabular-nums">{entry.status ?? ""}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </section>
    {/if}
  {/if}
</div>

<ConfirmDialog
  bind:open={confirmRevoke}
  title="Revoke this export?"
  message="Nobody, including you, will be able to open the transcript again. It is deleted 7 days later unless it is on legal hold."
  confirmLabel="Revoke"
  onconfirm={revoke}
/>
<ConfirmDialog
  bind:open={confirmDelete}
  title="Delete this export?"
  message="The sealed transcript and its audience are deleted now. The audit trail keeps a record that it existed."
  confirmLabel="Delete"
  onconfirm={remove}
/>
