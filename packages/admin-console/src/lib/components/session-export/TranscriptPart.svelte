<script lang="ts">
  import { FileDiff, Paperclip, Wrench } from "@lucide/svelte"
  import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
  import TranscriptMarkdown from "./TranscriptMarkdown.svelte"

  let { part }: { part: SessionExport.Part } = $props()

  const toolStatusBadge: Record<string, string> = {
    completed: "badge badge-green",
    error: "badge badge-red",
    running: "badge badge-blue",
    pending: "badge badge-gray",
  }
</script>

{#if part.type === "text"}
  <TranscriptMarkdown text={part.text} />
{:else if part.type === "reasoning"}
  <details class="rounded-lg border border-[var(--ellmgate-border)] px-3 py-2">
    <summary class="cursor-pointer text-xs font-medium text-[var(--ellmgate-text-secondary)]">Reasoning</summary>
    <div class="mt-2"><TranscriptMarkdown text={part.text} /></div>
  </details>
{:else if part.type === "tool"}
  <details class="rounded-lg border border-[var(--ellmgate-border)] px-3 py-2">
    <summary class="flex cursor-pointer items-center gap-2 text-xs text-[var(--ellmgate-text-secondary)]">
      <Wrench class="h-3.5 w-3.5" />
      <span class="font-mono text-[var(--ellmgate-text)]">{part.name}</span>
      <span class={toolStatusBadge[part.status] ?? "badge badge-gray"}>{part.status}</span>
      {#if part.outputTruncated}<span class="badge badge-gray">Output truncated</span>{/if}
    </summary>
    <div class="mt-2 space-y-2">
      <div>
        <div class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Input</div>
        <pre class="mt-1 max-h-64 overflow-auto rounded-md bg-[var(--muted)] p-2 font-mono text-xs whitespace-pre-wrap text-[var(--ellmgate-text)]">{part.input}</pre>
      </div>
      {#if part.output}
        <div>
          <div class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Output</div>
          <pre class="mt-1 max-h-96 overflow-auto rounded-md bg-[var(--muted)] p-2 font-mono text-xs whitespace-pre-wrap text-[var(--ellmgate-text)]">{part.output}</pre>
        </div>
      {/if}
    </div>
  </details>
{:else if part.type === "diff"}
  <details class="rounded-lg border border-[var(--ellmgate-border)] px-3 py-2">
    <summary class="flex cursor-pointer items-center gap-2 text-xs text-[var(--ellmgate-text-secondary)]">
      <FileDiff class="h-3.5 w-3.5" />
      <span class="font-mono text-[var(--ellmgate-text)]">{part.path}</span>
    </summary>
    <pre class="mt-2 max-h-96 overflow-auto rounded-md bg-[var(--muted)] p-2 font-mono text-xs text-[var(--ellmgate-text)]">{part.patch}</pre>
  </details>
{:else if part.type === "attachment_omitted"}
  <p class="flex items-center gap-2 text-xs text-[var(--ellmgate-text-secondary)]">
    <Paperclip class="h-3.5 w-3.5" />
    Attachment not included{part.filename ? `: ${part.filename}` : ""} ({part.mime})
  </p>
{/if}
