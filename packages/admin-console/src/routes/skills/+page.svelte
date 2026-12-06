<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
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

  interface SkillForm {
    name: string
    description: string
    content: string
    disabled: boolean
  }

  const NAME_REGEX = /^[a-zA-Z0-9_-]+$/

  let skills: Skill[] = $state([])
  const renameReasons = $derived(skillRenameReasons(skills))
  let loading = $state(true)
  let saving = $state(false)
  let sheetOpen = $state(false)
  let editingId: string | null = $state(null)
  let form: SkillForm = $state({
    name: "",
    description: "",
    content: "",
    disabled: false,
  })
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

  function resetForm() {
    form = { name: "", description: "", content: "", disabled: false }
    sheetOpen = false
    editingId = null
    deleteConfirmId = null
  }

  function startEdit(s: Skill) {
    editingId = s.id
    sheetOpen = true
    form = {
      name: s.name,
      description: s.description,
      content: s.content,
      disabled: s.disabled,
    }
  }

  function handleFileUpload(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const text = reader.result as string

      const fmMatch = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/)
      let parsedContent = text
      let parsedName = ""
      let parsedDescription = ""

      if (fmMatch) {
        const frontmatter = fmMatch[1]!
        parsedContent = fmMatch[2]!.trimStart()

        const nameMatch = frontmatter.match(/name:\s*"?([^"\n]+)"?/)
        const descMatch = frontmatter.match(/description:\s*"?([^"\n]+)"?/)
        if (nameMatch) parsedName = nameMatch[1]!.trim()
        if (descMatch) parsedDescription = descMatch[1]!.trim()
      }

      const nameFromFile = file.name.replace(/\.(md|txt)$/, "").replace(/\s+/g, "-")

      form = {
        ...form,
        content: parsedContent,
        name: form.name || parsedName || nameFromFile,
        description: form.description || parsedDescription,
      }
    }
    reader.readAsText(file)
  }

  function isNameValid(name: string): boolean {
    return name.length > 0 && NAME_REGEX.test(name)
  }

  async function handleSave() {
    saving = true
    try {
      const payload: Record<string, unknown> = {
        name: form.name,
        description: form.description,
        content: form.content,
        disabled: form.disabled,
      }

      const url = editingId ? `/api/v1/skills/${editingId}` : "/api/v1/skills"
      const method = editingId ? "PATCH" : "POST"

      const response = await consoleFetch(url, {
        method,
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

      addToast(editingId ? "Skill updated." : "Skill created.")
      resetForm()
      loading = true
      await loadSkills()
    } catch {
      addToast("Failed to save skill.", "error")
    } finally {
      saving = false
    }
  }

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
        onclick={() => {
          resetForm()
          sheetOpen = true
        }}><Plus class="h-4 w-4" /> Add Skill</button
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
            <tr onclick={() => startEdit(s)} class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]">
              <td>
                <span class="font-mono text-sm font-medium text-[var(--ellmgate-text)]">/{s.name}</span>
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

<Sheet bind:open={sheetOpen} title={editingId ? "Edit Skill" : "Add Skill"} width="xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-4">
      <div class="rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 p-4">
        <h3 class="text-sm font-medium text-blue-800 dark:text-blue-300">What are skills?</h3>
        <p class="mt-1 text-xs text-blue-700 dark:text-blue-400">
          Skills are reusable prompt templates (SKILL.md files) that users invoke with slash commands (e.g. <code class="bg-blue-100 dark:bg-blue-900 px-1 rounded">/review</code>).
          Upload a Markdown file or paste content directly. The skill content is sent to all enterprise agents and written as <code class="bg-blue-100 dark:bg-blue-900 px-1 rounded">SKILL.md</code> files on disk.
          If your file has YAML frontmatter (<code class="bg-blue-100 dark:bg-blue-900 px-1 rounded">name</code>, <code class="bg-blue-100 dark:bg-blue-900 px-1 rounded">description</code>), those fields will be auto-populated.
        </p>
      </div>

      <div>
        <label for="skill-file" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Upload Skill File (optional)</label>
        <input
          id="skill-file"
          type="file"
          accept=".md,.txt"
          class="block w-full text-sm text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-medium file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100 dark:file:bg-blue-950 dark:file:text-blue-300"
          onchange={handleFileUpload}
        />
        <p class="mt-1 text-xs text-slate-400">Upload a .md or .txt file to auto-populate the fields below.</p>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="skill-name" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Name</label>
          <input
            id="skill-name"
            type="text"
            value={form.name}
            placeholder="e.g. review, deploy-check, test-plan"
            class="input-field font-mono"
            oninput={(e) => { form = { ...form, name: e.currentTarget.value } }}
          />
          <p class="mt-1 text-xs text-slate-400">
            Filesystem-safe identifier (letters, numbers, hyphens, underscores). Becomes the slash command name.
            {#if form.name && !isNameValid(form.name)}
              <span class="text-red-500 font-medium">Invalid: only a-z, 0-9, hyphens, and underscores allowed.</span>
            {/if}
          </p>
        </div>
        <div>
          <label for="skill-description" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Description</label>
          <input
            id="skill-description"
            type="text"
            value={form.description}
            placeholder="Brief description shown in skill listings"
            class="input-field"
            oninput={(e) => { form = { ...form, description: e.currentTarget.value } }}
          />
        </div>
      </div>

      <div>
        <label for="skill-content" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Content</label>
        <textarea
          id="skill-content"
          value={form.content}
          placeholder="Markdown content for the skill prompt template.&#10;&#10;Use $ARGUMENTS to reference user-provided arguments.&#10;&#10;Example:&#10;Review the following code for security vulnerabilities:&#10;$ARGUMENTS"
          rows="12"
          class="input-field font-mono text-sm"
          oninput={(e) => { form = { ...form, content: e.currentTarget.value } }}
        ></textarea>
        <p class="mt-1 text-xs text-slate-400">Markdown body of the SKILL.md file. Frontmatter is reconstructed automatically from the name and description fields above.</p>
      </div>

      <div class="flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.disabled}
          id="skill-disabled"
          onchange={() => { form = { ...form, disabled: !form.disabled } }}
        />
        <label for="skill-disabled" class="text-sm text-[var(--ellmgate-text)]">Disabled</label>
        <span class="text-xs text-slate-400">(skill will not be sent to agents)</span>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center gap-3 px-6 py-4">
      <button
        class="btn-primary"
        onclick={handleSave}
        disabled={saving || !isNameValid(form.name) || !form.description.trim() || !form.content.trim()}
      >
        {saving ? "Saving..." : editingId ? "Update" : "Create"}
      </button>
      <button class="btn-ghost" onclick={resetForm}>Cancel</button>
    </div>
  {/snippet}
</Sheet>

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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]"><span class="badge badge-green text-[10px]">Active</span> or <span class="badge badge-red text-[10px]">Disabled</span>. Toggle via the <strong>Disabled</strong> checkbox in the edit sheet.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Skills vs Commands</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p><strong class="text-[var(--ellmgate-text)]">Skills</strong> are SKILL.md prompt templates following the Agent Skills standard. Upload a <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">.md</code> file with optional YAML frontmatter to auto-populate fields.</p>
          <p><strong class="text-[var(--ellmgate-text)]">Commands</strong> (on the <a href="/commands" class="text-blue-600 dark:text-blue-400 hover:underline">Commands</a> page) are simpler slash-command templates with optional agent/model overrides and subtask mode. Use skills for reusable SKILL.md workflows; use commands for lightweight prompt shortcuts.</p>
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
          <li><a href="https://docs.ellmgate.ai/configure/skills/" target="_blank" rel="noopener noreferrer" class="text-blue-600 dark:text-blue-400 hover:underline">Ellmgate Skills Documentation</a> &mdash; Official guide to creating and using skills</li>
          <li><a href="https://github.com/skillmatic-ai/awesome-agent-skills" target="_blank" rel="noopener noreferrer" class="text-blue-600 dark:text-blue-400 hover:underline">Awesome Agent Skills</a> &mdash; Community curated list of skills and resources</li>
        </ul>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
