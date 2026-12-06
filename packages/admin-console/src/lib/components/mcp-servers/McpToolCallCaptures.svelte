<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import {
    MCP_CAPTURE_EXPLANATION,
    MCP_CAPTURE_OFF_NOTE,
    describeCapturedOutcome,
    describeCapturedPayload,
    readCapturedCalls,
    type CapturedCall,
  } from "./mcp-tool-call-captures-view"

  interface Props {
    serverId: string
    capturePayloads: boolean
  }

  let { serverId, capturePayloads }: Props = $props()

  let calls = $state<CapturedCall[]>([])
  let loading = $state(false)
  let unavailable = $state(false)

  async function load(id: string): Promise<void> {
    loading = true
    unavailable = false
    try {
      const response = await consoleFetch(`/api/v1/mcp-servers/${encodeURIComponent(id)}/tool-calls?limit=25`)
      if (!response.ok) {
        unavailable = true
        calls = []
        return
      }
      calls = readCapturedCalls(await response.json().catch(() => null))
    } finally {
      loading = false
    }
  }

  $effect(() => {
    void load(serverId)
  })
</script>

<div
  class="rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4 space-y-3"
  data-testid="mcp-tool-call-captures"
>
  <div>
    <h3 class="text-sm font-semibold text-[var(--ellmgate-text)]">Captured tool calls</h3>
    <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
      {capturePayloads ? MCP_CAPTURE_EXPLANATION : MCP_CAPTURE_OFF_NOTE}
    </p>
  </div>
  {#if loading}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">Loading captured calls.</p>
  {:else if unavailable}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Captured calls are shown only to people who can manage AI settings.
    </p>
  {:else if calls.length === 0}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">No captured calls in the retention window.</p>
  {:else}
    <ul class="space-y-2">
      {#each calls as call (call.id)}
        {@const outcome = describeCapturedOutcome(call)}
        <li class="rounded border border-[var(--ellmgate-border)] p-3 text-xs space-y-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono text-[var(--ellmgate-text)]">{call.toolName}</span>
            <span class="badge {outcome.badgeClass}">{outcome.label}</span>
            <span class="text-[var(--ellmgate-text-secondary)]">{new Date(call.occurredAt).toLocaleString()}</span>
            <span class="text-[var(--ellmgate-text-secondary)]">{call.durationMs} ms</span>
            <span class="text-[var(--ellmgate-text-secondary)]">{call.surface === "agentic" ? "Web chat" : "Client"}</span>
          </div>
          <div class="text-[var(--ellmgate-text-secondary)] break-all">
            User {call.userId}{call.integrationKeyId ? `, integration key ${call.integrationKeyId}` : ""}{call.requestId
              ? `, request ${call.requestId}`
              : ""}
          </div>
          <details>
            <summary class="cursor-pointer text-[var(--ellmgate-text)]">Arguments and result</summary>
            <pre class="mt-2 whitespace-pre-wrap break-all text-[var(--ellmgate-text-secondary)]">{describeCapturedPayload({
                payloadsWithheld: call.payloadsWithheld,
                value: call.arguments,
                truncated: call.argumentsTruncated,
              })}</pre>
            <pre class="mt-2 whitespace-pre-wrap break-all text-[var(--ellmgate-text-secondary)]">{describeCapturedPayload({
                payloadsWithheld: call.payloadsWithheld,
                value: call.result,
                truncated: call.resultTruncated,
              })}</pre>
          </details>
        </li>
      {/each}
    </ul>
  {/if}
</div>
