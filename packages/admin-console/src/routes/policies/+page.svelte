<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import Sheet from "#lib/components/Sheet.svelte"
  import { Plus, Trash2, CircleHelp, X, Shield } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import {
    policyTypes,
    SHELL_CATEGORIES,
    SHELL_TEMPLATES,
    EDIT_TEMPLATES,
    SENSITIVE_FILE_PATTERNS,
    defaultForm,
    formatPolicyTargets,
    formatRuleSummary,
  } from "#lib/permission-rules.ts"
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
  import { attachmentFormFromRules, attachmentFormPayload, defaultAttachmentForm, isAttachmentType } from "#lib/attachment-policy.ts"
  import { POLICY_ACTION_OPTIONS, isPolicyAction, type PolicyAction } from "#lib/policy-actions.ts"
  import PoliciesHelp from "./PoliciesHelp.svelte"
  import PolicyRuleIntentFields from "./PolicyRuleIntentFields.svelte"
  import PolicyTargetFields from "./PolicyTargetFields.svelte"
  import { assignableUsers, type DirectoryUser } from "#lib/role-form-lookups.ts"

  let policies: Policy[] = $state([])
  let availableRoles: RoleSummary[] = $state([])
  let availableUsers: DirectoryUser[] = $state([])
  let usersLoading = $state(true)
  let loading = $state(true)
  let saving = $state(false)
  let sheetOpen = $state(false)
  let editingId: string | null = $state(null)
  let editingStored: { type: string; ruleCount: number } | null = $state(null)
  let deleteConfirmId: string | null = $state(null)
  let showHelp = $state(false)
  let form: PolicyForm = $state(defaultForm())

  async function loadPolicies() {
    try {
      const response = await allPages("/api/v1/policies")
      if (response.ok) {
        const data = await response.json()
        policies = data.data ?? []
      }
    } catch {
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

  onMount(async () => {
    await Promise.all([loadPolicies(), loadRoles(), loadUsers()])
  })

  function resetForm() {
    form = defaultForm()
    sheetOpen = false
    editingId = null
    editingStored = null
    deleteConfirmId = null
    selectedCategories = new Set()
    categoryAction = "deny"
    selectedFilePatterns = new Set()
    filePatternAction = "deny"
  }

  function startEdit(policy: Policy) {
    editingId = policy.id
    editingStored = { type: policy.type, ruleCount: (policy.rules ?? []).length }
    sheetOpen = true
    const contentFilter = isContentFilterType(policy.type)
    const attachment = isAttachmentType(policy.type)
    form = {
      name: policy.name,
      type: policy.type as PolicyForm["type"],
      rules: contentFilter || attachment ? [] : (policy.rules ?? []).map((r) => ({ ...r })),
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
        addToast(errorMessageOf(err, "Save failed"), "error")
        return
      }

      const msg = editingId ? "Policy updated." : "Policy created."
      notifyGettingStartedChanged({ source: "task" })
      resetForm()
      loading = true
      await loadPolicies()
      addToast(msg)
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
  let selectedFilePatterns: Set<string> = $state(new Set())
  let filePatternAction: PolicyAction = $state("deny")
  const FILE_PATTERN_ACTIONS = POLICY_ACTION_OPTIONS.filter((option) => option.value !== "allow")

  function toggleCategory(id: string) {
    const next = new Set(selectedCategories)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    selectedCategories = next
  }

  function applyTemplate(categories: readonly string[]) {
    selectedCategories = new Set(categories)
  }

  function addCategoryRules() {
    if (selectedCategories.size === 0) return
    const newRules: PolicyRule[] = Array.from(selectedCategories).map((cat) => ({
      permission: `bash:${cat}`,
      pattern: "*",
      action: categoryAction,
    }))
    const existingKeys = new Set(form.rules.map((r) => `${r.permission}:${r.pattern}`))
    const dedupedRules = newRules.filter((r) => !existingKeys.has(`${r.permission}:${r.pattern}`))
    if (dedupedRules.length === 0) {
      addToast("All selected categories already have rules.", "warning")
      return
    }
    form = { ...form, rules: [...form.rules, ...dedupedRules] }
    selectedCategories = new Set()
  }

  function toggleFilePattern(id: string) {
    const next = new Set(selectedFilePatterns)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    selectedFilePatterns = next
  }

  function applyEditTemplate(template: typeof EDIT_TEMPLATES[number]) {
    const key = `${template.rule.permission}:${template.rule.pattern}`
    const existingKeys = new Set(form.rules.map((r) => `${r.permission}:${r.pattern}`))
    if (existingKeys.has(key)) {
      addToast("This rule already exists.", "warning")
      return
    }
    form = { ...form, rules: [...form.rules, { ...template.rule }] }
  }

  function addFilePatternRules() {
    if (selectedFilePatterns.size === 0) return
    const existingKeys = new Set(form.rules.map((r) => `${r.permission}:${r.pattern}`))
    const newRules: PolicyRule[] = Array.from(selectedFilePatterns)
      .map((id) => SENSITIVE_FILE_PATTERNS.find((p) => p.id === id))
      .filter((p): p is NonNullable<typeof p> => p != null)
      .filter((p) => !existingKeys.has(`edit:${p.pattern}`))
      .map((p) => ({ permission: "edit", pattern: p.pattern, action: filePatternAction }))
    if (newRules.length === 0) {
      addToast("All selected patterns already have rules.", "warning")
      return
    }
    form = { ...form, rules: [...form.rules, ...newRules] }
    selectedFilePatterns = new Set()
  }

</script>

<svelte:head>
  <title>Policies - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-start justify-between gap-4">
    <div class="min-w-0 flex-1">
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Policy Builder</h1>
      <p class="mt-1 max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">Define tool-access, file-edit, model-usage, content-filter and attachment policies. Control shell capabilities across bash, PowerShell, and cmd.exe. Require approval for file edits and protect sensitive files. Policies are scoped to roles, can add specific users as exceptions, or apply to all users.</p>
    </div>
    <div class="flex items-center gap-2 shrink-0 self-start">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure policies">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button class="btn-primary flex items-center gap-2 order-[900]" onclick={() => { resetForm(); sheetOpen = true }}><Plus class="h-4 w-4" /> Create Policy</button>
    </div>
  </div>

  <div class="card overflow-hidden">
    <div class="overflow-x-auto">
    <table class="data-table">
      <thead>
        <tr>
          <th>Name</th>
          <th>Type</th>
          <th>Rules</th>
          <th>Applies to</th>
          <th>Priority</th>
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {#if loading}
          <LoadingSkeleton colspan={7} columns={7} />
        {:else if policies.length === 0}
          <EmptyState icon={Shield} colspan={7} title="No policies configured" message="Create a policy to define tool/model access rules." />
        {:else}
          {#each policies as policy}
            <tr
              class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]"
              onclick={() => startEdit(policy)}
            >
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
              <td class="text-[var(--ellmgate-text-secondary)] text-sm">{formatRuleSummary(policy.rules, policy.type)}</td>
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
</div>

<Sheet bind:open={sheetOpen} title={editingId ? "Edit Policy" : "Create Policy"} width="xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-5">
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
        <div class="rounded-lg border border-red-200 dark:border-red-800/50 bg-red-50/40 dark:bg-red-950/10 p-3">
          <p class="text-xs text-red-700 dark:text-red-400">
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
          <p class="mt-1 text-xs text-slate-400">Higher priority policies are evaluated last and override lower priority ones.</p>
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

      {#if !isAttachmentType(form.type)}
      <PolicyTargetFields
        roles={availableRoles}
        selectedRoleIds={form.selectedRoleIds}
        users={availableUsers}
        {usersLoading}
        selectedUserIds={form.selectedUserIds}
        onRolesChange={(selectedRoleIds) => { form = { ...form, selectedRoleIds } }}
        onUsersChange={(selectedUserIds) => { form = { ...form, selectedUserIds } }}
      />
      {/if}

      {#if isAttachmentType(form.type)}
        <AttachmentPolicyEditor form={form.attachment} onchange={(attachment) => { form = { ...form, attachment } }} />
      {:else if isContentFilterType(form.type)}
        <ContentFilterRulesEditor rules={form.filterRules} onchange={(filterRules) => { form = { ...form, filterRules } }} />
      {:else}
      <div>
        <div class="flex items-center justify-between mb-2">
          <span class="text-sm font-medium text-[var(--ellmgate-text)]">Permission Rules</span>
          <button class="btn-ghost" onclick={addRule}>+ Add Rule</button>
        </div>

        {#if form.rules.length === 0}
          <div class="rounded-lg border border-dashed border-[var(--ellmgate-border)] p-6 text-center">
            <p class="text-sm text-[var(--ellmgate-text-secondary)]">No rules defined yet.</p>
            <p class="text-xs text-slate-400 mt-1">Click "Add Rule" to define permission/pattern/action tuples.</p>
          </div>
        {:else}
          <div class="grid grid-cols-[1fr_1fr_120px_40px] gap-2 mb-1 px-1">
            <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Permission</span>
            <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Pattern</span>
            <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Action</span>
            <span></span>
          </div>
          <div class="space-y-2">
            {#each form.rules as rule, i}
              <div class="rounded-md border border-[var(--ellmgate-border)] p-2 space-y-2">
                <div class="grid grid-cols-[1fr_1fr_120px_40px] gap-2 items-center">
                  <input
                    type="text"
                    value={rule.permission}
                    placeholder={getPermissionPlaceholder()}
                    class="input-field text-sm font-mono"
                    oninput={(e) => updateRule(i, "permission", e.currentTarget.value)}
                  />
                  {#if rule.intent}
                    <span
                      class="input-field text-sm font-mono text-slate-400 italic flex items-center"
                      title="Ignored once an intent is set — this rule matches via the path/URL/env glob below instead."
                    >
                      unused with intent
                    </span>
                  {:else}
                    <input
                      type="text"
                      value={rule.pattern}
                      placeholder={getPatternPlaceholder()}
                      class="input-field text-sm font-mono"
                      oninput={(e) => updateRule(i, "pattern", e.currentTarget.value)}
                    />
                  {/if}
                  <select
                    value={rule.action}
                    class="select-field text-sm"
                    onchange={(e) => updateRule(i, "action", e.currentTarget.value)}
                  >
                    {#each POLICY_ACTION_OPTIONS as option (option.value)}
                      <option value={option.value} title={option.description}>{option.label}</option>
                    {/each}
                  </select>
                  <button class="btn-ghost-destructive px-2 justify-self-center" onclick={() => removeRule(i)}>
                    &times;
                  </button>
                </div>
                  {#if form.type === "tool"}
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

      {/if}

      {#if form.type === "tool"}
        <div class="rounded-lg border border-[var(--ellmgate-border)] p-4 space-y-3">
          <div>
            <span class="text-sm font-medium text-[var(--ellmgate-text)]">Shell Capability Controls</span>
            <p class="text-xs text-slate-400 mt-0.5">Block categories of shell operations across bash, PowerShell, and cmd.exe. Categories are shell-agnostic — blocking a category catches all commands that achieve the same outcome, preventing LLM circumvention.</p>
            <div class="flex items-center gap-1.5 mt-1">
              <span class="inline-flex items-center rounded-full bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-2 py-0.5 text-[10px] font-medium text-[var(--ellmgate-text-secondary)]">bash / zsh / sh</span>
              <span class="inline-flex items-center rounded-full bg-blue-100 dark:bg-blue-900/30 px-2 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">PowerShell / pwsh</span>
              <span class="inline-flex items-center rounded-full bg-amber-100 dark:bg-amber-900/30 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">cmd.exe</span>
            </div>
          </div>

          <div class="flex flex-wrap gap-2">
            {#each SHELL_TEMPLATES as template}
              <button
                class="inline-flex items-center rounded-md border border-[var(--ellmgate-border)] px-2.5 py-1 text-xs font-medium text-[var(--ellmgate-text-secondary)] hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                title={template.description}
                onclick={() => applyTemplate(template.categories)}
              >
                {template.label}
              </button>
            {/each}
          </div>

          <div class="grid grid-cols-2 md:grid-cols-3 gap-1.5">
            {#each SHELL_CATEGORIES as cat}
              <label
                class="flex items-start gap-2 rounded-md px-2 py-1.5 cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)] transition-colors"
              >
                <input
                  type="checkbox"
                  checked={selectedCategories.has(cat.id)}
                  onchange={() => toggleCategory(cat.id)}
                  class="mt-0.5"
                />
                <div class="min-w-0">
                  <span class="text-sm font-medium text-[var(--ellmgate-text)]">{cat.label}</span>
                  <span class="block text-xs text-slate-400 truncate">{cat.description}</span>
                </div>
              </label>
            {/each}
          </div>

          {#if selectedCategories.size > 0}
            <div class="flex items-center gap-3 pt-1">
              <div class="flex items-center gap-2">
                <span class="text-xs text-slate-500">Action:</span>
                <select
                  value={categoryAction}
                  class="select-field text-sm max-w-[200px]"
                  onchange={(e) => { const next = e.currentTarget.value; if (isPolicyAction(next)) categoryAction = next }}
                >
                  {#each POLICY_ACTION_OPTIONS as option (option.value)}
                    <option value={option.value} title={option.description}>{option.label}</option>
                  {/each}
                </select>
              </div>
              <button
                class="btn-primary"
                onclick={addCategoryRules}
              >
                Add {selectedCategories.size} Category Rule{selectedCategories.size === 1 ? "" : "s"}
              </button>
              <button
                class="btn-ghost"
                onclick={() => { selectedCategories = new Set() }}
              >
                Clear
              </button>
            </div>
          {/if}
        </div>

        <div class="rounded-lg border border-amber-200 dark:border-amber-800/50 bg-amber-50/30 dark:bg-amber-950/10 p-4 space-y-3">
          <div>
            <span class="text-sm font-medium text-[var(--ellmgate-text)]">File Edit Controls</span>
            <p class="text-xs text-amber-600 dark:text-amber-400 mt-0.5">
              By default, agents can edit any file without approval. Use these controls to require review of file modifications and prevent uncontrolled code changes.
            </p>
          </div>

          <div class="flex flex-wrap gap-2">
            {#each EDIT_TEMPLATES as template}
              <button
                class="inline-flex items-center rounded-md border border-amber-300 dark:border-amber-700 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/30 transition-colors"
                title={template.description}
                onclick={() => applyEditTemplate(template)}
              >
                {template.label}
              </button>
            {/each}
          </div>

          <div>
            <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)] uppercase tracking-wide">Protect Sensitive Files</span>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-1.5 mt-2">
              {#each SENSITIVE_FILE_PATTERNS as fp}
                <label
                  class="flex items-start gap-2 rounded-md px-2 py-1.5 cursor-pointer hover:bg-amber-50 dark:hover:bg-amber-900/20 transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={selectedFilePatterns.has(fp.id)}
                    onchange={() => toggleFilePattern(fp.id)}
                    class="mt-0.5"
                  />
                  <div class="min-w-0">
                    <span class="text-sm font-medium text-[var(--ellmgate-text)]">{fp.label}</span>
                    <span class="block text-xs text-slate-400 truncate" title={fp.pattern}>{fp.pattern}</span>
                  </div>
                </label>
              {/each}
            </div>
          </div>

          {#if selectedFilePatterns.size > 0}
            <div class="flex items-center gap-3 pt-1">
              <div class="flex items-center gap-2">
                <span class="text-xs text-slate-500">Action:</span>
                <select
                  value={filePatternAction}
                  class="select-field text-sm max-w-[200px]"
                  onchange={(e) => { const next = e.currentTarget.value; if (isPolicyAction(next)) filePatternAction = next }}
                >
                  {#each FILE_PATTERN_ACTIONS as option (option.value)}
                    <option value={option.value} title={option.description}>{option.label}</option>
                  {/each}
                </select>
              </div>
              <button
                class="btn-primary"
                onclick={addFilePatternRules}
              >
                Add {selectedFilePatterns.size} Pattern Rule{selectedFilePatterns.size === 1 ? "" : "s"}
              </button>
              <button
                class="btn-ghost"
                onclick={() => { selectedFilePatterns = new Set() }}
              >
                Clear
              </button>
            </div>
          {/if}
        </div>
      {/if}

      {#if !isContentFilterType(form.type) && !isAttachmentType(form.type)}
      <div class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] border border-[var(--ellmgate-border)] p-4">
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">
          <strong>How rules work:</strong> Each rule is a (permission, pattern, action) tuple. The agent evaluates rules using "last match wins" semantics.
          Admin policies are appended last and always override user/project config. Use <code class="text-xs">*</code> as a wildcard pattern to match everything.
          {#if form.type === "tool"}
            <br /><strong>Shell categories</strong> use <code class="text-xs">bash:&lt;category&gt;</code> permission strings (e.g., <code class="text-xs">bash:file_delete</code>).
            These block entire classes of operations across bash, PowerShell, and cmd.exe — preventing LLMs from circumventing restrictions by switching shells or trying alternative commands.
            <br /><strong>File edit controls</strong> use the <code class="text-xs">edit</code> permission. All file modification tools (edit, write, patch, multiedit) are evaluated against this permission.
            The pattern field matches file paths (e.g., <code class="text-xs">*.env</code> blocks editing environment files).
          {/if}
        </p>
      </div>
      {/if}
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center gap-3 px-6 py-4">
      <button class="btn-primary" onclick={handleSave} disabled={saving || !form.name}>
        {saving ? "Saving..." : editingId ? "Update Policy" : "Create Policy"}
      </button>
      <button class="btn-ghost" onclick={resetForm}>Cancel</button>
    </div>
  {/snippet}
</Sheet>

<PoliciesHelp bind:open={showHelp} />
