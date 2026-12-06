<script lang="ts">
  import { addToast } from "#lib/stores/toast.svelte.ts"

  let { baseUrl }: { baseUrl: string } = $props()
  let selectedExample = $state("models")
  const examples: Record<string, string> = {
    models: 'curl --fail-with-body "$ELLMGATE_BASE_URL/models" \\\n  -H "Authorization: Bearer $ELLMGATE_API_KEY"',
    chat: 'curl --fail-with-body "$ELLMGATE_BASE_URL/chat/completions" \\\n  -H "Authorization: Bearer $ELLMGATE_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"model":"provider/model","messages":[{"role":"user","content":"Hello"}],"stream":false}\'',
    streaming: 'curl --no-buffer --fail-with-body "$ELLMGATE_BASE_URL/chat/completions" \\\n  -H "Authorization: Bearer $ELLMGATE_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"model":"provider/model","messages":[{"role":"user","content":"Hello"}],"stream":true}\'',
    responses: 'curl --no-buffer --fail-with-body "$ELLMGATE_BASE_URL/responses" \\\n  -H "Authorization: Bearer $ELLMGATE_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"model":"provider/model","input":"Hello","stream":true}\'',
    embeddings: 'curl --fail-with-body "$ELLMGATE_BASE_URL/embeddings" \\\n  -H "Authorization: Bearer $ELLMGATE_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"model":"provider/embedding-model","input":"Example document"}\'',
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      addToast("Copied", "success")
    } catch {
      addToast("Could not access clipboard. Select and copy the text.", "error")
    }
  }
</script>

<details class="card p-4 space-y-4">
  <summary class="cursor-pointer font-semibold text-[var(--ellmgate-text)]">Connect an application</summary>
  <div class="space-y-4 text-sm text-[var(--ellmgate-text-secondary)]">
    <p>In n8n, LangChain, or another OpenAI-compatible client, use this base URL and an integration key. Provider credentials are managed by your administrator.</p>
    <div class="flex flex-wrap items-center gap-3">
      <span>Base URL</span>
      <code class="font-mono break-all select-all">{baseUrl}</code>
      <button type="button" class="btn-ghost" onclick={() => copy(baseUrl)}>Copy URL</button>
    </div>
    <p>Store your key in the application's credential store. Use <code>GET /models</code> to discover the model IDs available to that key, then copy the exact <code>provider/model</code> ID into the application's model field.</p>
    <p>For the terminal examples, set <code>ELLMGATE_BASE_URL</code> to the URL above and supply <code>ELLMGATE_API_KEY</code> through your secret manager or environment. Replace the sample model with an ID returned by model discovery.</p>
    <div class="flex flex-wrap gap-3 items-center">
      <label for="integration-example">Connection example</label>
      <select id="integration-example" class="select-field" bind:value={selectedExample}>
        <option value="models">Discover allowed models</option>
        <option value="chat">Chat completion</option>
        <option value="streaming">Streaming chat</option>
        <option value="responses">Streaming Responses</option>
        <option value="embeddings">Embeddings</option>
      </select>
      <button type="button" class="btn-ghost" onclick={() => copy(examples[selectedExample]!)}>Copy example</button>
    </div>
    <pre class="overflow-x-auto rounded-lg border border-[var(--ellmgate-border)] p-3 font-mono text-xs select-all">{examples[selectedExample]}</pre>
    <p>A 401 means the key could not be authenticated; a 403 means access was denied. A 429 indicates a rate or quota limit. Check the key's expiry, assigned user, roles, model restrictions and source IP rules before retrying.</p>
    <p>For workflow observability, send a stable <code>x-ellmgate-session-id</code> UUID on related requests. Streaming chat uses Server-Sent Events; your client must support them.</p>
  </div>
</details>
