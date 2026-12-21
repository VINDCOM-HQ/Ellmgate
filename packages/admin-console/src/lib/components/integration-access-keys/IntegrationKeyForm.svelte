<script lang="ts">
  import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
  import ExecutionRules from "./ExecutionRules.svelte"
  import type { ToolRuleChange } from "#lib/integration-tool-policy-draft.ts"
  import IntegrationToolPolicy from "./IntegrationToolPolicy.svelte"
  import type { IntegrationKey, RoleOption, SelectableModelOption, UserOption } from "./integration-key-types.ts"

  let { toolRuleChanges = $bindable(), initialSection = "access", serviceAccounts, formError, editingKey, users, roles, saving, selectableModelCount, activatableMcpServers, modelsForSelectedRoles, orphanedModelIds, modelSelectionIncomplete, formLabel = $bindable(), formAssignedUserId = $bindable(), formRoleIds, formAllowedModelIds, modelAccess = $bindable(), formIpAllowlist = $bindable(), formExpiresHours = $bindable(), expiryChanged = $bindable(), formRateLimit = $bindable(), formSelfRotation = $bindable(), formRotationHours = $bindable(), formMcpServerNames, formAllowClientTools = $bindable(), executionRules = $bindable(), canaryTokensLicensed, formPlantCanaryTokens = $bindable(), toggleRole, toggleModel, toggleMcpServer, resetForm, saveKey }: { toolRuleChanges: ToolRuleChange[]; initialSection?: string; serviceAccounts: readonly { id: string; label: string; enabled: boolean }[]; formError: string; editingKey: IntegrationKey | null; users: readonly UserOption[]; roles: readonly RoleOption[]; saving: boolean; selectableModelCount: number; activatableMcpServers: readonly string[]; modelsForSelectedRoles: readonly SelectableModelOption[]; orphanedModelIds: readonly string[]; modelSelectionIncomplete: boolean; formLabel: string; formAssignedUserId: string; formRoleIds: readonly string[]; formAllowedModelIds: readonly string[]; modelAccess: "selected" | "all"; formIpAllowlist: string; formExpiresHours: number | null; expiryChanged: boolean; formRateLimit: number | null; formSelfRotation: boolean; formRotationHours: number | null; formMcpServerNames: readonly string[]; formAllowClientTools: boolean; executionRules: IntegrationAccessKey.ClientExecutionRules; canaryTokensLicensed: boolean; formPlantCanaryTokens: boolean; toggleRole: (roleId: string) => void; toggleModel: (ref: string) => void; toggleMcpServer: (name: string) => void; resetForm: () => void; saveKey: () => void } = $props()
  let knownNames = $state<string[]>([])
  let ruleEditor: ExecutionRules
  let section = $state("access")
  $effect(() => { section = initialSection })
  const steps = [{ id: "access", label: "Identity & models" }, { id: "tools", label: "Tool permissions" }, { id: "lifecycle", label: "Limits & lifecycle" }]
  const missing = $derived(!formLabel.trim() ? "Enter a key name" : formRoleIds.length === 0 ? "Choose at least one role" : modelSelectionIncomplete ? "Choose model access" : !IntegrationAccessKey.ClientExecutionRules.safeParse(executionRules).success ? "Check execution rules in Tool permissions" : "")
</script>

<div class="grid items-start gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
  <aside class="space-y-5 lg:sticky lg:top-0">
      <div class="rounded-xl border border-[var(--border)] bg-[var(--muted)] p-4">
        <p class="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">Access summary</p>
        <p class="mt-2 text-sm">{formRoleIds.length} {formRoleIds.length === 1 ? "role" : "roles"} · {modelAccess === "all" ? "All role-visible models" : `${formAllowedModelIds.length} selected ${formAllowedModelIds.length === 1 ? "model" : "models"}`} · {formAllowClientTools ? "Unblocked client tools enabled" : "Client tools disabled"}</p>
        <p class="mt-1 text-xs text-[var(--muted-foreground)]">Roles set the access boundary. Key permissions can only narrow it.</p>
      </div>
      <nav aria-label="Key configuration sections" class="flex flex-wrap gap-2 lg:flex-col">
        {#each steps as step (step.id)}
          <button type="button" class="rounded-lg border px-4 py-3 text-left text-sm font-medium {section === step.id ? 'border-[var(--primary)] bg-[var(--muted)] text-[var(--primary)]' : 'border-transparent hover:bg-[var(--muted)]'}" aria-pressed={section === step.id} onclick={() => { section = step.id }}>{step.label}</button>
        {/each}
      </nav>
  </aside>
  <div class="min-w-0 space-y-6">
    <h2 class="text-xl font-semibold">{steps.find((step) => step.id === section)?.label}</h2>
      {#if formError}<p role="alert" class="rounded-lg border border-[var(--destructive)] p-3 text-sm">{formError}</p>{/if}
      <div class="space-y-5" hidden={section !== "access"}>
      <div>
        <label for="ik-label" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Key name <span class="text-xs text-[var(--muted-foreground)]">Required</span></label>
        <input
          id="ik-label"
          type="text"
          value={formLabel}
          maxlength="255"
          placeholder="e.g. Finance reporting"
          class="input-field"
          oninput={(e) => { formLabel = e.currentTarget.value }}
        />
        <p class="text-xs text-[var(--muted-foreground)]">Use a name that identifies this application and its purpose.</p>
      </div>

      <div>
        <label for="ik-user" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Acts as</label>
        <select
          id="ik-user"
          class="select-field"
          disabled={!!editingKey && !editingKey.assignedUserId}
          value={formAssignedUserId}
          onchange={(e) => { formAssignedUserId = e.currentTarget.value }}
        >
          <option value="">Its own service account (recommended)</option>
          {#if serviceAccounts.some((account) => account.enabled) || editingKey?.serviceAccountId}
            <optgroup label="Existing service accounts">
              {#each serviceAccounts.filter((account) => account.enabled || account.id === editingKey?.serviceAccountId) as account (account.id)}
                <option value={`service:${account.id}`}>{account.label}</option>
              {/each}
            </optgroup>
          {/if}
          <optgroup label="People">
          {#each users as user (user.id)}
            <option value={user.id}>{user.displayName} &lt;{user.email}&gt;</option>
          {/each}
          </optgroup>
        </select>
        {#if editingKey && !editingKey.assignedUserId}
          <p class="text-xs text-[var(--muted-foreground)]">This key keeps its service identity. Create another key to use a different identity.</p>
        {:else if formAssignedUserId.startsWith("service:")}
          <p class="text-xs text-[var(--muted-foreground)]">Shares this service identity with its other keys. Disabling the service account disables all of its keys.</p>
        {:else if formAssignedUserId}
          <p class="text-xs text-[var(--muted-foreground)]">Traffic is attributed to this person, and the key stops working if their account is disabled. The roles below grant access independently of their own roles.</p>
        {:else}
          <p class="text-xs text-[var(--muted-foreground)]">A service account is created for this key and traffic is attributed to it, so the key does not depend on any person remaining employed. Access comes from the roles below.</p>
        {/if}
      </div>

      <fieldset class="space-y-2">
        <legend class="block text-sm font-medium text-[var(--ellmgate-text)] mb-2">Roles</legend>
        {#if roles.length === 0}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">No roles available.</p>
        {:else}
          <div class="rounded-lg border border-[var(--ellmgate-border)] divide-y divide-[var(--ellmgate-border)]">
            {#each roles as role (role.id)}
              <label class="flex items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]">
                <input
                  type="checkbox"
                  checked={formRoleIds.includes(role.id)}
                  onchange={() => toggleRole(role.id)}
                />
                <span class="text-sm text-[var(--ellmgate-text)]">{role.name}</span>
              </label>
            {/each}
          </div>
        {/if}
        <p class="text-xs text-[var(--muted-foreground)]">At least one role is required. Roles determine which models and policies apply.</p>
      </fieldset>

      <div>
        <span class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Allowed models</span>
        <select class="select-field mb-2" aria-label="Model access" bind:value={modelAccess}>
          <option value="selected">Only the models listed below</option>
          <option value="all">All models allowed by the selected roles</option>
        </select>
        {#if modelAccess === "selected"}
          {#if selectableModelCount === 0}
            <p class="mt-1 text-xs text-[var(--muted-foreground)]">This deployment has no enabled chat model. Add one in <a class="underline" href="/models">Models</a>.</p>
          {:else if formRoleIds.length === 0}
            <p class="mt-1 text-xs text-[var(--muted-foreground)]">Select a role first — the models it allows will appear here.</p>
          {:else if modelsForSelectedRoles.length === 0}
            <p class="mt-1 text-xs text-[var(--muted-foreground)]">None of the {selectableModelCount} configured models are allowed by the selected roles. Choose a role with model access, or configure that access in Roles.</p>
          {:else}
            <div class="rounded-lg border border-[var(--ellmgate-border)] divide-y divide-[var(--ellmgate-border)]">
              {#each modelsForSelectedRoles as model (model.ref)}
                <label class="flex items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]">
                  <input type="checkbox" checked={formAllowedModelIds.includes(model.ref)} onchange={() => toggleModel(model.ref)} />
                  <span class="text-sm text-[var(--ellmgate-text)]">{model.modelId}</span>
                  <span class="ml-auto text-xs font-mono text-[var(--ellmgate-text-secondary)]">{model.providerId}</span>
                </label>
              {/each}
            </div>
            <p class="mt-1 text-xs text-[var(--muted-foreground)]">Pick at least one. Only models the selected roles already allow are listed, because this key can narrow that access but never widen it.</p>
          {/if}
          {#if orphanedModelIds.length > 0}
            <div class="mt-2 rounded-lg border border-[var(--ellmgate-border)] px-4 py-2.5">
              <p class="text-xs text-[var(--ellmgate-text-secondary)]">This key also lists {orphanedModelIds.length === 1 ? "a model" : "models"} that {orphanedModelIds.length === 1 ? "is" : "are"} no longer configured in this deployment. {orphanedModelIds.length === 1 ? "It" : "They"} will keep failing until removed.</p>
              {#each orphanedModelIds as ref (ref)}
                <label class="mt-1.5 flex items-center gap-3 cursor-pointer">
                  <input type="checkbox" checked onchange={() => toggleModel(ref)} />
                  <span class="text-xs font-mono text-[var(--ellmgate-text)]">{ref}</span>
                </label>
              {/each}
            </div>
          {/if}
        {:else}
          <p class="mt-1 text-xs text-[var(--muted-foreground)]">Every model the selected roles allow is available to this key. Choose <span class="text-[var(--ellmgate-text-secondary)]">Only the models listed below</span> to narrow it.</p>
        {/if}
      </div>

      </div>
      <div class="space-y-6" hidden={section !== "tools"}>
        <section class="space-y-3">
          <h3 class="text-base font-semibold">Tools run by the application</h3>
          <p class="text-sm text-[var(--muted-foreground)]">The client advertises these tools and runs returned calls locally. Ellmgate controls which calls pass through; it cannot verify local execution.</p>
          <label class="flex items-start gap-3 rounded-lg border border-[var(--border)] p-3 text-sm">
            <input type="checkbox" class="mt-1" bind:checked={formAllowClientTools} />
            <span><span class="block font-medium">Enable client tools</span><span class="block mt-1 text-xs text-[var(--muted-foreground)]">Individual blocks always apply.</span></span>
          </label>
          <ExecutionRules bind:this={ruleEditor} bind:rules={executionRules} {knownNames} {saving} />
        </section>
        <section class="space-y-3 border-t border-[var(--border)] pt-5">
          <h3 class="text-base font-semibold">Tools run by the Gateway</h3>
      <fieldset class="space-y-2">
        <legend class="font-medium">MCP servers</legend>
        {#if activatableMcpServers.length === 0}
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">No MCP server in this deployment can run unattended. Servers set to per-user OAuth need a person to authorise in a browser, so they cannot be reached by an integration.</p>
        {:else}
          <div class="rounded-lg border border-[var(--ellmgate-border)] divide-y divide-[var(--ellmgate-border)]">
            {#each activatableMcpServers as server (server)}
              <label class="flex items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]">
                <input type="checkbox" checked={formMcpServerNames.includes(server)} onchange={() => toggleMcpServer(server)} />
                <span class="text-sm text-[var(--ellmgate-text)]">{server}</span>
              </label>
            {/each}
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">The Gateway runs these tools itself and returns the finished answer, so a plain OpenAI-compatible client gets them without knowing about MCP. Approved tools and denials still apply exactly as they do for our own clients.</p>
        {/if}
      </fieldset>

        </section>
        {#if editingKey}
          {#key editingKey.id}
            <section class="space-y-3 border-t border-[var(--border)] pt-5">
              <h3 class="text-base font-semibold">Individual tool permissions</h3>
              <IntegrationToolPolicy enabled={formAllowClientTools} bind:knownNames {executionRules} addRule={(name) => ruleEditor.add(name)} bind:changes={toolRuleChanges} {saving} keyId={editingKey.id} />
            </section>
          {/key}
        {:else}
          <p class="rounded-lg border border-[var(--border)] p-3 text-sm text-[var(--muted-foreground)]">Create the key first, then return to Tool permissions to select discovered client tools and add Gateway grants. Selecting an MCP server alone does not grant its tools.</p>
        {/if}
      </div>
      <div class="space-y-5" hidden={section !== "lifecycle"}>
      <div>
        <label for="ik-ip-allowlist" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          IP allowlist
          <span class="ml-1 text-xs font-normal text-[var(--muted-foreground)]">(optional)</span>
        </label>
        <textarea
          id="ik-ip-allowlist"
          aria-describedby="ik-ip-allowlist-help"
          value={formIpAllowlist}
          rows="3"
          placeholder="10.0.0.0/8&#10;198.51.100.22"
          class="input-field font-mono text-sm"
          oninput={(e) => { formIpAllowlist = e.currentTarget.value }}
        ></textarea>
        <p id="ik-ip-allowlist-help" class="mt-1 text-xs text-[var(--muted-foreground)]">One IPv4 or IPv6 address or CIDR per line. Leave empty to allow all source IPs.</p>
      </div>

      <fieldset class="space-y-2">
        <legend class="font-medium">Automatic rotation</legend>
        <label class="flex gap-2 items-center"><input type="checkbox" bind:checked={formSelfRotation} />Allow the application to rotate its own credential</label>
        {#if formSelfRotation}
        <div class="grid gap-1 md:w-[calc((100%_-_1rem)/2)]">
        <label for="rotation-interval" class="text-sm font-medium">Rotation interval in hours</label>
        <input id="rotation-interval" aria-describedby="rotation-interval-help" class="input-field" type="number" min="24" max="8760" disabled={!formSelfRotation} value={formRotationHours ?? ""} placeholder="No schedule" oninput={(event) => { const value = event.currentTarget.value.trim(); formRotationHours = value ? Number(value) : null }} />
        </div>
        {/if}
        <p id="rotation-interval-help" class="text-xs text-[var(--ellmgate-text-secondary)]">An enabled rotation client polls the Gateway and stores the replacement secret securely when due. Setting an interval alone does not install that client in the external application.</p>
      </fieldset>

      <div class="grid grid-cols-1 gap-x-4 gap-y-4 md:grid-cols-2 md:gap-y-1">
        <div class="grid min-w-0 gap-1 md:row-span-3 md:grid-rows-subgrid">
          <label for="ik-expires" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Expires in hours</label>
          <input
            id="ik-expires"
            aria-describedby={editingKey ? "ik-expires-help" : undefined}
            type="number"
            min="1"
            value={formExpiresHours ?? ""}
            placeholder={editingKey ? "Keep current expiry" : "Never"}
            class="input-field"
            oninput={(e) => {
              const raw = e.currentTarget.value.trim()
              expiryChanged = true
              formExpiresHours = raw ? Number(raw) : null
            }}
          />
          <div class="space-y-2">
            {#if editingKey}
              <p id="ik-expires-help" class="text-xs text-[var(--muted-foreground)]">Current expiry: {editingKey.expiresAt ? new Date(editingKey.expiresAt).toLocaleString() : "Never"}. Leave unchanged to preserve it.</p>
              <label class="flex items-center gap-2 text-sm"><input type="checkbox" checked={expiryChanged && formExpiresHours === null} onchange={(e) => { expiryChanged = e.currentTarget.checked; formExpiresHours = null }} />Remove expiry</label>
            {/if}
          </div>
        </div>
        <div class="grid min-w-0 gap-1 md:row-span-3 md:grid-rows-subgrid">
          <label for="ik-rpm" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Rate limit (req/min)</label>
          <input
            id="ik-rpm"
            type="number"
            min="1"
            max="10000"
            value={formRateLimit ?? ""}
            placeholder="120 (default)"
            class="input-field"
            oninput={(e) => {
              const raw = e.currentTarget.value.trim()
              formRateLimit = raw ? Number(raw) : null
            }}
          />
        </div>
      </div>
        <details class="rounded-lg border border-[var(--border)] p-4">
          <summary class="cursor-pointer text-sm font-medium">Security & audit</summary>
          <div class="mt-4 space-y-4">
      {#if canaryTokensLicensed}
        <fieldset class="space-y-2">
          <legend class="font-medium">Canary tokens</legend>
          <label class="flex gap-2 items-center"><input type="checkbox" bind:checked={formPlantCanaryTokens} data-testid="ik-plant-canary-tokens" />Plant canary tokens</label>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">The Gateway adds the system canary token to the context of every request this key sends, so a model that leaks its instructions trips an alert. Turn it off for an integration whose traffic must reach the model unchanged. Canary detection still runs on this key's prompts and replies, and every change is recorded in the audit trail.</p>
        </fieldset>
      {/if}

            <p class="text-sm text-[var(--muted-foreground)]">Configuration changes and policy denials are audited. Observed tool names expire after 30 days. Client tool arguments and results are not collected by discovery.</p>
          </div>
        </details>
      </div>
    <div class="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] py-4">
      <p class="text-xs text-[var(--muted-foreground)]" aria-live="polite">{formError ? "Review the error above before saving" : missing || "Ready to save"}</p>
      <div class="flex items-center gap-2">
        <button type="button" class="btn-ghost" disabled={saving} onclick={resetForm}>Cancel</button>
        <button type="button" class="btn-primary" disabled={saving || !!missing} onclick={saveKey}>{saving ? "Saving…" : editingKey ? "Save changes" : "Create key"}</button>
      </div>
    </div>
  </div>
</div>
