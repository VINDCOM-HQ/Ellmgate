<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { policySaveFailureMessage, policyWriteHeaders } from "#lib/components/web-access/web-search-policy-form.ts"
  import {
    canAllowDomain,
    categoryReportText,
    verdictView,
    withAllowedDomain,
    type DomainTestResultView,
  } from "#lib/components/web-access/web-category-view.ts"

  let {
    allowedDomains,
    savedAllowedDomains,
    policyEtag,
    onallowed,
  }: {
    allowedDomains: readonly string[]
    savedAllowedDomains: readonly string[]
    policyEtag: string | null
    onallowed: (saved: { host: string; allowedDomains: string[]; etag: string | null }) => void
  } = $props()

  let target = $state("")
  let testing = $state(false)
  let allowing = $state(false)
  let result = $state<DomainTestResultView | null>(null)
  let error = $state<string | null>(null)
  const verdict = $derived(result ? verdictView(result) : null)
  const reportText = $derived(result ? categoryReportText(result) : "")

  async function runTest() {
    const value = target.trim()
    if (!value) return
    testing = true
    error = null
    try {
      const response = await consoleFetch("/api/v1/web-search/domain-tests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: value }),
      })
      const body = await response.json().catch(() => null)
      if (response.ok) {
        result = body?.data ?? null
      } else {
        result = null
        error = errorMessageOf(body, "The domain could not be tested.")
      }
    } catch {
      result = null
      error = "The domain could not be tested."
    } finally {
      testing = false
    }
  }

  async function allowDomain() {
    if (!result) return
    allowing = true
    try {
      const host = result.host
      const next = withAllowedDomain(savedAllowedDomains, host)
      const response = await consoleFetch("/api/v1/web-search", {
        method: "PATCH",
        headers: policyWriteHeaders(policyEtag),
        body: JSON.stringify({ allowedDomains: next }),
      })
      const body = await response.json().catch(() => null)
      if (response.ok) {
        onallowed({ host, allowedDomains: body?.data?.allowedDomains ?? next, etag: response.headers.get("ETag") })
        addToast(`${host} is now on the allowed list.`)
        await runTest()
      } else {
        addToast(
          policySaveFailureMessage(response.status, body, "The domain could not be added to the allowed list."),
          "error",
        )
      }
    } catch {
      addToast("The domain could not be added to the allowed list.", "error")
    } finally {
      allowing = false
    }
  }

  async function copyReport() {
    try {
      await navigator.clipboard.writeText(reportText)
      addToast("Report text copied.")
    } catch {
      addToast("Copy failed. Select the text and copy it instead.", "error")
    }
  }
</script>

<div class="card p-6 space-y-4" data-testid="test-domain">
  <div>
    <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Test a domain</h2>
    <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">
      Check how the saved policy treats a host or URL, and which rule decides it. Unsaved changes on this page are not
      included.
    </p>
  </div>
  <form
    class="flex flex-col gap-2 sm:flex-row"
    onsubmit={(event) => {
      event.preventDefault()
      runTest()
    }}
  >
    <input
      type="text"
      bind:value={target}
      placeholder="example.com or https://example.com/page"
      class="input-field flex-1"
      aria-label="Host or URL to test"
      maxlength="2048"
    />
    <button type="submit" class="btn-secondary" disabled={testing || target.trim() === ""}>
      {testing ? "Testing..." : "Test"}
    </button>
  </form>

  {#if error}
    <div class="alert-error rounded-lg border px-4 py-3 text-sm">{error}</div>
  {/if}

  {#if result && verdict}
    <div class="space-y-3 rounded-lg border border-[var(--ellmgate-border)] p-4" data-testid="test-domain-result">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-mono text-sm text-[var(--ellmgate-text)]">{result.host}</span>
        <span
          class="badge {verdict.tone === 'allowed' ? 'badge-green' : verdict.tone === 'observed' ? 'badge-amber' : 'badge-red'}"
        >
          {verdict.title}
        </span>
        {#if result.safetyNet}
          <span class="badge badge-blue">Safety net</span>
        {/if}
      </div>
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">{verdict.explanation}</p>
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">
        Listed categories:
        {#if result.categories.length > 0}
          {result.categories.map((category) => category.label).join(", ")}
        {:else}
          none
        {/if}
        {#if result.packVersion}
          <span class="font-mono">(category list {result.packVersion})</span>
        {/if}
      </p>
      {#if canAllowDomain(result, allowedDomains)}
        <button class="btn-secondary" onclick={allowDomain} disabled={allowing}>
          {allowing ? "Adding..." : "Allow this domain"}
        </button>
      {/if}
      <details class="text-sm">
        <summary class="cursor-pointer text-[var(--ellmgate-text)]">Report a wrong category</summary>
        <div class="mt-2 space-y-2">
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            If this host is in the wrong category, copy this text, add the change you expect, and send it to Ellmgate
            support. Nothing is sent from this page. To unblock it now, use Allow this domain.
          </p>
          <pre
            class="whitespace-pre-wrap rounded-lg border border-[var(--ellmgate-border)] bg-[var(--muted)] p-3 font-mono text-xs text-[var(--ellmgate-text)]">{reportText}</pre>
          <button class="btn-ghost" onclick={copyReport}>Copy report text</button>
        </div>
      </details>
    </div>
  {/if}
</div>
