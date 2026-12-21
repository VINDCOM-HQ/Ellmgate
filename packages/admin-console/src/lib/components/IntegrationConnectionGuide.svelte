<script lang="ts">
  import { addToast } from "#lib/stores/toast.svelte.ts"

  let { baseUrl }: { baseUrl: string } = $props()
  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(baseUrl)
      addToast("Copied", "success")
    } catch {
      addToast("Could not access clipboard. Select and copy the URL.", "error")
    }
  }
</script>

<details class="card p-4">
  <summary class="cursor-pointer text-sm font-medium">Connect an application</summary>
  <div class="mt-4 space-y-3 text-sm">
    <div class="flex flex-wrap items-center gap-3">
      <span class="font-medium">OpenAI base URL</span>
      <code class="min-w-0 flex-1 break-all select-all text-xs">{baseUrl}</code>
      <button type="button" class="btn-secondary" onclick={copyUrl}>Copy URL</button>
    </div>
    <p class="text-[var(--muted-foreground)]">Use your integration key as the API key and store it in the application's credential store.</p>
    <p class="text-[var(--muted-foreground)]">Choose an allowed model using its exact ID from <code>GET /models</code>.</p>
    <a href="https://docs.ellmgate.ai/admin-console/integration-access-keys/" target="_blank" rel="noopener noreferrer" class="text-xs underline underline-offset-4">Connection guide</a>
  </div>
</details>
