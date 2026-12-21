<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
  import { goto } from "$app/navigation"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { CircleHelp, X, Terminal, Plus } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { CommandTemplate } from "@vindcom/platform-core/commands/command-template"

  interface Command {
    id: string
    name: string
    template: string
    description: string | null
    agent: string | null
    model: string | null
    subtask: boolean | null
  }

  let commands: Command[] = $state([])
  let loading = $state(true)
  let confirmDeleteId: string | null = $state(null)
  let showHelp = $state(false)

  async function loadCommands() {
    try {
      const response = await consoleFetch("/api/v1/commands")
      if (response.ok) {
        const data = await response.json()
        commands = data.data ?? []
      }
    } catch {
    } finally {
      loading = false
    }
  }

  onMount(loadCommands)

  async function handleDelete(id: string) {
    try {
      const response = await consoleFetch(`/api/v1/commands/${id}`, {
        method: "DELETE",
      })
      if (response.ok) {
        commands = commands.filter((c) => c.id !== id)
        confirmDeleteId = null
        addToast("Command deleted.")
      }
    } catch {
      addToast("Failed to delete command.", "error")
    }
  }
</script>

<svelte:head>
  <title>Commands - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Commands</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Configure slash commands available to enterprise agents. These are the only commands available in lockdown mode.</p>
    </div>
    <div class="flex items-center gap-2">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure commands">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button class="btn-primary flex items-center gap-2 order-[900]" onclick={() => goto("/commands/new")}><Plus class="h-4 w-4" /> Add Command</button>
    </div>
  </div>

  <div class="card overflow-hidden">
    <div class="overflow-x-auto">
    <table class="data-table">
      <thead>
        <tr>
          <th>Name</th>
          <th>Description</th>
          <th>Template</th>
          <th>Agent / Model</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {#if loading}
          <LoadingSkeleton colspan={5} columns={5} />
        {:else if commands.length === 0}
          <EmptyState icon={Terminal} colspan={5} title="No commands configured" message="Add a slash command to make it available to enterprise agents." />
        {:else}
          {#each commands as c}
            <tr onclick={() => goto(`/commands/${encodeURIComponent(c.id)}`)} class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]">
              <td>
                <a href={`/commands/${encodeURIComponent(c.id)}`} onclick={(event) => event.stopPropagation()} class="font-mono text-sm font-medium text-[var(--ellmgate-text)] hover:underline">/{c.name}</a>
                {#if c.subtask}
                  <span class="badge badge-blue ml-1">subtask</span>
                {/if}
                {#if CommandTemplate.takesArguments(c.template)}
                  <div class="mt-0.5 font-mono text-xs text-[var(--ellmgate-text-secondary)]">{CommandTemplate.usage(c.name, c.template)}</div>
                {/if}
              </td>
              <td class="text-sm text-[var(--ellmgate-text-secondary)]">{c.description ?? "-"}</td>
              <td class="font-mono text-xs text-[var(--ellmgate-text-secondary)] max-w-[300px] truncate">{c.template}</td>
              <td class="text-sm text-[var(--ellmgate-text-secondary)]">
                {c.agent ? `agent: ${c.agent}` : ""}{c.agent && c.model ? ", " : ""}{c.model ? `model: ${c.model}` : ""}{!c.agent && !c.model ? "-" : ""}
              </td>
              <td>
                {#if confirmDeleteId === c.id}
                  <button class="btn-destructive" onclick={(e) => { e.stopPropagation(); handleDelete(c.id) }}>Confirm</button>
                  <button class="btn-ghost" onclick={(e) => { e.stopPropagation(); confirmDeleteId = null }}>Cancel</button>
                {:else}
                  <button class="btn-ghost-destructive" onclick={(e) => { e.stopPropagation(); confirmDeleteId = c.id }}>Delete</button>
                {/if}
              </td>
            </tr>
          {/each}
        {/if}
      </tbody>
    </table>
    </div>
  </div>
</div>

<Sheet bind:open={showHelp} title="Configuring Slash Commands" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Slash commands are reusable prompt templates people run with <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">/name</code> in the TUI and Desktop. A command can take arguments: the text typed after its name. In lockdown mode, only commands defined here are available &mdash; user-created commands are ignored.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Column Reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[120px]">Column</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Name</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Slash command identifier (<code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">/name</code>). A <span class="badge badge-blue text-[10px]">subtask</span> badge appears when the command runs in an isolated context.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Description</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Short summary shown in command autocomplete.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Template</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Truncated preview of the prompt template. A command that takes arguments shows how to run it under its name, for example <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">/review &lt;text&gt;</code>.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Agent / Model</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Optional persona and model overrides configured in the configuration page.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Configuration Fields</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[140px]">Field</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Name</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  The slash command identifier. Users type <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">/name</code> to invoke it.
                  <span class="inline-block mt-1"><code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">review</code> <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">deploy</code> <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">test</code></span>
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Template</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  The prompt sent to the AI when the command is run. Use the placeholders under Template Syntax for the text typed after the command name, and check the result with <span class="font-medium">Try it</span> below the template.
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Description</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Short summary shown in the command autocomplete list. Helps users understand what the command does.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Agent</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Optional persona name to use when running this command. Must match a persona defined on the Personas page.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Model</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Optional model override for this command, chosen from the models enabled on the Models page (<code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">provider/model</code>).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Subtask</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">When enabled, the command runs in a separate context (like a sub-agent). Useful for isolated analysis tasks that shouldn't affect the main conversation.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Template Syntax</h3>
        <div class="space-y-3">
          <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)]">
            <p class="text-xs text-[var(--ellmgate-text-secondary)] mb-2 font-medium uppercase tracking-wide">Basic &mdash; prompt with user arguments</p>
            <pre class="text-xs font-mono text-[var(--ellmgate-text)] whitespace-pre-wrap">Review the following code for security vulnerabilities and best practices:

$ARGUMENTS</pre>
          </div>
          <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)]">
            <p class="text-xs text-[var(--ellmgate-text-secondary)] mb-2 font-medium uppercase tracking-wide">Detailed &mdash; structured prompt with instructions</p>
            <pre class="text-xs font-mono text-[var(--ellmgate-text)] whitespace-pre-wrap">Write unit tests for the following:

$ARGUMENTS

Requirements:
- Use the existing test framework
- Cover edge cases and error paths
- Aim for 80%+ coverage
- Follow existing test patterns in the codebase</pre>
          </div>
          <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
            <table class="w-full text-left text-sm">
              <thead class="bg-[var(--ellmgate-background)]">
                <tr>
                  <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[140px]">Placeholder</th>
                  <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">What it becomes</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-[var(--ellmgate-border)]">
                <tr>
                  <td class="px-4 py-2.5 font-mono text-xs text-[var(--ellmgate-text)] align-top">$ARGUMENTS</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Everything typed after the command name.<span class="block mt-1 text-xs"><code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">/review src/auth.ts</code> gives <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">src/auth.ts</code></span></td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-mono text-xs text-[var(--ellmgate-text)] align-top">$1, $2, …</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">One word each, in order. The highest one takes the rest of the line.<span class="block mt-1 text-xs"><code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">Deploy $1 to $2</code> with <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">/deploy api staging eu</code> gives <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">Deploy api to staging eu</code></span></td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-mono text-xs text-[var(--ellmgate-text)] align-top">&quot;quoted words&quot;</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Quotes keep several words together as one argument. The quotes are removed.<span class="block mt-1 text-xs"><code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">/deploy &quot;web app&quot; prod</code> makes <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">$1</code> <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">web app</code></span></td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-mono text-xs text-[var(--ellmgate-text)] align-top">No placeholder</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Anything typed after the name is added to the end of the prompt as a new paragraph.<span class="block mt-1 text-xs"><code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">/summary be brief</code> gives the prompt, then <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">be brief</code></span></td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-mono text-xs text-[var(--ellmgate-text)] align-top">!`command`</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Runs a shell command in the person's workspace when the command is used, under the agent's shell permissions, and puts its output in the prompt.<span class="block mt-1 text-xs"><code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">!`git diff $1`</code></span></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">The <span class="font-medium">Try it</span> box under the template shows the exact prompt for any arguments you type, using the same rules as the agent.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Examples</h3>
        <div class="space-y-3">
          <div class="bg-[var(--ellmgate-background)] rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
            <div class="px-4 py-2 bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]/80 border-b border-[var(--ellmgate-border)] flex items-center gap-2">
              <span class="font-mono font-semibold text-xs text-[var(--ellmgate-text)]">/review</span>
            </div>
            <div class="px-4 py-3 space-y-1 text-xs">
              <div class="text-[var(--ellmgate-text-secondary)]">Review code for quality and security issues</div>
              <div class="font-mono text-[var(--ellmgate-text)] bg-[var(--ellmgate-surface)]/50 rounded px-2 py-1.5 mt-2 border border-[var(--ellmgate-border)] whitespace-pre-wrap">Review $ARGUMENTS for bugs, security issues, and code quality. Suggest concrete improvements.</div>
              <div class="text-[var(--ellmgate-text-secondary)] mt-1">Agent: <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">code-reviewer</code></div>
            </div>
          </div>

          <div class="bg-[var(--ellmgate-background)] rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
            <div class="px-4 py-2 bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]/80 border-b border-[var(--ellmgate-border)] flex items-center gap-2">
              <span class="font-mono font-semibold text-xs text-[var(--ellmgate-text)]">/test</span>
              <span class="badge badge-blue text-[10px] ml-1">subtask</span>
            </div>
            <div class="px-4 py-3 space-y-1 text-xs">
              <div class="text-[var(--ellmgate-text-secondary)]">Generate tests for a file or function</div>
              <div class="font-mono text-[var(--ellmgate-text)] bg-[var(--ellmgate-surface)]/50 rounded px-2 py-1.5 mt-2 border border-[var(--ellmgate-border)] whitespace-pre-wrap">Write comprehensive unit tests for $ARGUMENTS. Follow TDD principles.</div>
              <div class="text-[var(--ellmgate-text-secondary)] mt-1">Subtask: runs in isolated context</div>
            </div>
          </div>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Using Commands in the TUI and Desktop</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)]">
          <div class="space-y-2.5">
            <div class="flex items-start gap-3">
              <kbd class="shrink-0 inline-flex items-center px-2 py-1 text-[11px] font-mono font-semibold bg-[var(--ellmgate-surface)] border border-[var(--ellmgate-border)] rounded shadow-sm text-[var(--ellmgate-text)]">/</kbd>
              <span class="text-[var(--ellmgate-text-secondary)]">Type a slash to list every command you can use. Keep typing to narrow the list.</span>
            </div>
            <div class="flex items-start gap-3">
              <kbd class="shrink-0 inline-flex items-center px-2 py-1 text-[11px] font-mono font-semibold bg-[var(--ellmgate-surface)] border border-[var(--ellmgate-border)] rounded shadow-sm text-[var(--ellmgate-text)]">Enter</kbd>
              <span class="text-[var(--ellmgate-text-secondary)]">Puts <span class="font-mono">/name</span> in the prompt so you can type the arguments, and Enter again runs it. In the TUI, a command without placeholders runs straight away.</span>
            </div>
            <div class="flex items-start gap-3">
              <kbd class="shrink-0 inline-flex items-center px-2 py-1 text-[11px] font-mono font-semibold bg-[var(--ellmgate-surface)] border border-[var(--ellmgate-border)] rounded shadow-sm text-[var(--ellmgate-text)]">Tab</kbd>
              <span class="text-[var(--ellmgate-text-secondary)]">Completes the highlighted name without running it.</span>
            </div>
            <div class="flex items-start gap-3">
              <kbd class="shrink-0 inline-flex items-center px-2 py-1 text-[11px] font-mono font-semibold bg-[var(--ellmgate-surface)] border border-[var(--ellmgate-border)] rounded shadow-sm text-[var(--ellmgate-text)]">/name args</kbd>
              <span class="text-[var(--ellmgate-text-secondary)]">Type it all yourself, for example <span class="font-mono">/review src/auth.ts</span>, then press Enter.</span>
            </div>
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-3 pt-3 border-t border-[var(--ellmgate-border)]">
            In lockdown mode, only commands defined here are available. User-created <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">.ellmgate/command/*.md</code> files are ignored. Changes are pushed to agents on the next config sync (typically within 60 seconds).
          </p>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
