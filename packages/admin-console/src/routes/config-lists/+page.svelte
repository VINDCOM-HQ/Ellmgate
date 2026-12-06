<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { Info, Upload, X, CircleHelp } from "@lucide/svelte"
  import { ConfigLists } from "#lib/config-lists.ts"

  let lists: ConfigLists.Entry[] = $state([])
  let loading = $state(true)
  let saving = $state(false)

  let instructionsText = $state("")
  let showHelp = $state(false)
  let isDirty = $state(false)
  let showUploadHint = $state(false)

  async function loadLists() {
    try {
      const response = await consoleFetch(ConfigLists.PATH)
      if (response.ok) {
        const data = await response.json()
        lists = data.data ?? []
        syncFormsFromLists()
      }
    } catch {
    } finally {
      loading = false
    }
  }

  function syncFormsFromLists() {
    const instrEntry = lists.find((l) => l.configKey === "instructions")
    if (Array.isArray(instrEntry?.entries)) {
      const entries = instrEntry.entries as string[]
      instructionsText = entries.join("\n\n")
    } else {
      instructionsText = ""
    }
    isDirty = false
  }

  onMount(loadLists)

  function contentToEntries(text: string): string[] {
    const trimmed = text.trim()
    if (trimmed.length === 0) return []
    return [trimmed]
  }

  async function handleSave() {
    saving = true
    try {
      const payload = { entries: contentToEntries(instructionsText) }

      const response = await consoleFetch(ConfigLists.itemPath("instructions"), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Save failed" }))
        addToast(errorMessageOf(err, "Save failed"), "error")
        return
      }

      addToast("Instructions saved. The gateway adds them to the next model request.")
      isDirty = false
      loading = true
      await loadLists()
    } catch {
      addToast("Failed to save configuration.", "error")
    } finally {
      saving = false
    }
  }

  function handleFileUpload(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const text = reader.result as string
      instructionsText = text
      isDirty = true
      showUploadHint = false
    }
    reader.readAsText(file)
    ;(e.target as HTMLInputElement).value = ""
  }

  $effect(() => {
    void instructionsText
  })

  let charCount = $derived(instructionsText.length)
  let lineCount = $derived(instructionsText === "" ? 0 : instructionsText.split("\n").length)
  let wordCount = $derived(instructionsText.trim() === "" ? 0 : instructionsText.trim().split(/\s+/).length)
</script>

<svelte:head>
  <title>System Instructions - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">System Instructions</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        The system prompt prepended to every agent conversation across your organisation.
        The agent still reads a repository's AGENTS.md, but these instructions come first and take precedence over it.
      </p>
    </div>
    <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure system instructions">
      <CircleHelp class="h-4 w-4" />
    </button>
  </div>

  {#if loading}
    <PanelSkeleton lines={4} />
  {:else}
    <div class="card p-0 overflow-hidden">
      <div class="flex items-center justify-between px-4 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-b border-[var(--ellmgate-border)]">
        <div class="flex items-center gap-3">
          <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)] uppercase tracking-wide">Markdown</span>
          {#if isDirty}
            <span class="inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
              <span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
              Unsaved changes
            </span>
          {/if}
        </div>
        <div class="flex items-center gap-2">
          <label class="btn-ghost cursor-pointer flex items-center gap-1.5">
            <Upload class="h-4 w-4" strokeWidth={1.5} />
            Upload .md
            <input type="file" accept=".md,.txt,.markdown" class="hidden" onchange={handleFileUpload} />
          </label>
        </div>
      </div>

      <div class="relative">
        <textarea
          id="system-instructions"
          value={instructionsText}
          placeholder={"# System Instructions\n\nWrite your organisation's system prompt here. The gateway adds this content\nto every chat request in your organisation.\n\n## Coding Standards\n- Always use TypeScript strict mode\n- Follow the company style guide\n- Use Australian English for user-facing text\n\n## Security Policies\n- Never expose API keys or credentials in output\n- All database queries must use parameterised queries\n- Validate all user input with Zod schemas\n\n## Compliance\n- Include JIRA ticket reference in commit messages\n- All API endpoints must include rate limiting\n- Code changes require unit tests with 80%+ coverage"}
          rows="24"
          class="w-full px-5 py-4 text-sm font-mono bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] border-0 focus:ring-0 focus:outline-none resize-y min-h-[400px] leading-relaxed"
          oninput={(e) => {
            instructionsText = e.currentTarget.value
            isDirty = true
          }}
          spellcheck="false"
        ></textarea>
      </div>

      <div class="flex items-center justify-between px-4 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-t border-[var(--ellmgate-border)]">
        <div class="text-xs text-[var(--ellmgate-text-secondary)] flex items-center gap-4">
          <span>{lineCount} {lineCount === 1 ? "line" : "lines"}</span>
          <span>{wordCount} {wordCount === 1 ? "word" : "words"}</span>
          <span>{charCount.toLocaleString()} {charCount === 1 ? "char" : "chars"}</span>
        </div>
        <button class="btn-primary" onclick={handleSave} disabled={saving || !isDirty}>
          {saving ? "Saving..." : "Save Changes"}
        </button>
      </div>
    </div>

    <div class="bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800/50 rounded-lg p-4">
      <div class="flex gap-3">
        <Info class="h-5 w-5 text-blue-500 dark:text-blue-400 flex-shrink-0 mt-0.5" strokeWidth={1.5} />
        <div class="text-sm text-blue-800 dark:text-blue-300 space-y-1">
          <p class="font-medium">How it works</p>
          <p class="text-blue-700 dark:text-blue-400">
            The gateway adds these instructions to every model request, from every client, ahead of the agent's own system prompt. Nothing is written to agent machines, and a change applies to the next request.
            Use Markdown formatting &mdash; headings, lists, code blocks &mdash; to structure your instructions clearly.
          </p>
        </div>
      </div>
    </div>
  {/if}
</div>

<Sheet bind:open={showHelp} title="Configuring System Instructions" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        The gateway adds system instructions to every chat request in your organisation, ahead of the agent's own system prompt, enforcing organisation-wide policies, coding standards, and compliance requirements.
      </p>
      <p>
        The agent also receives its assigned AGENTS.md template. Your instructions are placed before it and are marked as taking precedence, and users cannot remove or reorder them.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Editor</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>Saved content is read by the gateway, which adds it to each model request. Nothing is written to agent machines.</p>
          <p><strong class="text-[var(--ellmgate-text)]">Upload .md</strong> in the toolbar to populate the editor from an existing Markdown file.</p>
          <p><strong class="text-[var(--ellmgate-text)]">Unsaved changes</strong> indicator appears when the editor is dirty. <strong>Save Changes</strong> is disabled until you edit content.</p>
          <p>The footer shows <strong>line</strong>, <strong>word</strong>, and <strong>character</strong> counts for the current document.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Writing Effective Instructions</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-3">
          <p class="text-[var(--ellmgate-text-secondary)]">Write instructions in Markdown. Use headings to organise sections and bullet points for specific rules:</p>
          <pre class="text-xs font-mono text-[var(--ellmgate-text)] whitespace-pre-wrap bg-[var(--ellmgate-surface)]/80 rounded p-3 border border-[var(--ellmgate-border)]"># Coding Standards
- Always use TypeScript strict mode with no implicit any
- Follow the company style guide at docs/standards.md
- Use Australian English for all user-facing text
- Never use console.log in production code

# Security Policies
- Never expose API keys, secrets, or credentials in output
- All database queries must use parameterised queries
- Validate all user input using Zod schemas

# Compliance
- Include JIRA ticket reference in commit messages
- All API endpoints must include rate limiting
- Code changes require unit tests with 80%+ coverage</pre>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Tips</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)]">
          <ul class="space-y-2 text-[var(--ellmgate-text-secondary)]">
            <li>Use Markdown headings (<code class="text-xs px-1 bg-slate-200 dark:bg-slate-700 rounded">#</code>, <code class="text-xs px-1 bg-slate-200 dark:bg-slate-700 rounded">##</code>) to group related rules</li>
            <li>Be specific and actionable &mdash; vague instructions produce inconsistent results</li>
            <li>Upload an existing <code class="text-xs px-1 bg-slate-200 dark:bg-slate-700 rounded">.md</code> file using the upload button to populate the editor</li>
            <li>Reference internal documentation paths that exist on agent machines</li>
            <li>Test instructions by asking an agent a relevant question and checking compliance</li>
            <li>Changes propagate to agents within ~60 seconds (or immediately via SSE)</li>
          </ul>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Resources</h3>
        <ul class="space-y-1.5">
          <li><a href="https://docs.ellmgate.ai/configure/rules/" target="_blank" rel="noopener noreferrer" class="text-blue-600 dark:text-blue-400 hover:underline">Ellmgate Rules Documentation</a> &mdash; How agents load and prioritise instructions</li>
          <li><a href="https://docs.ellmgate.ai/configure/agents/" target="_blank" rel="noopener noreferrer" class="text-blue-600 dark:text-blue-400 hover:underline">Ellmgate Agents Guide</a> &mdash; Agent configuration and system prompt customisation</li>
        </ul>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
