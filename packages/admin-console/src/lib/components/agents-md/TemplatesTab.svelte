<script lang="ts">
  import { Plus, Pencil, Trash2 } from "@lucide/svelte"
  import Badge from "#lib/components/Badge.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import AssistantMarkdown from "#lib/components/assistant/AssistantMarkdown.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { requestJson, sendJson } from "./api"
  import { AgentsMdViews } from "@vindcom/platform-core/schemas/agents-md-views"
  import {
    EMPTY_TEMPLATE_FORM,
    STARTER_CONTENT,
    byteCounter,
    shortSha,
    templateFormErrors,
    templateRequestBody,
    type TemplateForm,
    type TemplateSummary,
  } from "./agents-md-form"

  let {
    templates,
    loading,
    onchanged,
  }: { templates: TemplateSummary[]; loading: boolean; onchanged: () => void } = $props()

  let sheetOpen = $state(false)
  let form: TemplateForm = $state(EMPTY_TEMPLATE_FORM)
  let mode: "edit" | "preview" = $state("edit")
  let saving = $state(false)
  let confirmOpen = $state(false)
  let pendingDelete: TemplateSummary | null = $state(null)

  const counter = $derived(byteCounter(form.content))
  const errors = $derived(templateFormErrors(form))
  const canSave = $derived(!saving && errors.length === 0)

  function openCreate() {
    form = { ...EMPTY_TEMPLATE_FORM, content: STARTER_CONTENT, isDefault: templates.length === 0 }
    mode = "edit"
    sheetOpen = true
  }

  async function openEdit(template: TemplateSummary) {
    const result = await requestJson(AgentsMdViews.TemplateDetail, `/api/v1/agents-md/templates/${template.id}`)
    if (!result.ok) {
      addToast(result.error, "error")
      return
    }
    form = {
      id: result.data.id,
      name: result.data.name,
      description: result.data.description,
      content: result.data.content,
      isDefault: result.data.isDefault,
    }
    mode = "edit"
    sheetOpen = true
  }

  async function save() {
    if (!canSave) return
    saving = true
    const url = form.id ? `/api/v1/agents-md/templates/${form.id}` : "/api/v1/agents-md/templates"
    const result = await sendJson(url, form.id ? "PATCH" : "POST", templateRequestBody(form))
    saving = false
    if (!result.ok) {
      addToast(result.error, "error")
      return
    }
    addToast(form.id ? "Template saved. Agents pick up the change on their next config refresh." : "Template created.")
    sheetOpen = false
    onchanged()
  }

  function askDelete(template: TemplateSummary) {
    pendingDelete = template
    confirmOpen = true
  }

  async function confirmDelete() {
    const target = pendingDelete
    pendingDelete = null
    if (!target) return
    const result = await sendJson(`/api/v1/agents-md/templates/${target.id}`, "DELETE")
    if (!result.ok) {
      addToast(result.error, "error")
      return
    }
    addToast(`Deleted ${target.name}.`)
    onchanged()
  }
</script>

<div class="space-y-4">
  <div class="flex items-center justify-between gap-4">
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">
      Templates are written to the top of each user's git repository as AGENTS.md. Edits users make to the file are
      replaced on the next sync.
    </p>
    <button class="btn-primary flex items-center gap-2" onclick={openCreate} data-testid="agents-md-new-template">
      <Plus class="h-4 w-4" />
      New template
    </button>
  </div>

  <DataTable {loading} empty={templates.length === 0} emptyMessage="No AGENTS.md templates yet." columns={6}>
    {#snippet header()}
      <tr>
        <th>Name</th>
        <th>Size</th>
        <th>Fingerprint</th>
        <th>Assigned to</th>
        <th>Default</th>
        <th>Actions</th>
      </tr>
    {/snippet}
    {#each templates as template (template.id)}
      <tr>
        <td>
          <div class="font-medium text-[var(--ellmgate-text)]">{template.name}</div>
          {#if template.description}
            <div class="text-xs text-[var(--ellmgate-text-secondary)]">{template.description}</div>
          {/if}
        </td>
        <td class="text-sm">{template.bytes.toLocaleString("en-AU")} bytes</td>
        <td class="font-mono text-xs">{shortSha(template.contentSha256)}</td>
        <td class="text-sm">{template.userAssignments} users, {template.roleAssignments} roles</td>
        <td>
          {#if template.isDefault}<Badge variant="green">Default</Badge>{/if}
        </td>
        <td>
          <div class="flex gap-2">
            <button class="btn-ghost flex items-center gap-1" onclick={() => openEdit(template)}>
              <Pencil class="h-3 w-3" />
              Edit
            </button>
            <button class="btn-ghost-destructive flex items-center gap-1" onclick={() => askDelete(template)}>
              <Trash2 class="h-3 w-3" />
              Delete
            </button>
          </div>
        </td>
      </tr>
    {/each}
  </DataTable>
</div>

<Sheet bind:open={sheetOpen} title={form.id ? "Edit AGENTS.md template" : "New AGENTS.md template"} width="3xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-4">
      <div>
        <label for="agents-md-name" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Name</label>
        <input id="agents-md-name" class="input-field w-full" maxlength="128" bind:value={form.name} />
      </div>
      <div>
        <label for="agents-md-description" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">
          Description
        </label>
        <input id="agents-md-description" class="input-field w-full" maxlength="512" bind:value={form.description} />
      </div>
      <div class="flex items-center justify-between">
        <div role="tablist" class="flex gap-2">
          <button role="tab" aria-selected={mode === "edit"} class={mode === "edit" ? "btn-secondary" : "btn-ghost"} onclick={() => (mode = "edit")}>Edit</button>
          <button role="tab" aria-selected={mode === "preview"} class={mode === "preview" ? "btn-secondary" : "btn-ghost"} onclick={() => (mode = "preview")}>Preview</button>
        </div>
        <span class={counter.over ? "text-xs text-[var(--ellmgate-error)]" : "text-xs text-[var(--ellmgate-text-secondary)]"} data-testid="agents-md-byte-counter">
          {counter.label}
        </span>
      </div>
      {#if mode === "edit"}
        <textarea
          aria-label="AGENTS.md content"
          class="input-field w-full font-mono text-xs min-h-[24rem]"
          spellcheck="false"
          bind:value={form.content}
        ></textarea>
      {:else}
        <div class="card p-4 min-h-[24rem] overflow-auto">
          <AssistantMarkdown text={form.content} />
        </div>
      {/if}
      <div class="flex items-center gap-3">
        <Toggle bind:checked={form.isDefault} label="Organisation default" />
        <span class="text-sm text-[var(--ellmgate-text)]">Organisation default</span>
      </div>
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">
        The default applies to anyone without a user or role assignment. Only one template can be the default.
      </p>
      {#if errors.length > 0 && (form.name || form.content)}
        <ul class="text-xs text-[var(--ellmgate-error)] list-disc pl-5">
          {#each errors as error}<li>{error}</li>{/each}
        </ul>
      {/if}
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex gap-3 px-6 py-4">
      <button class="btn-primary" disabled={!canSave} onclick={save}>{saving ? "Saving" : "Save"}</button>
      <button class="btn-ghost" onclick={() => (sheetOpen = false)}>Cancel</button>
    </div>
  {/snippet}
</Sheet>

<ConfirmDialog
  bind:open={confirmOpen}
  title="Delete template"
  message={`Delete ${pendingDelete?.name ?? "this template"}? Its user and role assignments are removed too. Files already written to repositories stay in place.`}
  confirmLabel="Delete"
  onconfirm={confirmDelete}
  oncancel={() => (pendingDelete = null)}
/>
