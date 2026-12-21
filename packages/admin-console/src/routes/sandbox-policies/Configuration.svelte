<script lang="ts">
  import { beforeNavigate, goto } from "$app/navigation"
  import ConfigurationEditorPage from "#lib/components/ConfigurationEditorPage.svelte"
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { CircleHelp, X, Plus } from "@lucide/svelte"
  import { effectiveNetworkStatus } from "#lib/sandbox-policy-network.ts"

  type Scope = "hostname" | "group" | "user"
  type Mode = "off" | "workspace" | "strict"

  interface SandboxPolicy {
    id: string
    tenantId: string
    scope: Scope
    scopeId: string
    mode: Mode
    allowNetwork: boolean
    allowHosts: string[]
    allowPaths: string[]
    reason: string | null
    createdBy: string | null
    createdByEmail: string | null
    createdAt: string
    updatedAt: string
  }

  interface UserSummary {
    id: string
    idpUserId: string
    email: string
    displayName: string
  }

  interface RoleSummary {
    id: string
    name: string
  }

  interface FormState {
    scope: Scope
    scopeId: string
    mode: Mode
    allowNetwork: boolean
    allowHostsText: string
    allowPathsText: string
    reason: string
  }

  function defaultForm(): FormState {
    return {
      scope: "user",
      scopeId: "",
      mode: "off",
      allowNetwork: false,
      allowHostsText: "",
      allowPathsText: "",
      reason: "",
    }
  }

  let policies: SandboxPolicy[] = $state([])
  let availableUsers: UserSummary[] = $state([])
  let availableRoles: RoleSummary[] = $state([])
  let loading = $state(true)
  let saving = $state(false)
  let editingId: string | null = $state(null)
  let confirmDeleteId: string | null = $state(null)
  let showHelp = $state(false)
  let form: FormState = $state(defaultForm())

  const userLookup = $derived(
    new Map(availableUsers.flatMap((u) => [
      [u.id, u] as const,
      [u.idpUserId, u] as const,
    ])),
  )
  const roleLookup = $derived(new Map(availableRoles.map((r) => [r.id, r])))

  const formHasAllowedHosts = $derived(splitLines(form.allowHostsText).length > 0)
  const formNetworkNote = $derived.by(() => {
    if (formHasAllowedHosts) {
      return "Only the hosts listed below can be reached. Everything else is blocked, in both Workspace and Strict mode."
    }
    if (form.mode === "off") {
      return "Has no effect: sandboxing is off, so nothing is restricted."
    }
    return form.allowNetwork
      ? "All outbound network access is permitted."
      : "All outbound network access is blocked, in both Workspace and Strict mode."
  })

  async function loadPolicies(): Promise<void> {
    try {
      const response = await consoleFetch("/api/v1/sandbox-policies")
      if (!response.ok && editorId) throw new Error("load")
      if (response.ok) {
        const data = await response.json()
        policies = (data.data ?? []) as SandboxPolicy[]
      } else {
        if (editorId) editorError = "Configuration could not be loaded. Return to the list and try again."
        const err = await response.json().catch(() => ({ error: "Failed to load policies" }))
        addToast(errorMessageOf(err, "Failed to load sandbox policies."), "error")
      }
    } catch {
      if (editorId) editorError = "Configuration could not be loaded. Return to the list and try again."
      addToast("Failed to load sandbox policies.", "error")
    } finally {
      loading = false
    }
  }

  async function loadUsers(): Promise<void> {
    try {
      const response = await allPages("/api/v1/users")
      if (!response.ok) return
      const data = await response.json()
      const rows = (data.data ?? []) as Array<{ id: string; idpUserId: string; email: string; displayName: string }>
      availableUsers = rows.map((u) => ({ id: u.id, idpUserId: u.idpUserId, email: u.email, displayName: u.displayName }))
    } catch {
    }
  }

  async function loadRoles(): Promise<void> {
    try {
      const response = await consoleFetch("/api/v1/roles")
      if (!response.ok) return
      const data = await response.json()
      const rows = (data.data ?? []) as Array<{ id: string; name: string }>
      availableRoles = rows.map((r) => ({ id: r.id, name: r.name }))
    } catch {
    }
  }

  onMount(async () => {
    await Promise.all([loadPolicies(), loadUsers(), loadRoles()])
    initializeEditor()
  })

  function resetForm(): void {
    form = defaultForm()
    editingId = null
  }

  function openCreate(): void {
    if (!editorId) { void goto("/sandbox-policies/new"); return }
    resetForm()
  }

  function startEdit(policy: SandboxPolicy): void {
    if (!editorId) { void goto(`/sandbox-policies/${encodeURIComponent(policy.id)}/edit`); return }
    editingId = policy.id
    form = {
      scope: policy.scope,
      scopeId: policy.scopeId,
      mode: policy.mode,
      allowNetwork: policy.allowNetwork,
      allowHostsText: (policy.allowHosts ?? []).join("\n"),
      allowPathsText: (policy.allowPaths ?? []).join("\n"),
      reason: policy.reason ?? "",
    }
  }

  function splitLines(raw: string): string[] {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  }

  async function handleSave(): Promise<void> {
    if (!form.scopeId.trim()) {
      addToast("Select or enter a scope target first.", "error")
      return
    }

    saving = true
    try {
      const payload = {
        scope: form.scope,
        scopeId: form.scopeId.trim(),
        mode: form.mode,
        allowNetwork: form.allowNetwork,
        allowHosts: splitLines(form.allowHostsText),
        allowPaths: splitLines(form.allowPathsText),
        reason: form.reason.trim() ? form.reason.trim() : undefined,
      }

      const url = editingId ? `/api/v1/sandbox-policies/${editingId}` : "/api/v1/sandbox-policies"
      const method = editingId ? "PATCH" : "POST"
      const response = await consoleFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Save failed" }))
        addToast(errorMessageOf(err, "Failed to save policy."), "error")
        return
      }

      addToast(editingId ? "Sandbox policy updated." : "Sandbox policy created.")
      await finishSave()
      return
    } catch {
      addToast("Failed to save sandbox policy.", "error")
    } finally {
      saving = false
    }
  }

  async function handleDelete(id: string): Promise<void> {
    try {
      const response = await consoleFetch(`/api/v1/sandbox-policies/${id}`, { method: "DELETE" })
      if (response.ok) {
        policies = policies.filter((p) => p.id !== id)
        addToast("Sandbox policy deleted.")
      } else {
        const err = await response.json().catch(() => ({ error: "Delete failed" }))
        addToast(errorMessageOf(err, "Failed to delete policy."), "error")
      }
    } catch {
      addToast("Failed to delete sandbox policy.", "error")
    } finally {
      confirmDeleteId = null
    }
  }

  function formatScopeTarget(policy: SandboxPolicy): string {
    switch (policy.scope) {
      case "user": {
        const user = userLookup.get(policy.scopeId)
        return user ? `${user.displayName} <${user.email}>` : `⚠ No matching user (${policy.scopeId})`
      }
      case "group": {
        const role = roleLookup.get(policy.scopeId)
        return role ? role.name : `⚠ No matching role (${policy.scopeId})`
      }
      case "hostname":
      default:
        return policy.scopeId
    }
  }

  function formatDate(iso: string): string {
    try {
      return new Date(iso).toLocaleString()
    } catch {
      return iso
    }
  }

  const SCOPE_OPTIONS: Array<{ value: Scope; label: string; hint: string }> = [
    { value: "user", label: "User", hint: "Apply to a specific user" },
    { value: "group", label: "Role", hint: "Apply to everyone who holds a role" },
    { value: "hostname", label: "Hostname", hint: "Apply to a specific machine" },
  ]

  const MODE_OPTIONS: Array<{ value: Mode; label: string; hint: string }> = [
    { value: "off", label: "Off", hint: "No sandboxing: commands run with the user's full privileges" },
    { value: "workspace", label: "Workspace", hint: "Writes confined to the project. Reads stay open. The network toggle below decides whether commands reach the network" },
    { value: "strict", label: "Strict", hint: "Writes AND reads confined to the project. The network toggle below decides whether commands reach the network" },
  ]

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
    await goto("/sandbox-policies")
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
</script>

<svelte:head>
  <title>Sandbox Policies - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

{#if !editorId}
<div class="space-y-6">
  <PageHeader
    title="Sandbox Policies"
    description="Control how spawned shell commands are isolated on agent machines. Policies apply by hostname, role, or user — whichever is most restrictive wins."
  >
    {#snippet actions()}
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure sandbox policies">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button class="btn-primary flex shrink-0 items-center gap-2 whitespace-nowrap order-[900]" onclick={openCreate}><Plus class="h-4 w-4" /> Create Policy</button>
    {/snippet}
  </PageHeader>

  <DataTable
    loading={loading}
    empty={!loading && policies.length === 0}
    emptyMessage="No sandbox policies defined. Create one to start enforcing spawn isolation."
    columns={8}
  >
    {#snippet header()}
      <tr>
        <th>Scope</th>
        <th>Target</th>
        <th>Mode</th>
        <th>Network</th>
        <th>Hosts</th>
        <th>Paths</th>
        <th>Created By</th>
        <th>Actions</th>
      </tr>
    {/snippet}
    {#each policies as policy (policy.id)}
      <tr class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]" onclick={() => startEdit(policy)}>
        <td>
          <Badge variant={policy.scope === "hostname" ? "purple" : policy.scope === "group" ? "blue" : "gray"}>
            {policy.scope === "group" ? "role" : policy.scope}
          </Badge>
        </td>
        <td class="text-sm text-[var(--ellmgate-text)] max-w-[260px] truncate" title={formatScopeTarget(policy)}>
          <a href={`/sandbox-policies/${encodeURIComponent(policy.id)}/edit`} onclick={(event) => event.stopPropagation()} class="underline-offset-4 hover:underline">{formatScopeTarget(policy)}</a>
        </td>
        <td>
          <Badge variant={policy.mode === "strict" ? "red" : policy.mode === "workspace" ? "amber" : "gray"}>
            {policy.mode}
          </Badge>
        </td>
        <td class="text-sm">
          {#if effectiveNetworkStatus(policy) === "open"}
            <span class="badge badge-green">Open</span>
          {:else if effectiveNetworkStatus(policy) === "allow-listed"}
            <span class="badge badge-amber">Allow-listed only</span>
          {:else}
            <span class="badge badge-red">Blocked</span>
          {/if}
        </td>
        <td class="text-sm text-[var(--ellmgate-text-secondary)]">{policy.allowHosts.length}</td>
        <td class="text-sm text-[var(--ellmgate-text-secondary)]">{policy.allowPaths.length}</td>
        <td class="text-xs text-[var(--ellmgate-text-secondary)] max-w-[180px] truncate" title={policy.createdByEmail ?? ""}>
          <div>{policy.createdByEmail ?? "—"}</div>
          <div class="text-[var(--ellmgate-text-secondary)]">{formatDate(policy.createdAt)}</div>
        </td>
        <td>
          <button
            class="btn-ghost-destructive"
            onclick={(e) => { e.stopPropagation(); confirmDeleteId = policy.id }}
          >
            Delete
          </button>
        </td>
      </tr>
    {/each}
  </DataTable>
</div>

{/if}

{#if editorId}
  {#if editorError}
    <p role="alert">{editorError}</p>
    <a class="btn-secondary" href="/sandbox-policies">Back</a>
  {:else if !editorReady}
    <p role="status">Loading configuration…</p>
  {:else}
<ConfigurationEditorPage {dirty} sections={[{ id: "target", label: "Who it applies to" }, { id: "mode", label: "Sandbox mode" }, { id: "network", label: "Network" }, { id: "paths", label: "Allowed paths" }]} backHref="/sandbox-policies" title={editingId ? "Edit Sandbox Policy" : "New Sandbox Policy"}>
  {#snippet content(active: string)}
    <div class="px-6 py-5">
      <div class="space-y-5" data-section="target" hidden={active !== "target"}>
      <div>
        <span class="block text-sm font-medium text-[var(--ellmgate-text)] mb-2">Scope</span>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-2">
          {#each SCOPE_OPTIONS as opt}
            <button
              type="button"
              class="rounded-lg border-2 p-3 text-left transition-colors
                {form.scope === opt.value
                  ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]'
                  : 'border-[var(--ellmgate-border)] hover:border-[color-mix(in_srgb,var(--ellmgate-text)_30%,var(--ellmgate-border))]'}"
              onclick={() => { form = { ...form, scope: opt.value, scopeId: "" } }}
            >
              <div class="text-sm font-semibold text-[var(--ellmgate-text)]">{opt.label}</div>
              <div class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">{opt.hint}</div>
            </button>
          {/each}
        </div>
      </div>

      <div>
        <label for="scope-target" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          {#if form.scope === "user"}User{:else if form.scope === "group"}Role{:else}Hostname{/if}
        </label>
        {#if form.scope === "user"}
          <select
            id="scope-target"
            class="select-field"
            value={form.scopeId}
            onchange={(e) => { form = { ...form, scopeId: e.currentTarget.value } }}
          >
            <option value="">— Select a user —</option>
            {#each availableUsers as u (u.id)}
              <option value={u.idpUserId}>{u.displayName} &lt;{u.email}&gt;</option>
            {/each}
          </select>
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Policy applies to this user regardless of which machine they sign in from. Tracked by their sign-in identity, so it keeps applying even if their account record is ever re-created.</p>
        {:else if form.scope === "group"}
          <select
            id="scope-target"
            class="select-field"
            value={form.scopeId}
            onchange={(e) => { form = { ...form, scopeId: e.currentTarget.value } }}
          >
            <option value="">— Select a role —</option>
            {#each availableRoles as r (r.id)}
              <option value={r.id}>{r.name}</option>
            {/each}
          </select>
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Policy applies to every user who holds this role.</p>
        {:else}
          <input
            id="scope-target"
            type="text"
            class="input-field"
            placeholder="e.g. workstation-42.corp.example.com"
            value={form.scopeId}
            oninput={(e) => { form = { ...form, scopeId: e.currentTarget.value } }}
          />
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Hostname must match the agent's stable machine identifier (lowercase, case-insensitive compare).</p>
        {/if}
      </div>


      <div>
        <label for="reason" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          Reason (optional)
        </label>
        <textarea
          id="reason"
          rows="3"
          maxlength={1000}
          class="input-field resize-y text-sm"
          placeholder="Why does this policy exist? Shown in audit logs."
          value={form.reason}
          oninput={(e) => { form = { ...form, reason: e.currentTarget.value } }}
        ></textarea>
      </div>
      </div>

      <div class="space-y-5" data-section="mode" hidden={active !== "mode"}>
      <div id="sandbox-mode">
        <span class="block text-sm font-medium text-[var(--ellmgate-text)] mb-2">Sandbox Mode</span>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-2">
          {#each MODE_OPTIONS as opt}
            <button
              type="button"
              class="rounded-lg border-2 p-3 text-left transition-colors
                {form.mode === opt.value
                  ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]'
                  : 'border-[var(--ellmgate-border)] hover:border-[color-mix(in_srgb,var(--ellmgate-text)_30%,var(--ellmgate-border))]'}"
              onclick={() => { form = { ...form, mode: opt.value } }}
            >
              <div class="text-sm font-semibold text-[var(--ellmgate-text)] capitalize">{opt.label}</div>
              <div class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">{opt.hint}</div>
            </button>
          {/each}
        </div>
      </div>

      </div>

      <div class="space-y-5" data-section="network" hidden={active !== "network"}>
      <div class="flex items-center justify-between gap-3 rounded-lg border border-[var(--ellmgate-border)] p-4">
        <div class="min-w-0">
          <span class="text-sm font-medium text-[var(--ellmgate-text)]">Allow network access</span>
          <p
            class="text-xs mt-0.5 {formNetworkNote.startsWith('⚠')
              ? 'text-[color-mix(in_srgb,var(--ellmgate-warning)_60%,var(--ellmgate-text))] font-medium'
              : 'text-[var(--ellmgate-text-secondary)]'}"
          >
            {formNetworkNote}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={form.allowNetwork}
          aria-label="Allow network access"
          class="toggle {form.allowNetwork ? 'toggle-on' : 'toggle-off'}"
          onclick={() => { form = { ...form, allowNetwork: !form.allowNetwork } }}
        >
          <span class="toggle-dot {form.allowNetwork ? 'translate-x-5' : 'translate-x-1'}"></span>
        </button>
      </div>

      <div>
        <label for="allow-hosts" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          Allowed hosts (one per line, max 100)
        </label>
        <textarea
          id="allow-hosts"
          rows="4"
          class="input-field resize-y font-mono text-sm"
          placeholder="api.internal.example.com&#10;npm.pkg.github.com"
          value={form.allowHostsText}
          oninput={(e) => { form = { ...form, allowHostsText: e.currentTarget.value } }}
        ></textarea>
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Lowercase DNS names or IP literals, 1–253 characters each.</p>
      </div>

      </div>

      <div class="space-y-5" data-section="paths" hidden={active !== "paths"}>
      <div>
        <label for="allow-paths" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          Allowed paths (one per line, max 100)
        </label>
        <textarea
          id="allow-paths"
          rows="4"
          class="input-field resize-y font-mono text-sm"
          placeholder="/var/cache/build&#10;C:\ProgramData\build-cache"
          value={form.allowPathsText}
          oninput={(e) => { form = { ...form, allowPathsText: e.currentTarget.value } }}
        ></textarea>
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Absolute paths (Unix <code>/…</code> or Windows <code>C:\…</code>). Null bytes and CRLF are rejected.</p>
      </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center gap-3 px-6 py-4">
      <button class="btn-primary" onclick={handleSave} disabled={saving || !form.scopeId.trim()}>
        {saving ? "Saving…" : editingId ? "Update Policy" : "Create Policy"}
      </button>
      <button class="btn-ghost" onclick={() => goto("/sandbox-policies")}>Cancel</button>
    </div>
  {/snippet}
</ConfigurationEditorPage>
  {/if}
{/if}

<ConfirmDialog
  open={confirmDeleteId !== null}
  title="Delete Sandbox Policy"
  message="This will remove the policy immediately. Agents will pick up the change on their next config poll."
  confirmLabel="Delete"
  variant="danger"
  onconfirm={() => { if (confirmDeleteId) handleDelete(confirmDeleteId) }}
  oncancel={() => { confirmDeleteId = null }}
/>

<Sheet bind:open={showHelp} title="Configuring Sandbox Policies" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Sandbox policies control OS-level process isolation for shell-spawned commands on agent machines. They restrict filesystem writes, network access, and privilege escalation beyond what tool permission policies alone can enforce.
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
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Scope</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Whether the policy targets a user, role, or hostname.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Target</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">The specific user, role, or machine the policy applies to.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Mode</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Sandbox strictness: off, workspace, or strict.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Network</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Whether outbound network access is permitted when sandboxed.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Hosts</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Count of allow-listed outbound hosts.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Paths</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Count of allow-listed filesystem paths.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Created By</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Admin email and creation date of the policy.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Form Fields</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p><strong class="text-[var(--ellmgate-text)]">Reason (optional)</strong> &mdash; audit note explaining why this policy was created. Stored with the policy record but not sent to agents.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Sandbox Modes</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">
          The three modes differ in what they confine. In both <strong class="text-[var(--ellmgate-text)]">Workspace</strong> and <strong class="text-[var(--ellmgate-text)]">Strict</strong> mode, turning off &ldquo;Allow network access&rdquo; blocks the network for shell commands; see &ldquo;How network access resolves&rdquo; below.
        </p>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Mode</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Filesystem writes</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Filesystem reads</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Network</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 align-top"><span class="badge badge-gray text-[10px]">off</span></td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]" colspan="3">No sandboxing at all &mdash; commands run with the user&rsquo;s full privileges. Nothing on this page has any effect.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 align-top"><span class="badge badge-amber text-[10px]">workspace</span></td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Confined to the project workspace (plus <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">~/.ellmgate</code>) and allowed paths.</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Unrestricted: the agent can read anywhere the user can. On Windows, a command whose network is off or confined to allowed hosts or a web access policy runs in an AppContainer, which also confines its reads as in Strict mode.</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Governed by the allow-network toggle: off blocks everything, on allows everything, allowed hosts confines it to just those hosts.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 align-top"><span class="badge badge-red text-[10px]">strict</span></td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Same as Workspace.</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Also confined to the workspace, allowed paths and the system folders a shell needs, whatever the network setting. On Windows, Strict commands run through cmd.exe because PowerShell cannot run in that confinement.</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Same as Workspace.</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="text-xs text-[var(--ellmgate-text-secondary)] pt-2">Privilege-escalation commands (<code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">sudo</code>, <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">su</code>, debuggers, and similar) are always blocked in Workspace and Strict mode, regardless of any other setting here.</p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">How Network Access Resolves</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <ol class="space-y-1.5 list-decimal list-inside">
            <li>Mode <span class="badge badge-gray text-[10px]">off</span>: always open. Nothing else on this page matters.</li>
            <li>Allowed hosts non-empty (either <span class="badge badge-amber text-[10px]">workspace</span> or <span class="badge badge-red text-[10px]">strict</span>): confined to exactly those hosts. The allow-network toggle is ignored.</li>
            <li>No allowed hosts (either mode): the allow-network toggle decides. On means open, off means fully blocked.</li>
          </ol>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Scope Types</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Scope</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">hostname</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Applies to a specific machine. Highest precedence. Hostname must match the agent&rsquo;s registered machine identifier.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">role</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Applies to every user who holds the selected <a href="/roles" class="text-[var(--ellmgate-primary)] hover:underline">role</a>.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">user</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Applies to one user regardless of which machine they sign in from.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">How Policies Are Resolved</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <ol class="space-y-1.5 list-decimal list-inside">
            <li>All matching policies for the user&rsquo;s hostname, roles, and user ID are collected.</li>
            <li>Scope precedence: <strong class="text-[var(--ellmgate-text)]">hostname &gt; role &gt; user</strong>.</li>
            <li>The <strong class="text-[var(--ellmgate-text)]">most restrictive mode</strong> wins (strict &gt; workspace &gt; off).</li>
            <li>Network access requires all matching policies to allow it; allow-lists are intersected.</li>
          </ol>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] pt-2 border-t border-[var(--ellmgate-border)]">
            When an admin policy applies, users cannot downgrade below it. They may only tighten sandbox settings locally. Hostname policies are verified against agent registration &mdash; users cannot spoof another machine&rsquo;s hostname.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Allow Lists</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-3">
          <div>
            <p class="text-[var(--ellmgate-text-secondary)]"><strong class="text-[var(--ellmgate-text)]">Allowed hosts</strong> &mdash; lowercase DNS names or IP literals (e.g. <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">api.internal.example.com</code>). Works in both Workspace and Strict mode: as soon as this list is non-empty, network is confined to exactly these hosts, overriding the allow-network toggle.</p>
          </div>
          <div>
            <p class="text-[var(--ellmgate-text-secondary)]"><strong class="text-[var(--ellmgate-text)]">Allowed paths</strong> &mdash; absolute Unix (<code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">/var/cache/build</code>) or Windows (<code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">C:\ProgramData\build-cache</code>) paths. Grants additional read/write access beyond the workspace in strict mode.</p>
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] pt-2 border-t border-[var(--ellmgate-border)]">Up to 100 entries per list. One entry per line in the form.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Sandbox vs Tool Policies</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Tool policies on the <a href="/policies" class="text-[var(--ellmgate-info)] hover:underline">Policies</a> page control what the agent is allowed to attempt (allow, deny, ask). Sandbox policies enforce OS-level isolation when shell commands actually spawn &mdash; restricting filesystem, network, and privilege boundaries regardless of shell or command syntax.
        </p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Troubleshooting</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Symptom</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Resolution</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Hostname policy not applying</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Hostname must match a registered agent machine for that user. Check agent enrollment on the Agents page.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">User still has full access</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">No policy matches this user, so their own local setting applies, or every policy that matches is <span class="badge badge-gray text-[10px]">off</span>. Policies are merged and the strictest mode wins, so an Off policy never loosens a stricter one. Check the user, role or hostname target.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Network blocked</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Enable allow network or add the required host to the allowed hosts list.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">A command is blocked by the organisation&rsquo;s application control</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Sandboxed commands are subject to AppLocker, Windows Defender Application Control and Software Restriction Policies like any other process. Allow the program in that policy.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Changes not reflected</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">TUI and VS Code agents pick up sandbox policy changes on their next background config poll, at most 60 seconds after saving &mdash; no restart needed. The Desktop app applies sandbox policy when a session starts; restart the Desktop session to pick up changes.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
