<script lang="ts">
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { canManage } from "#lib/access-permissions.ts"
  import Toggle from "#lib/components/Toggle.svelte"
  import { isFeatureLicensed, toFeatureAccess } from "#lib/license-feature-ui.ts"
  import {
    DOCUMENT_SETTINGS_PATH,
    PAGE_PREVIEWS_LABEL,
    PAGE_PREVIEWS_UNLOADED,
    pagePreviewsRequest,
    pagePreviewsSaveError,
    pagePreviewsSavedMessage,
    pagePreviewsState,
    pagePreviewsUpdatedText,
    type PagePreviewsState,
  } from "#lib/components/policies/page-previews-view.ts"

  const access = $derived(toFeatureAccess(page.data.licenseFeatureAccess?.documentRendering, "needs_enterprise"))
  const licensed = $derived(isFeatureLicensed(access))
  const manage = $derived(canManage(page.data.permissionFlags ?? {}, "security"))

  let current = $state<PagePreviewsState>(PAGE_PREVIEWS_UNLOADED)
  let loading = $state(true)
  let failed = $state(false)
  let saving = $state(false)

  async function load(): Promise<void> {
    try {
      const response = await consoleFetch(DOCUMENT_SETTINGS_PATH)
      const next = response.ok
        ? pagePreviewsState(await response.json().catch(() => null), response.headers.get("etag"))
        : null
      failed = next === null
      if (next) current = next
    } catch {
      failed = true
    } finally {
      loading = false
    }
  }

  onMount(() => { if (licensed) void load() })

  async function save(pagePreviewsToModel: boolean): Promise<void> {
    if (!licensed) return
    saving = true
    try {
      const response = await consoleFetch(DOCUMENT_SETTINGS_PATH, pagePreviewsRequest(current, pagePreviewsToModel))
      const next = response.ok
        ? pagePreviewsState(await response.json().catch(() => null), response.headers.get("etag"))
        : null
      if (next) {
        current = next
        addToast(pagePreviewsSavedMessage(next.settings.pagePreviewsToModel))
        return
      }
      addToast(pagePreviewsSaveError(response.status), "error")
      current = { ...current }
      await load()
    } catch {
      current = { ...current }
      addToast(pagePreviewsSaveError(0), "error")
    } finally {
      saving = false
    }
  }
</script>

{#if licensed}
<section class="card space-y-4 p-6" data-testid="page-previews" aria-labelledby="page-previews-title">
  <div class="flex items-center gap-2">
    <h2 id="page-previews-title" class="text-lg font-medium text-[var(--ellmgate-text)]">Document page previews</h2>
    <span class="badge badge-cyan">Enterprise</span>
  </div>

  <div class="flex items-start justify-between gap-4">
    <div class="min-w-0 space-y-2">
      <div class="text-sm font-medium text-[var(--ellmgate-text)]">{PAGE_PREVIEWS_LABEL}</div>
      <p class="max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">
        Let image-capable models check the layout of Word documents and PDFs they create, using up to four page images.
      </p>
      <details class="text-sm text-[var(--ellmgate-text-secondary)]">
        <summary class="cursor-pointer">Requirements and privacy</summary>
        <p class="mt-2">Attachments must be enabled, PNG allowed, and at least four files permitted per message. Previews contain only content the model wrote in this session: gateway data-loss checks read text, not images. Models without image support check document structure instead.</p>
      </details>
    </div>
    <div class="shrink-0">
      {#key current}
        <Toggle
          checked={current.settings.pagePreviewsToModel}
          label={PAGE_PREVIEWS_LABEL}
          disabled={loading || failed || saving || !manage}
          onchange={save}
        />
      {/key}
    </div>
  </div>

  <div class="alert-warning rounded-lg border px-3 py-2 text-sm">
    Update devices before changing this setting. Older engines may refuse it and keep their previous configuration.
  </div>

  {#if failed}
    <div class="alert-error rounded-lg border px-3 py-2 text-sm">This setting could not be loaded. Reload the page to try again.</div>
  {:else if !loading}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]" data-testid="page-previews-updated">
      {pagePreviewsUpdatedText(current.settings.updatedAt)}
    </p>
  {/if}

</section>

{/if}
