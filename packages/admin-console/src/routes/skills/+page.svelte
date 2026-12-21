<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
  import { goto } from "$app/navigation"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { CircleHelp, X, Sparkles, Plus } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { SKILL_RENAME_REASON_TEXT, SKILL_RENAME_REQUIRED_LABEL, skillRenameReasons } from "#lib/skill-name.ts"

  interface Skill {
    id: string
    name: string
    description: string
    content: string
    disabled: boolean
    createdAt: string
  }

  let skills: Skill[] = $state([])
  const renameReasons = $derived(skillRenameReasons(skills))
  let loading = $state(true)
  let deleteConfirmId: string | null = $state(null)
  let showHelp = $state(false)

  async function loadSkills() {
    try {
      const response = await consoleFetch("/api/v1/skills")
      if (response.ok) {
        const data = await response.json()
        skills = data.data ?? []
      }
    } catch {
    } finally {
      loading = false
    }
  }

  onMount(loadSkills)

  async function handleDelete(id: string) {
    if (deleteConfirmId !== id) {
      deleteConfirmId = id
      return
    }
    try {
      const response = await consoleFetch(`/api/v1/skills/${id}`, {
        method: "DELETE",
      })
      if (response.ok) {
        skills = skills.filter((s) => s.id !== id)
        addToast("Skill deleted.")
        deleteConfirmId = null
      }
    } catch {
      addToast("Failed to delete skill.", "error")
    }
  }

  function truncate(text: string, max: number): string {
    return text.length > max ? text.slice(0, max) + "..." : text
  }
</script>

<svelte:head>
  <title>Skills - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Skills</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Upload reusable prompt templates that agents can invoke via slash commands. Under enterprise lockdown, these are the only skills available.</p>
    </div>
    <div class="flex items-center gap-2">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure skills">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button
        class="btn-primary flex items-center gap-2 order-[900]"
        onclick={() => goto("/skills/new")}><Plus class="h-4 w-4" /> Add Skill</button
      >
    </div>
  </div>

  <div class="card overflow-hidden">
    <div class="overflow-x-auto">
    <table class="data-table">
      <thead>
        <tr>
          <th>Name</th>
          <th>Description</th>
          <th>Content</th>
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {#if loading}
          <LoadingSkeleton colspan={5} columns={5} />
        {:else if skills.length === 0}
          <EmptyState icon={Sparkles} colspan={5} title="No skills configured" message="Add a skill to make it available to enterprise agents as a slash command." />
        {:else}
          {#each skills as s}
            <tr onclick={() => goto(`/skills/${encodeURIComponent(s.id)}`)} class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]">
              <td>
                <a href={`/skills/${encodeURIComponent(s.id)}`} onclick={(event) => event.stopPropagation()} class="font-mono text-sm font-medium text-[var(--ellmgate-text)] hover:underline">/{s.name}</a>
              </td>
              <td class="text-sm text-[var(--ellmgate-text-secondary)]">{s.description}</td>
              <td class="font-mono text-xs text-[var(--ellmgate-text-secondary)] max-w-[300px] truncate">{truncate(s.content, 100)}</td>
              <td>
                {#if s.disabled}
                  <span class="badge badge-red">Disabled</span>
                {:else if renameReasons.has(s.id)}
                  {@const reason = renameReasons.get(s.id) ?? "invalid_name"}
                  <span
                    class="badge badge-amber"
                    data-testid="skill-rename-required"
                    data-reason={reason}
                    title={SKILL_RENAME_REASON_TEXT[reason]}
                  >{SKILL_RENAME_REQUIRED_LABEL}</span>
                  <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)] max-w-[220px]">{SKILL_RENAME_REASON_TEXT[reason]}</p>
                {:else}
                  <span class="badge badge-green">Active</span>
                {/if}
              </td>
              <td>
                <button
                  class={deleteConfirmId === s.id ? "btn-destructive" : "btn-ghost-destructive"}
                  onclick={(e) => { e.stopPropagation(); handleDelete(s.id) }}
                >
                  {deleteConfirmId === s.id ? "Confirm Delete" : "Delete"}
                </button>
              </td>
            </tr>
          {/each}
        {/if}
      </tbody>
    </table>
    </div>
  </div>
</div>

<Sheet bind:open={showHelp} title="Configuring Skills" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Skills are reusable prompt templates (SKILL.md files) that agents invoke via slash commands. For example, a skill named <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">review</code> becomes available as <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">/review</code> in the agent. Skills implement the open Agent Skills standard &mdash; they work across Ellmgate, Claude Code, Cursor, Gemini CLI, and other compatible tools.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Column Reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Column</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Name</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Slash command name (shown as <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded font-mono">/name</code>).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Description</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Short summary shown in skill listings.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Content</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Truncated preview of the SKILL.md body.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Status</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]"><span class="badge badge-green text-[10px]">Active</span> or <span class="badge badge-red text-[10px]">Disabled</span>. Toggle via the <strong>Disabled</strong> checkbox in the configuration page.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Skills vs Commands</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p><strong class="text-[var(--ellmgate-text)]">Skills</strong> are SKILL.md prompt templates following the Agent Skills standard. Upload a <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">.md</code> file with optional YAML frontmatter to auto-populate fields.</p>
          <p><strong class="text-[var(--ellmgate-text)]">Commands</strong> (on the <a href="/commands" class="text-[var(--ellmgate-info)] hover:underline">Commands</a> page) are simpler slash-command templates with optional agent/model overrides and subtask mode. Use skills for reusable SKILL.md workflows; use commands for lightweight prompt shortcuts.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Examples</h3>
        <div class="space-y-3">
          <div class="bg-[var(--ellmgate-background)] rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
            <div class="px-4 py-2 bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]/80 border-b border-[var(--ellmgate-border)]">
              <span class="font-semibold text-xs text-[var(--ellmgate-text)]">Code Review Skill</span>
            </div>
            <div class="px-4 py-3">
              <div class="grid grid-cols-[90px_1fr] gap-x-3 gap-y-1 text-xs mb-3">
                <span class="text-[var(--ellmgate-text-secondary)]">Name</span>
                <code class="font-mono text-[var(--ellmgate-text)]">review</code>
                <span class="text-[var(--ellmgate-text-secondary)]">Description</span>
                <span class="text-[var(--ellmgate-text)]">Review code for quality, security, and maintainability</span>
              </div>
              <pre class="text-xs font-mono text-[var(--ellmgate-text)] whitespace-pre-wrap bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] rounded p-3">Review the provided code with the following checklist:

## Security
- Check for injection vulnerabilities (SQL, XSS, command)
- Verify input validation and sanitisation
- Ensure secrets are not hardcoded

## Quality
- Functions should be &lt;50 lines with clear naming
- No deep nesting (&gt;4 levels)
- Proper error handling (no swallowed exceptions)

## Performance
- Identify N+1 queries or unnecessary loops
- Check for memory leaks or unbounded caches

Provide actionable feedback with code suggestions.

$ARGUMENTS</pre>
            </div>
          </div>

          <div class="bg-[var(--ellmgate-background)] rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
            <div class="px-4 py-2 bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]/80 border-b border-[var(--ellmgate-border)]">
              <span class="font-semibold text-xs text-[var(--ellmgate-text)]">Release Notes Skill</span>
            </div>
            <div class="px-4 py-3">
              <div class="grid grid-cols-[90px_1fr] gap-x-3 gap-y-1 text-xs mb-3">
                <span class="text-[var(--ellmgate-text-secondary)]">Name</span>
                <code class="font-mono text-[var(--ellmgate-text)]">release</code>
                <span class="text-[var(--ellmgate-text-secondary)]">Description</span>
                <span class="text-[var(--ellmgate-text)]">Draft release notes from merged PRs and propose a version bump</span>
              </div>
              <pre class="text-xs font-mono text-[var(--ellmgate-text)] whitespace-pre-wrap bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] rounded p-3">Draft release notes for the upcoming release:

1. List all merged PRs since the last tag
2. Group changes by: Features, Bug Fixes, Breaking Changes
3. Propose a semver bump (major/minor/patch)
4. Provide a copy-pasteable `gh release create` command

$ARGUMENTS</pre>
            </div>
          </div>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Tips</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)]">
          <ul class="space-y-2 text-[var(--ellmgate-text-secondary)]">
            <li>Use <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">$ARGUMENTS</code> in the content to reference user-provided arguments when invoking the skill</li>
            <li>Names must be lowercase alphanumeric with hyphens/underscores &mdash; they become the slash command</li>
            <li>Upload a <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">.md</code> file with YAML frontmatter to auto-populate name and description</li>
            <li>Frontmatter format: <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">---\nname: my-skill\ndescription: What it does\n---</code></li>
            <li>Keep skills focused on a single task for better reusability</li>
          </ul>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Resources</h3>
        <ul class="space-y-1.5">
          <li><a href="https://docs.ellmgate.ai/configure/skills/" target="_blank" rel="noopener noreferrer" class="text-[var(--ellmgate-info)] hover:underline">Ellmgate Skills Documentation</a> &mdash; Official guide to creating and using skills</li>
          <li><a href="https://github.com/skillmatic-ai/awesome-agent-skills" target="_blank" rel="noopener noreferrer" class="text-[var(--ellmgate-info)] hover:underline">Awesome Agent Skills</a> &mdash; Community curated list of skills and resources</li>
        </ul>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
