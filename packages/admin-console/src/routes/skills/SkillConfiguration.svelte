<script lang="ts">
  import { Info } from "@lucide/svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"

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

  let loading = $state(true)
  let saving = $state(false)
  let editingId: string | null = $state(null)
  let form: SkillForm = $state({
    name: "",
    description: "",
    content: "",
    disabled: false,
  })

  function startEdit(s: Skill) {
    editingId = s.id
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
    if (saving) return
    formError = ""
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
        formError = errorMessageOf(err, "Save failed")
        return
      }

      addToast(editingId ? "Skill updated." : "Skill created.")
      baseline = snapshot
      await goto("/skills")
    } catch {
      formError = "Failed to save skill. Your changes have been kept."
    } finally {
      saving = false
    }
  }


  let { resourceId = null }: { resourceId?: string | null } = $props()
  let formError = $state("")
  let loadError = $state("")
  let baseline = $state("")
  const snapshot = $derived(JSON.stringify(form))
  const dirty = $derived(!loading && !loadError && snapshot !== baseline)
  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && navigation.to.url.search === page.url.search && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved skill settings?")) navigation.cancel()
  })
  async function loadData() {
    loading = true
    loadError = ""
    try {
      if (resourceId) {
        const response = await consoleFetch(`/api/v1/skills/${encodeURIComponent(resourceId)}`)
        if (!response.ok) throw new Error("load")
        startEdit((await response.json()).data)
      }
      baseline = snapshot
    } catch {
      loadError = "Skill settings could not be loaded. Retry before making changes."
    } finally {
      loading = false
    }
  }
  onMount(loadData)
  let section = $state("details")
  const sections = [{ id: "details", label: "Details" }, { id: "content", label: "Skill content" }, { id: "behavior", label: "Availability" }]
</script>
<svelte:head><title>{resourceId ? "Edit skill" : "Create skill"} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="mx-auto w-full max-w-6xl space-y-8 pb-6">
  <header class="space-y-3">
    <nav aria-label="Breadcrumb" class="flex flex-wrap items-center gap-2 text-sm text-[var(--muted-foreground)]"><a href="/skills" class="underline underline-offset-4">Back</a><span aria-hidden="true">/</span><span aria-current="page">{resourceId ? "Edit skill" : "Create skill"}</span></nav>
    <h1 class="text-2xl font-semibold">{resourceId ? "Edit skill" : "Create skill"}</h1>
    <p class="text-sm text-[var(--muted-foreground)]">Upload a skill file or write its instructions, then choose its availability.</p>
    {#if dirty}<p role="status" class="text-sm text-[var(--muted-foreground)]">Unsaved changes</p>{/if}
  </header>
  {#if loading}<p role="status">Loading settings…</p>
  {:else if loadError}<div role="alert" class="card space-y-4 p-6"><p>{loadError}</p><button class="btn-secondary" onclick={loadData}>Retry</button><a href="/skills" class="btn-ghost">Back</a></div>
  {:else}
    <div class="grid items-start gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
      <nav aria-label="Skill configuration sections" class="flex flex-wrap gap-2 lg:sticky lg:top-0 lg:flex-col">
        {#each sections as item}<button type="button" class="rounded-lg border px-4 py-3 text-left text-sm font-medium {section === item.id ? 'border-[var(--primary)] bg-[var(--muted)] text-[var(--primary)]' : 'border-transparent hover:bg-[var(--muted)]'}" aria-pressed={section === item.id} onclick={() => { section = item.id }}>{item.label}</button>{/each}
      </nav>
      <fieldset disabled={saving} class="min-w-0 space-y-6">
        <h2 class="text-xl font-semibold">{sections.find((item) => item.id === section)?.label}</h2>
    <div class="space-y-5" hidden={section !== "details"}>
      <div class="alert alert-info">
        <Info class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <h3 class="text-sm font-medium">What are skills?</h3>
          <p class="mt-1 text-xs">
            Skills are reusable prompt templates (SKILL.md files) that users invoke with slash commands (e.g. <code class="rounded bg-[color-mix(in_srgb,var(--ellmgate-info)_14%,transparent)] px-1">/review</code>).
            Upload a Markdown file or paste content directly. The skill content is sent to all enterprise agents and written as <code class="rounded bg-[color-mix(in_srgb,var(--ellmgate-info)_14%,transparent)] px-1">SKILL.md</code> files on disk.
            If your file has YAML frontmatter (<code class="rounded bg-[color-mix(in_srgb,var(--ellmgate-info)_14%,transparent)] px-1">name</code>, <code class="rounded bg-[color-mix(in_srgb,var(--ellmgate-info)_14%,transparent)] px-1">description</code>), those fields will be auto-populated.
          </p>
        </div>
      </div>

      <div>
        <label for="skill-file" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Upload Skill File (optional)</label>
        <input
          id="skill-file"
          type="file"
          accept=".md,.txt"
          class="block w-full text-sm text-[var(--ellmgate-text-secondary)] file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-medium file:bg-[color-mix(in_srgb,var(--ellmgate-primary)_12%,transparent)] file:text-[var(--ellmgate-text)] hover:file:bg-[color-mix(in_srgb,var(--ellmgate-primary)_20%,transparent)]"
          onchange={handleFileUpload}
        />
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Upload a .md or .txt file to auto-populate the fields below.</p>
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
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
            Filesystem-safe identifier (letters, numbers, hyphens, underscores). Becomes the slash command name.
            {#if form.name && !isNameValid(form.name)}
              <span class="font-medium text-[var(--ellmgate-error)]">Invalid: only a-z, 0-9, hyphens, and underscores allowed.</span>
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

    </div>
    <div class="space-y-5" hidden={section !== "content"}>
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
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Markdown body of the SKILL.md file. Frontmatter is reconstructed automatically from the name and description fields above.</p>
      </div>

    </div>
    <div class="space-y-5" hidden={section !== "behavior"}>
      <div class="flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.disabled}
          id="skill-disabled"
          onchange={() => { form = { ...form, disabled: !form.disabled } }}
        />
        <label for="skill-disabled" class="text-sm text-[var(--ellmgate-text)]">Disabled</label>
        <span class="text-xs text-[var(--ellmgate-text-secondary)]">(skill will not be sent to agents)</span>
      </div>
    </div>
      </fieldset>
    </div>
    <div class="mt-6 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      {#if formError}<p role="alert" class="w-full text-sm text-[var(--destructive)]">{formError}</p>{/if}
      <button
        class="btn-primary"
        onclick={handleSave}
        disabled={saving || !isNameValid(form.name) || !form.description.trim() || !form.content.trim()}
      >
        {saving ? "Saving..." : editingId ? "Save changes" : "Create skill"}
      </button>
      <button class="btn-ghost" onclick={() => goto("/skills") } disabled={saving}>Cancel</button>
    </div>
  {/if}
</div>
