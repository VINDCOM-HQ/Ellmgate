<script lang="ts">
  import { onMount } from "svelte"
  import { ZodError } from "zod"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import type { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
  import { integrationKeyFormPayload } from "#lib/integration-access-key-form.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import type { ToolRuleChange } from "#lib/integration-tool-policy-draft.ts"
  import IntegrationKeyForm from "./IntegrationKeyForm.svelte"
  import type { IntegrationKey, RoleOption, UserOption, SelectableModelOption } from "./integration-key-types.ts"
  let { data, keyId = null }: { data: { gatewayBaseUrl: string; selectableModels: SelectableModelOption[]; activatableMcpServers: string[]; canaryTokensLicensed: boolean }; keyId?: string | null } = $props()
  let editingKey: IntegrationKey | null = $state(null)
  let roles: RoleOption[] = $state([])
  let users: UserOption[] = $state([])
  let serviceAccounts: { id: string; label: string; enabled: boolean }[] = $state([])
  let loading = $state(true)
  let loadError = $state("")
  let formError = $state("")
  let saving = $state(false)
  let expiryChanged = $state(false)
  let plaintextToken = $state<string | null>(null)
  let tokenCopied = $state(false)
  let createdKeyId = $state("")
  let toolRuleChanges: ToolRuleChange[] = $state([])
  let baseline = $state("")
  let formLabel = $state("")
  let formAssignedUserId = $state("")
  let formRoleIds = $state<string[]>([])
  let formAllowedModelIds = $state<string[]>([])
  let modelAccess = $state<"selected" | "all">("selected")
  let formIpAllowlist = $state("")
  let formExpiresHours = $state<number | null>(null)
  let formRateLimit = $state<number | null>(null)
  let formSelfRotation = $state(false)
  let formRotationHours = $state<number | null>(null)
  let formMcpServerNames = $state<string[]>([])
  let executionRules = $state<IntegrationAccessKey.ClientExecutionRules>([])
  let formAllowClientTools = $state(true)
  let formPlantCanaryTokens = $state(true)


  const snapshot = $derived(JSON.stringify([toolRuleChanges, formLabel, formAssignedUserId, formRoleIds, formAllowedModelIds, modelAccess, formIpAllowlist, formExpiresHours, expiryChanged, formRateLimit, formSelfRotation, formRotationHours, formMcpServerNames, formAllowClientTools, executionRules, formPlantCanaryTokens]))
  const dirty = $derived(!loading && !loadError && baseline !== snapshot)
  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!dirty && !plaintextToken) return
    if (navigation.type === "leave") {
      navigation.cancel()
      return
    }
    const message = plaintextToken ? "Leave this page? The new secret will not be shown again. Copy it before leaving." : "Discard unsaved key settings and tool permissions?"
    if (!window.confirm(message)) navigation.cancel()
  })
  async function loadData() {
    loading = true
    loadError = ""
    try {
      const [rolesRes, usersRes, accountsRes, keyRes] = await Promise.all([
        consoleFetch("/api/v1/roles"), allPages("/api/v1/users"),
        consoleFetch("/api/v1/integration-service-accounts"),
        keyId ? consoleFetch(`/api/v1/integration-access-keys/${keyId}`) : Promise.resolve(null),
      ])
      if (!rolesRes.ok || !usersRes.ok || !accountsRes.ok || (keyRes && !keyRes.ok)) throw new Error("load")
      roles = (await rolesRes.json()).data ?? []
      users = ((await usersRes.json()).data ?? []).filter((user: { enabled: boolean; accountKind?: string }) => user.enabled && user.accountKind !== "integration")
      serviceAccounts = (await accountsRes.json()).data ?? []
      if (keyRes) {
        const key = (await keyRes.json()).data as IntegrationKey
        if (key.revoked) { loadError = "This key has been revoked and cannot be edited."; return }
        openEdit(key)
      }
      baseline = snapshot
    } catch {
      loadError = "Key settings could not be loaded. Retry before making changes."
    } finally {
      loading = false
    }
  }
  onMount(loadData)
  const modelSelectionIncomplete = $derived(modelAccess === "selected" && formAllowedModelIds.length === 0)

  const modelsForSelectedRoles = $derived(
    (data.selectableModels ?? []).filter(
      (model: { allowedRoleIds: string[] }) =>
        model.allowedRoleIds.length === 0 || model.allowedRoleIds.some((id) => formRoleIds.includes(id)),
    ),
  )

  const orphanedModelIds = $derived(
    formAllowedModelIds.filter(
      (ref) => !(data.selectableModels ?? []).some((model: { ref: string }) => model.ref === ref),
    ),
  )

  function toggleModel(ref: string) {
    formAllowedModelIds = formAllowedModelIds.includes(ref)
      ? formAllowedModelIds.filter((entry) => entry !== ref)
      : [...formAllowedModelIds, ref]
  }

  function toggleMcpServer(name: string) {
    formMcpServerNames = formMcpServerNames.includes(name)
      ? formMcpServerNames.filter((entry) => entry !== name)
      : [...formMcpServerNames, name]
  }

  function openEdit(key: IntegrationKey) {
    editingKey = key
    formLabel = key.label
    formAssignedUserId = key.serviceAccountId ? `service:${key.serviceAccountId}` : key.assignedUserId ?? ""
    formRoleIds = [...key.roleIds]
    formAllowedModelIds = [...key.allowedModelIds]
    modelAccess = key.allowedModelIds.length > 0 ? "selected" : "all"
    formIpAllowlist = key.ipAllowlist.join("\n")
    formRateLimit = key.rateLimitRpm
    formSelfRotation = key.selfRotationEnabled ?? false
    formRotationHours = key.rotationIntervalHours ?? null
    formMcpServerNames = [...(key.mcpServerNames ?? [])]
    executionRules = (key.clientExecutionRules ?? []).map((rule) => ({ ...rule }))
    formAllowClientTools = key.allowClientDeclaredTools ?? false
    formPlantCanaryTokens = key.plantCanaryTokens ?? true
  }

  function toggleRole(roleId: string) {
    formRoleIds = formRoleIds.includes(roleId)
      ? formRoleIds.filter((id) => id !== roleId)
      : [...formRoleIds, roleId]
  }

  async function saveKey() {
    formError = ""
    if (!formLabel.trim() || formRoleIds.length === 0 || modelSelectionIncomplete) {
      formError = "Enter a name, choose at least one role and select model access."
      return
    }
    saving = true
    try {
      const payload = integrationKeyFormPayload({
        label: formLabel,
        assignedUserId: formAssignedUserId,
        roleIds: formRoleIds,
        allowedModels: formAllowedModelIds.join("\n"),
        modelAccess,
        ipAllowlist: formIpAllowlist,
        expiresInHours: formExpiresHours,
        rateLimitRpm: formRateLimit,
        selfRotationEnabled: formSelfRotation,
        rotationIntervalHours: formRotationHours,
        mcpServerNames: formMcpServerNames,
        allowClientDeclaredTools: formAllowClientTools,
        clientExecutionRules: executionRules,
        plantCanaryTokens: data.canaryTokensLicensed ? formPlantCanaryTokens : undefined,
      }, Boolean(editingKey), expiryChanged)
      const response = await consoleFetch(editingKey ? `/api/v1/integration-access-keys/${editingKey.id}` : "/api/v1/integration-access-keys", {
        method: editingKey ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, ...(editingKey && toolRuleChanges.length ? { toolRules: toolRuleChanges } : {}) }),
      })
      if (!response.ok) {
        const err = await response.json().catch(() => ({}))
        formError = errorMessageOf(err, "Failed to save key")
        return
      }
      const saved = await response.json()
      plaintextToken = saved.data.plaintextToken ?? null
      baseline = snapshot
      createdKeyId = saved.data.id ?? editingKey?.id ?? ""
      if (!plaintextToken) await goto("/integration-access-keys")
      addToast(editingKey ? "Integration access key updated" : "Integration access key created", "success")
    } catch (cause) {
      const fields: Record<string, string> = { expiresInHours: "Expiry", rateLimitRpm: "Rate limit", rotationIntervalHours: "Rotation interval", ipAllowlist: "IP allowlist" }
      formError = cause instanceof ZodError
        ? cause.issues.map((issue) => `${fields[String(issue.path[0])] ?? "Key settings"}: ${issue.message}`).join(" ")
        : "Could not save key. Check your connection and try again."
    } finally {
      saving = false
    }
  }


  async function copyToken() {
    try {
      await navigator.clipboard.writeText(plaintextToken ?? "")
      tokenCopied = true
    } catch {
      formError = "Could not access clipboard. Select and copy the secret before leaving."
    }
  }
</script>
<svelte:head><title>{keyId ? "Configure integration key" : "Create integration key"} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="mx-auto w-full max-w-6xl space-y-8 pb-6">
  <header class="space-y-3">
    <nav aria-label="Breadcrumb" class="flex flex-wrap items-center gap-2 text-sm text-[var(--muted-foreground)]">
      <a href="/integration-access-keys" class="underline underline-offset-4">Back</a><span aria-hidden="true">/</span><span aria-current="page">{keyId ? "Configure key" : "Create key"}</span>
    </nav>
    <h1 class="text-2xl font-semibold">{editingKey ? `Configure ${editingKey.label}` : keyId ? "Configure integration key" : "Create integration key"}</h1>
    <p class="text-sm text-[var(--muted-foreground)]">Choose who this key acts as, grant access, and set its operating limits.</p>
    {#if dirty}<p role="status" class="text-sm text-[var(--muted-foreground)]">Unsaved changes</p>{/if}
  </header>
  {#if loading}
    <p role="status">Loading key settings…</p>
  {:else if loadError}
    <div role="alert" class="card space-y-4 p-6"><p>{loadError}</p><button class="btn-secondary" onclick={loadData}>Retry</button><a href="/integration-access-keys" class="btn-ghost">Back</a></div>
  {:else if plaintextToken}
    <section class="card space-y-5 p-6" aria-labelledby="key-created-title">
      <h2 id="key-created-title" class="text-xl font-semibold">Integration key created</h2>
      <p>Copy this secret now. It will not be shown again.</p>
      <code class="block break-all rounded-lg border border-[var(--border)] bg-[var(--muted)] p-4 font-mono text-sm select-all">{plaintextToken}</code>
      <button class="btn-primary" onclick={copyToken}>{tokenCopied ? "Copied" : "Copy secret"}</button>
      {#if formError}<p role="alert">{formError}</p>{/if}
      <p class="text-sm text-[var(--muted-foreground)]">Use it as the application's API key with the Gateway base URL <code>{data.gatewayBaseUrl}</code>.</p>
      <div class="flex flex-wrap gap-3"><a class="btn-secondary" href={`/integration-access-keys/${createdKeyId}#tools`} onclick={() => { if (tokenCopied) plaintextToken = null }}>Configure tool permissions</a><a class="btn-ghost" href="/integration-access-keys" onclick={() => { if (tokenCopied) plaintextToken = null }}>Back</a></div>
    </section>
  {:else}
<IntegrationKeyForm bind:toolRuleChanges initialSection={page.url.hash === "#tools" ? "tools" : "access"} {serviceAccounts} {formError} {editingKey} {users} {roles} {saving} selectableModelCount={(data.selectableModels ?? []).length} activatableMcpServers={data.activatableMcpServers} {modelsForSelectedRoles} {orphanedModelIds} {modelSelectionIncomplete} bind:formLabel bind:formAssignedUserId {formRoleIds} {formAllowedModelIds} bind:modelAccess bind:formIpAllowlist bind:formExpiresHours bind:expiryChanged bind:formRateLimit bind:formSelfRotation bind:formRotationHours {formMcpServerNames} bind:formAllowClientTools bind:executionRules canaryTokensLicensed={data.canaryTokensLicensed} bind:formPlantCanaryTokens {toggleRole} {toggleModel} {toggleMcpServer} resetForm={() => { void goto("/integration-access-keys") }} {saveKey} />
  {/if}
</div>
