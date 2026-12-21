<script lang="ts">
  import { beforeNavigate, goto } from "$app/navigation"
  import ConfigurationEditorPage from "#lib/components/ConfigurationEditorPage.svelte"
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import { AlertCircle, Plus, CircleHelp, Shield, Settings2 } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import {
    policyTypes,
    defaultForm,
    formatPolicyTargets,
    formatRuleSummary,
  } from "#lib/permission-rules.ts"
  import { CAPABILITY_OPTIONS, capabilityRules, mergeRules } from "#lib/policy-capability-rules.ts"
  import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
  import { policyOnBlock, storedControls } from "#lib/policy-controls/resolve.ts"
  import { ruleOverride, type EffectivePolicy } from "#lib/policy-controls/effective.ts"
  import { controlChips, paramProblem } from "#lib/policy-controls/controls-view.ts"
  import { ruleScopeLabel } from "#lib/policy-controls/surface-view.ts"
  import { POLICY_BLOCK_SETTINGS_PATH, settingsFromApi } from "#lib/policy-controls/block-settings-view.ts"
  import PolicyControlsPanel from "./PolicyControlsPanel.svelte"
  import PolicyOnBlockField from "./PolicyOnBlockField.svelte"
  import EffectiveResultPanel from "./EffectiveResultPanel.svelte"
  import PolicyOrderHandle from "./PolicyOrderHandle.svelte"
  import { displayOrder, isPriorityOrdered, movedTo, nextPriorityAfter, precedenceOrder } from "#lib/policy-order.ts"
  import type { PolicyRule, Policy, RoleSummary, PolicyForm } from "#lib/permission-rules.ts"
  import {
    contentFilterFormProblem,
    contentFilterFormRules,
    contentFilterPayloadRules,
    isContentFilterType,
    policyTypeChangeProblem,
  } from "#lib/content-filter-form.ts"
  import ContentFilterRulesEditor from "#lib/components/policies/ContentFilterRulesEditor.svelte"
  import AttachmentPolicyEditor from "#lib/components/policies/AttachmentPolicyEditor.svelte"
  import PagePreviewsCard from "#lib/components/policies/PagePreviewsCard.svelte"
  import { attachmentFormFromRules, attachmentFormPayload, defaultAttachmentForm, isAttachmentType } from "#lib/attachment-policy.ts"
  import { POLICY_ACTION_HELP, POLICY_ACTION_OPTIONS, displayedAction, isPolicyAction, type PolicyAction } from "#lib/policy-actions.ts"
  import PoliciesHelp from "./PoliciesHelp.svelte"
  import PolicyRuleIntentFields from "./PolicyRuleIntentFields.svelte"
  import PolicyTargetFields from "./PolicyTargetFields.svelte"
  import EditionLimitNote from "#lib/components/edition/EditionLimitNote.svelte"
  import { loadEditionLimit } from "#lib/edition-limit-client.ts"
  import { editionLimitView, type EditionLimitUsage } from "#lib/edition-limits.ts"
  import { assignableUsers, type DirectoryUser } from "#lib/role-form-lookups.ts"

  let policies: Policy[] = $state([])
  let editionLimit = $state<EditionLimitUsage | null>(null)
  const limitView = $derived(editionLimitView(editionLimit))

  async function refreshEditionLimit() {
    editionLimit = await loadEditionLimit(consoleFetch, "policies")
  }
  let availableRoles: RoleSummary[] = $state([])
  let availableUsers: DirectoryUser[] = $state([])
  let usersLoading = $state(true)
  let loading = $state(true)
  let saving = $state(false)
  let editingId: string | null = $state(null)
  let editingStored: { type: string; ruleCount: number } | null = $state(null)
  let deleteConfirmId: string | null = $state(null)
  let showHelp = $state(false)
  let form: PolicyForm = $state(defaultForm())
  let blockSettings: PolicyBlock.Settings = $state(PolicyBlock.DEFAULTS)
  let reordering = $state(false)
  let draggedId: string | null = $state(null)

  const canEdit = $derived(page.data.permissionFlags?.manage_security === true)
  const listed = $derived(displayOrder(policies))
  const orderedIds = $derived(precedenceOrder(policies).map((policy) => policy.id))

  async function saveOrder(next: string[]) {
    if (reordering || next.join() === orderedIds.join()) return
    reordering = true
    try {
      const response = await consoleFetch("/api/v1/policies/order", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ policyIds: next }),
      })
      if (!response.ok) {
        const err = await response.json().catch(() => null)
        const stale = err?.error?.code === "policy_order_stale"
        addToast(stale ? "The policy list changed since this page loaded. It has been reloaded; try again." : errorMessageOf(err, "Failed to reorder policies."), "error")
      } else {
        addToast("Policy order saved.")
      }
      await loadPolicies()
    } catch {
      addToast("Failed to reorder policies.", "error")
    } finally {
      reordering = false
    }
  }

  function moveBy(id: string, delta: number) {
    const from = orderedIds.indexOf(id)
    void saveOrder(movedTo(orderedIds, from, from + delta))
  }

  function dropOn(targetId: string) {
    const from = draggedId === null ? -1 : orderedIds.indexOf(draggedId)
    draggedId = null
    void saveOrder(movedTo(orderedIds, from, orderedIds.indexOf(targetId)))
  }

  function openCreate() {
    if (!editorId) { void goto("/policies/new"); return }
    resetForm()
    form = { ...form, priority: String(nextPriorityAfter(policies)) }
  }

  function priorityProblem(err: unknown): string | null {
    const error = typeof err === "object" && err !== null && "error" in err ? err.error : null
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "policy_priority_taken") return null
    const details = "details" in error && typeof error.details === "object" && error.details !== null ? error.details : {}
    const suggested = "suggestedPriority" in details ? details.suggestedPriority : undefined
    return `Another policy already has priority ${form.priority}. Each policy needs its own priority${typeof suggested === "number" ? `; ${suggested} is free` : ""}.`
  }

  async function loadPolicies() {
    try {
      const response = await allPages("/api/v1/policies")
      if (!response.ok && editorId) throw new Error("load")
      if (response.ok) {
        const data = await response.json()
        policies = data.data ?? []
      }
    } catch {
      if (editorId) editorError = "Configuration could not be loaded. Return to the list and try again."
      addToast("Failed to load policies.", "error")
    } finally {
      loading = false
    }
  }

  async function loadRoles() {
    try {
      const response = await consoleFetch("/api/v1/roles")
      if (response.ok) {
        const data = await response.json()
        availableRoles = (data.data ?? []).map((r: Record<string, unknown>) => ({
          id: r.id as string,
          name: r.name as string,
        }))
      }
    } catch {
    }
  }

  async function loadUsers() {
    try {
      const response = await allPages("/api/v1/users")
      if (response.ok) {
        const data = await response.json()
        availableUsers = assignableUsers(data.data ?? [])
      }
    } catch {
    } finally {
      usersLoading = false
    }
  }

  async function loadBlockSettings() {
    try {
      const response = await consoleFetch(POLICY_BLOCK_SETTINGS_PATH)
      if (response.ok) blockSettings = settingsFromApi(await response.json())
    } catch {
    }
  }

  onMount(async () => {
    await Promise.all([loadPolicies(), loadRoles(), loadUsers(), loadBlockSettings(), refreshEditionLimit()])
    initializeEditor()
  })

  const isToolPolicy = $derived(form.type === "tool")

  const effectivePolicies: EffectivePolicy[] = $derived([
    ...policies
      .filter((policy) => policy.id !== editingId)
      .map((policy) => ({
        name: policy.name,
        enabled: policy.enabled,
        roleIds: policy.roleIds ?? [],
        userIds: policy.userIds ?? [],
        priority: policy.priority,
        rules: policy.rules,
        controls: policy.controls ?? [],
        onBlock: policy.onBlock,
      })),
    {
      name: form.name || "This policy",
      enabled: form.enabled,
      roleIds: form.selectedRoleIds,
      userIds: form.selectedUserIds,
      priority: Number.parseInt(form.priority, 10) || 0,
      rules: form.rules,
      controls: form.controls,
      onBlock: form.onBlock,
    },
  ])

  function resetForm() {
    form = defaultForm()
    editingId = null
    editingStored = null
    deleteConfirmId = null
    selectedCategories = new Set()
    categoryAction = "deny"
  }

  function startEdit(policy: Policy) {
    if (!editorId) { void goto(`/policies/${encodeURIComponent(policy.id)}/edit`); return }
    editingId = policy.id
    editingStored = { type: policy.type, ruleCount: (policy.rules ?? []).length }
    const contentFilter = isContentFilterType(policy.type)
    const attachment = isAttachmentType(policy.type)
    form = {
      name: policy.name,
      type: policy.type as PolicyForm["type"],
      rules: contentFilter || attachment ? [] : (policy.rules ?? []).map((r) => ({ ...r })),
      controls: storedControls(policy.controls),
      onBlock: policyOnBlock(policy.onBlock),
      filterRules: contentFilter ? contentFilterFormRules(policy.rules) : [],
      attachment: attachment ? attachmentFormFromRules(policy.rules) : defaultAttachmentForm(),
      selectedRoleIds: policy.roleIds ?? [],
      selectedUserIds: policy.userIds ?? [],
      priority: String(policy.priority ?? 0),
      enabled: policy.enabled,
    }
  }

  function addRule() {
    const defaultPermission = form.type === "tool" ? "shell" : form.type === "file" ? "file" : form.type === "directory" ? "directory" : form.type === "model" ? "model" : ""
    form = {
      ...form,
      rules: [...form.rules, { permission: defaultPermission, pattern: "*", action: "ask" }],
    }
  }

  function removeRule(index: number) {
    form = { ...form, rules: form.rules.filter((_, i) => i !== index) }
  }

  function updateRule(index: number, field: keyof PolicyRule, value: string | undefined) {
    form = {
      ...form,
      rules: form.rules.map((r, i) => {
        if (i !== index) return r
        if (field === "intent" && (value === "" || value === undefined)) {
          const {
            intent: _i,
            pathPattern: _p,
            recursive: _rc,
            force: _fo,
            urlPattern: _u,
            envPattern: _e,
            ...rest
          } = r
          return rest
        }
        return { ...r, [field]: value }
      }),
    }
  }

  function updateRuleFlag(index: number, field: "recursive" | "force", value: boolean | undefined) {
    form = {
      ...form,
      rules: form.rules.map((r, i) => {
        if (i !== index) return r
        if (value === undefined) {
          const { [field]: _omit, ...rest } = r
          return rest as PolicyRule
        }
        return { ...r, [field]: value }
      }),
    }
  }

  async function handleSave() {
    saving = true
    try {
      const priority = parseInt(form.priority, 10)
      if (isNaN(priority) || priority < 0) {
        addToast("Priority must be a non-negative integer.", "error")
        return
      }

      const formProblem =
        (editingStored && policyTypeChangeProblem(editingStored.type, form.type, editingStored.ruleCount)) ||
        (isContentFilterType(form.type) ? contentFilterFormProblem(form.filterRules) : null)
      if (formProblem) {
        addToast(formProblem, "error")
        return
      }

      const controlProblem = isToolPolicy ? form.controls.map(paramProblem).find((problem) => problem !== null) : null
      if (controlProblem) {
        addToast(controlProblem, "error")
        return
      }

      const attachmentPayload = isAttachmentType(form.type) ? attachmentFormPayload(form.attachment) : null
      if (attachmentPayload && !attachmentPayload.ok) {
        addToast(attachmentPayload.problem, "error")
        return
      }

      const payload = {
        name: form.name,
        type: form.type,
        rules: attachmentPayload?.ok
          ? attachmentPayload.rules
          : isContentFilterType(form.type)
            ? contentFilterPayloadRules(form.filterRules)
            : form.rules.filter((r) => typeof r.permission === "string" && r.permission.trim()),
        ...(isToolPolicy ? { controls: form.controls, onBlock: form.onBlock } : { controls: [] }),
        roleIds: attachmentPayload ? [] : form.selectedRoleIds,
        userIds: attachmentPayload ? [] : form.selectedUserIds,
        priority,
        enabled: form.enabled,
      }

      const url = editingId ? `/api/v1/policies/${editingId}` : "/api/v1/policies"
      const method = editingId ? "PATCH" : "POST"

      const response = await consoleFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Save failed" }))
        addToast(priorityProblem(err) ?? errorMessageOf(err, "Save failed"), "error")
        return
      }

      addToast(editingId ? "Policy updated." : "Policy created.")
      notifyGettingStartedChanged({ source: "task" })
      await finishSave()
      return
    } catch {
      addToast("Failed to save policy.", "error")
    } finally {
      saving = false
    }
  }

  async function handleDelete(id: string) {
    try {
      const response = await consoleFetch(`/api/v1/policies/${id}`, {
        method: "DELETE",
      })
      if (response.ok) {
        policies = policies.filter((p) => p.id !== id)
        addToast("Policy deleted.")
        notifyGettingStartedChanged({ source: "task" })
        deleteConfirmId = null
        await refreshEditionLimit()
      } else {
        const err = await response.json().catch(() => ({ error: "Delete failed" }))
        addToast(errorMessageOf(err, "Delete failed"), "error")
      }
    } catch {
      addToast("Failed to delete policy.", "error")
    }
  }

  async function handleToggle(policy: Policy) {
    try {
      const response = await consoleFetch(`/api/v1/policies/${policy.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !policy.enabled }),
      })
      if (response.ok) {
        policies = policies.map((p) => p.id === policy.id ? { ...p, enabled: !p.enabled } : p)
      }
    } catch {
      addToast("Failed to toggle policy.", "error")
    }
  }

  function getPermissionPlaceholder(): string {
    switch (form.type) {
      case "tool": return "e.g. bash, edit, read, webfetch"
      case "file": return "e.g. edit (write/patch), read"
      case "directory": return "e.g. list, external_directory"
      case "model": return "not enforced yet — see the Model Usage note below"
      case "custom": return "e.g. custom_permission_name"
      case "content_filter": return ""
      case "attachment": return ""
    }
  }

  function getPatternPlaceholder(): string {
    switch (form.type) {
      case "tool": return "e.g. * (all), rm *, git push"
      case "file": return "e.g. *.env, secrets/*, **/*.key"
      case "directory": return "e.g. /etc/*, /home/user/*"
      case "model": return "e.g. claude-*, gpt-4*, *"
      case "custom": return "e.g. * (wildcard)"
      case "content_filter": return ""
      case "attachment": return ""
    }
  }

  let selectedCategories: Set<string> = $state(new Set())
  let categoryAction: PolicyAction = $state("deny")
  function toggleCategory(id: string) {
    const next = new Set(selectedCategories)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    selectedCategories = next
  }

  function addCategoryRules() {
    if (selectedCategories.size === 0) return
    const merged = mergeRules(form.rules, capabilityRules(selectedCategories, categoryAction))
    if (merged.added === 0) {
      addToast("All selected capabilities already have rules.", "warning")
      return
    }
    form = { ...form, rules: merged.rules }
    selectedCategories = new Set()
  }


  let { editorId = null }: { editorId?: string | null } = $props()
  let editorReady = $state(false)
  let editorError = $state("")
  let baseline = $state("")
  const snapshot = $derived(JSON.stringify(form))
  const dirty = $derived(editorReady && baseline !== snapshot)

  beforeNavigate((navigation) => {
    if (!editorId) return
    if (saving) { navigation.cancel(); return }
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved configuration changes?")) navigation.cancel()
  })

  async function finishSave() {
    baseline = snapshot
    saving = false
    await goto("/policies")
  }

  function initializeEditor() {
    if (!editorId || editorError) return
    if (editorId === "new") openCreate()
    else {
      const entry = policies.find((item) => item.id === editorId)
      if (!entry) {
        editorError = "This configuration could not be loaded. Return to the list and try again."
        return
      }
      startEdit(entry)
    }
    baseline = snapshot
    editorReady = true
  }

  function policySections(type: PolicyForm["type"]): { id: string; label: string }[] {
    return [
      { id: "details", label: "Details" },
      ...(isAttachmentType(type) ? [] : [{ id: "targets", label: "Who it applies to" }]),
      { id: "rules", label: "Rules and controls" },
    ]
  }
</script>

<svelte:head>
  <title>Policies - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

{#if !editorId}
<div class="space-y-6">
  <div class="flex items-start justify-between gap-4">
    <div class="min-w-0 flex-1">
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Policy Builder</h1>
      <p class="mt-1 max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">Define tool-access, file-edit, model-usage, content-filter and attachment policies. Control what agents can do, whether they use a tool or any shell. Require approval for file edits and protect sensitive files. Policies are scoped to roles, can add specific users as exceptions, or apply to all users.</p>
    </div>
    <div class="flex items-center gap-2 shrink-0 self-start">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure policies">
        <CircleHelp class="h-4 w-4" />
      </button>
      <a class="btn-secondary flex items-center gap-2" href="/policies/settings"><Settings2 class="h-4 w-4" strokeWidth={1.75} /> Policy settings</a>
      <button class="btn-primary flex items-center gap-2 order-[900]" disabled={limitView.addLocked} title={limitView.lockedLine ?? undefined} onclick={openCreate}><Plus class="h-4 w-4" /> Create Policy</button>
    </div>
  </div>
  <EditionLimitNote usage={editionLimit} />

  <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="policy-order-rule">
    <strong class="text-[var(--ellmgate-text)]">Policies are checked from the top; the first one that matches decides.</strong>
    Drag a policy to change which one wins. Organisation controls are a floor checked before this list: the strictest control applies whatever its position, and custom rules can only tighten it.
  </p>

  <div class="card overflow-hidden">
    <div class="overflow-x-auto">
    <table class="data-table">
      <thead>
        <tr>
          <th>Order</th>
          <th>Name</th>
          <th>Type</th>
          <th>Controls and rules</th>
          <th>Applies to</th>
          <th>Priority</th>
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {#if loading}
          <LoadingSkeleton colspan={8} columns={8} />
        {:else if policies.length === 0}
          <EmptyState icon={Shield} colspan={8} title="No policies configured" message="Create a policy to define tool/model access rules." />
        {:else}
          {#each listed as policy (policy.id)}
            {@const ordered = isPriorityOrdered(policy.type)}
            <tr
              class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)] {draggedId === policy.id ? 'opacity-50' : ''}"
              data-policy-row={policy.id}
              draggable={canEdit && ordered && !reordering}
              ondragstart={(event) => { draggedId = policy.id; event.dataTransfer?.setData("text/plain", policy.id) }}
              ondragend={() => { draggedId = null }}
              ondragover={(event) => { if (draggedId !== null && ordered) event.preventDefault() }}
              ondrop={(event) => { event.preventDefault(); if (ordered) dropOn(policy.id) }}
              onclick={() => startEdit(policy)}
            >
              <td class="w-[1%] whitespace-nowrap">
                {#if canEdit && ordered}
                  <PolicyOrderHandle
                    name={policy.name}
                    position={orderedIds.indexOf(policy.id)}
                    total={orderedIds.length}
                    busy={reordering}
                    onmove={(delta) => moveBy(policy.id, delta)}
                  />
                {/if}
              </td>
              <td class="font-medium text-[var(--ellmgate-text)]">{policy.name}</td>
              <td>
                <span class="badge {
                  policy.type === 'tool' ? 'badge-blue' :
                  policy.type === 'file' ? 'badge-amber' :
                  policy.type === 'directory' ? 'badge-amber' :
                  policy.type === 'model' ? 'badge-purple' :
                  policy.type === 'content_filter' ? 'badge-red' :
                  policy.type === 'attachment' ? 'badge-green' :
                  'badge-gray'
                }">
                  {policy.type}
                </span>
              </td>
              <td class="text-[var(--ellmgate-text-secondary)] text-sm">
                {#if policy.type === "tool" || policy.type === "tool_permission"}
                  {@const chips = controlChips(policy.controls)}
                  <div class="flex flex-wrap items-center gap-1">
                    {#each chips as chip (chip.id)}
                      <span class="badge badge-blue" title="{chip.label} control, version {chip.version}">{chip.label}</span>
                    {/each}
                    {#if (policy.rules ?? []).length > 0}
                      <span class="badge badge-gray" title={formatRuleSummary(policy.rules, policy.type)}>Custom rules</span>
                    {/if}
                    {#if chips.length === 0 && (policy.rules ?? []).length === 0}
                      <span>No controls or rules</span>
                    {/if}
                  </div>
                {:else}
                  {formatRuleSummary(policy.rules, policy.type)}
                {/if}
              </td>
              <td class="text-[var(--ellmgate-text-secondary)] text-sm max-w-[180px] truncate">{formatPolicyTargets(policy.roleIds ?? [], policy.userIds ?? [], availableRoles)}</td>
              <td class="text-[var(--ellmgate-text-secondary)] text-sm">{policy.priority}</td>
              <td>
                <button
                  class="badge cursor-pointer {policy.enabled ? 'badge-green' : 'badge-gray'}"
                  onclick={(e) => { e.stopPropagation(); handleToggle(policy) }}
                  title="Click to toggle"
                >
                  {policy.enabled ? "Enabled" : "Disabled"}
                </button>
              </td>
              <td>
                {#if deleteConfirmId === policy.id}
                  <button class="btn-destructive" onclick={(e) => { e.stopPropagation(); handleDelete(policy.id) }}>Confirm</button>
                  <button class="btn-ghost" onclick={(e) => { e.stopPropagation(); deleteConfirmId = null }}>Cancel</button>
                {:else}
                  <button class="btn-ghost-destructive" onclick={(e) => { e.stopPropagation(); deleteConfirmId = policy.id }}>Delete</button>
                {/if}
              </td>
            </tr>
          {/each}
        {/if}
      </tbody>
    </table>
    </div>
  </div>

  {#if page.data.licenseFeatureAccess?.documentRendering === "available"}
    <PagePreviewsCard />
  {/if}
</div>

{/if}

{#if editorId}
  {#if editorError}
    <p role="alert">{editorError}</p>
    <a class="btn-secondary" href="/policies">Back</a>
  {:else if !editorReady}
    <p role="status">Loading configuration…</p>
  {:else}
<ConfigurationEditorPage {dirty} sections={policySections(form.type)} backHref="/policies" title={editingId ? "Edit Policy" : "Create Policy"}>
  {#snippet content(active: string)}
    <div class="px-6 py-5">
      <div class="space-y-5" data-section="details" hidden={active !== "details"}>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="policy-name" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Policy Name</label>
          <input
            type="text"
            id="policy-name"
            value={form.name}
            placeholder="e.g. Block shell access, Allow read-only"
            class="input-field"
            oninput={(e) => { form = { ...form, name: e.currentTarget.value } }}
          />
        </div>
        <div>
          <label for="policy-type" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Policy Type</label>
          <select
            id="policy-type"
            value={form.type}
            class="select-field"
            onchange={(e) => { form = { ...form, type: e.currentTarget.value as PolicyForm["type"] } }}
          >
            {#each policyTypes as pt}
              <option value={pt.value}>{pt.label} - {pt.description}</option>
            {/each}
          </select>
        </div>
      </div>

      {#if form.type === "model"}
        <div class="alert alert-error" role="status">
          <AlertCircle class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <p class="text-xs text-[var(--ellmgate-text)]">
            <strong>Not enforced yet.</strong> The agent runtime has no permission check keyed on model selection — rules saved under this type are stored but never evaluated. Model access is currently controlled on the <a href="/models" class="underline">Models</a> page (per-model role allow-list), not here.
          </p>
        </div>
      {/if}

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="policy-priority" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Priority</label>
          <input
            type="number"
            id="policy-priority"
            value={form.priority}
            placeholder="0"
            min="0"
            class="input-field max-w-[200px]"
            oninput={(e) => { form = { ...form, priority: e.currentTarget.value } }}
          />
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Each policy needs its own priority; a higher priority puts the policy higher in the list. Policies are checked from the top and the first one that matches decides, so drag policies in the list to reorder them.</p>
        </div>
        <div class="flex items-end pb-3">
          <div class="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.enabled}
              id="policy-enabled"
              onchange={() => { form = { ...form, enabled: !form.enabled } }}
            />
            <label for="policy-enabled" class="text-sm text-[var(--ellmgate-text)]">Enabled</label>
          </div>
        </div>
      </div>

      </div>

      {#if !isAttachmentType(form.type)}
      <div class="space-y-5" data-section="targets" hidden={active !== "targets"}>
      <PolicyTargetFields
        roles={availableRoles}
        selectedRoleIds={form.selectedRoleIds}
        users={availableUsers}
        {usersLoading}
        selectedUserIds={form.selectedUserIds}
        onRolesChange={(selectedRoleIds) => { form = { ...form, selectedRoleIds } }}
        onUsersChange={(selectedUserIds) => { form = { ...form, selectedUserIds } }}
      />
      </div>
      {/if}

      <div class="space-y-5" data-section="rules" hidden={active !== "rules"}>
      {#if isAttachmentType(form.type)}
        <AttachmentPolicyEditor form={form.attachment} onchange={(attachment) => { form = { ...form, attachment } }} />
      {:else if isContentFilterType(form.type)}
        <ContentFilterRulesEditor rules={form.filterRules} onchange={(filterRules) => { form = { ...form, filterRules } }} />
      {:else}
      {#if isToolPolicy}
        <div class="rounded-xl border border-[var(--ellmgate-border)] p-4">
          <PolicyControlsPanel controls={form.controls} onchange={(controls) => { form = { ...form, controls } }} />
        </div>
      {/if}

      <div class="space-y-2">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <h3 class="text-sm font-semibold text-[var(--ellmgate-text)]">{isToolPolicy ? "Custom rules" : "Permission rules"}</h3>
            {#if isToolPolicy}
              <p class="mt-0.5 max-w-2xl text-xs text-[var(--ellmgate-text-secondary)]">Your own permission, pattern and action rules, checked after the organisation controls. They can only tighten what the controls allow. Hand-written rules match what they name and nothing more, so keeping them complete is the administrator's responsibility.</p>
            {/if}
            <p class="mt-0.5 max-w-2xl text-xs text-[var(--ellmgate-text-secondary)]">{POLICY_ACTION_HELP}</p>
          </div>
          <button class="btn-ghost shrink-0" onclick={addRule}>+ Add Rule</button>
        </div>

        {#if form.rules.length === 0}
          <div class="rounded-lg border border-dashed border-[var(--ellmgate-border)] p-6 text-center">
            <p class="text-sm text-[var(--ellmgate-text-secondary)]">No rules defined yet.</p>
            <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1">Click "Add Rule" to define permission/pattern/action tuples.</p>
          </div>
        {:else}
          <div class="hidden md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_120px_40px] gap-2 mb-1 px-1">
            <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Permission</span>
            <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Pattern</span>
            <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Action</span>
            <span></span>
          </div>
          <div class="space-y-2">
            {#each form.rules as rule, i}
              {@const overriddenBy = isToolPolicy ? ruleOverride(rule, { controls: form.controls }) : null}
              {@const scope = isToolPolicy ? ruleScopeLabel(rule) : null}
              <div class="rounded-md border border-[var(--ellmgate-border)] p-2 space-y-2" data-custom-rule={i}>
                <div class="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_120px_40px] gap-2 items-center">
                  <input
                    type="text"
                    value={rule.permission}
                    placeholder={getPermissionPlaceholder()}
                    aria-label="Permission"
                    class="input-field text-sm font-mono"
                    oninput={(e) => updateRule(i, "permission", e.currentTarget.value)}
                  />
                  {#if rule.intent}
                    <span
                      class="input-field text-sm font-mono text-[var(--ellmgate-text-secondary)] italic flex items-center"
                      title="Ignored once an intent is set — this rule matches via the path/URL/env glob below instead."
                    >
                      unused with intent
                    </span>
                  {:else}
                    <input
                      type="text"
                      value={rule.pattern}
                      placeholder={getPatternPlaceholder()}
                      aria-label="Pattern"
                      class="input-field text-sm font-mono"
                      oninput={(e) => updateRule(i, "pattern", e.currentTarget.value)}
                    />
                  {/if}
                  <select
                    value={displayedAction(rule.action)}
                    class="select-field text-sm"
                    aria-label="Action"
                    onchange={(e) => updateRule(i, "action", e.currentTarget.value)}
                  >
                    {#each POLICY_ACTION_OPTIONS as option (option.value)}
                      <option value={option.value} title={option.description}>{option.label}</option>
                    {/each}
                  </select>
                  <button class="btn-ghost-destructive px-2 justify-self-center" aria-label="Remove rule" title="Remove rule" onclick={() => removeRule(i)}>
                    &times;
                  </button>
                </div>
                {#if scope}
                  <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]" data-rule-scope={i}>{scope}</p>
                {/if}
                {#if overriddenBy}
                  <p class="text-xs"><span class="badge badge-amber">Overridden by {overriddenBy}</span></p>
                {/if}
                {#if isToolPolicy}
                  <PolicyRuleIntentFields
                    {rule}
                    onupdate={(field, value) => updateRule(i, field, value)}
                    onflag={(field, value) => updateRuleFlag(i, field, value)}
                  />
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </div>

      {#if isToolPolicy}
        <details class="rounded-lg border border-[var(--ellmgate-border)] p-4">
          <summary class="cursor-pointer select-none text-sm font-medium text-[var(--ellmgate-text)]">Add capability rules</summary>
          <p class="mt-2 text-xs text-[var(--ellmgate-text-secondary)]">Adds custom <code class="text-xs">capability:&lt;name&gt;</code> rules. Prefer an organisation control: a custom capability rule matches only that capability and does not refuse commands the engine cannot check.</p>
          <div class="mt-3 grid grid-cols-2 md:grid-cols-3 gap-1.5">
            {#each CAPABILITY_OPTIONS as cat}
              <label class="flex items-start gap-2 rounded-md px-2 py-1.5 cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)] transition-colors">
                <input type="checkbox" checked={selectedCategories.has(cat.id)} onchange={() => toggleCategory(cat.id)} class="mt-0.5" />
                <span class="min-w-0">
                  <span class="block text-sm font-medium text-[var(--ellmgate-text)]">{cat.label}</span>
                  <span class="block text-xs text-[var(--ellmgate-text-secondary)] truncate">{cat.description}</span>
                </span>
              </label>
            {/each}
          </div>
          {#if selectedCategories.size > 0}
            <div class="flex items-center gap-3 pt-3">
              <select
                value={categoryAction}
                class="select-field max-w-[200px]"
                aria-label="Action for the capability rules"
                onchange={(e) => { const next = e.currentTarget.value; if (isPolicyAction(next)) categoryAction = next }}
              >
                {#each POLICY_ACTION_OPTIONS as option (option.value)}
                  <option value={option.value} title={option.description}>{option.label}</option>
                {/each}
              </select>
              <button class="btn-secondary" onclick={addCategoryRules}>
                Add {selectedCategories.size} capability rule{selectedCategories.size === 1 ? "" : "s"}
              </button>
              <button class="btn-ghost" onclick={() => { selectedCategories = new Set() }}>Clear</button>
            </div>
          {/if}
        </details>

        {#if blockSettings.allowPolicyOverride}
          <PolicyOnBlockField
            value={form.onBlock}
            deploymentDefault={blockSettings.default}
            onchange={(onBlock) => { form = { ...form, onBlock } }}
          />
        {/if}

        <EffectiveResultPanel
          policies={effectivePolicies}
          roles={availableRoles}
          users={availableUsers}
          permissionFlags={page.data.permissionFlags}
        />
      {/if}
      {/if}

      {#if !isContentFilterType(form.type) && !isAttachmentType(form.type)}
      <div class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] border border-[var(--ellmgate-border)] p-4">
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">
          <strong>How rules work:</strong> Each rule is a (permission, pattern, action) tuple. The agent evaluates rules using "last match wins" semantics.
          Admin policies are appended last and always override user/project config. Use <code class="text-xs">*</code> as a wildcard pattern to match everything.
          {#if form.type === "tool"}
            <br /><strong>Organisation controls</strong> are checked first, across every policy that applies, and the strictest wins whatever the priority. Custom rules come after and can only tighten.
            <br /><strong>Capabilities</strong> use <code class="text-xs">capability:&lt;name&gt;</code> permission strings (e.g., <code class="text-xs">capability:file_delete</code>).
            A capability rule covers the agent's file tools and every shell, so switching shell or tool does not get around it. Older <code class="text-xs">bash:&lt;name&gt;</code> rules mean the same thing.
            <br /><strong>Sensitive files</strong> are best protected with the Protect sensitive files control; a custom write or delete intent rule on a path pattern (e.g., <code class="text-xs">*.env</code>) applies to file tools and shell commands alike.
            <br /><strong>Hand-written rules</strong> such as <code class="text-xs">bash</code> with pattern <code class="text-xs">rm -rf *</code> match the command text exactly as written, in the shell you wrote them for.
          {/if}
        </p>
      </div>
      {/if}
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center gap-3 px-6 py-4">
      <button class="btn-primary" onclick={handleSave} disabled={saving || !form.name}>
        {saving ? "Saving..." : editingId ? "Update Policy" : "Create Policy"}
      </button>
      <button class="btn-ghost" onclick={() => goto("/policies")}>Cancel</button>
    </div>
  {/snippet}
</ConfigurationEditorPage>
  {/if}
{/if}

<PoliciesHelp bind:open={showHelp} />
