<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"
  import type { IntegrationKey, RoleOption, SelectableModelOption, UserOption } from "./integration-key-types.ts"

  let { sheetOpen = $bindable(), editingKey, users, roles, saving, selectableModelCount, activatableMcpServers, modelsForSelectedRoles, orphanedModelIds, modelSelectionIncomplete, formLabel = $bindable(), formAssignedUserId = $bindable(), formRoleIds, formAllowedModelIds, modelAccess = $bindable(), formIpAllowlist = $bindable(), formExpiresHours = $bindable(), expiryChanged = $bindable(), formRateLimit = $bindable(), formSelfRotation = $bindable(), formRotationHours = $bindable(), formMcpServerNames, formAllowClientTools = $bindable(), canaryTokensLicensed, formPlantCanaryTokens = $bindable(), toggleRole, toggleModel, toggleMcpServer, resetForm, saveKey }: { sheetOpen: boolean; editingKey: IntegrationKey | null; users: readonly UserOption[]; roles: readonly RoleOption[]; saving: boolean; selectableModelCount: number; activatableMcpServers: readonly string[]; modelsForSelectedRoles: readonly SelectableModelOption[]; orphanedModelIds: readonly string[]; modelSelectionIncomplete: boolean; formLabel: string; formAssignedUserId: string; formRoleIds: readonly string[]; formAllowedModelIds: readonly string[]; modelAccess: "selected" | "all"; formIpAllowlist: string; formExpiresHours: number | null; expiryChanged: boolean; formRateLimit: number | null; formSelfRotation: boolean; formRotationHours: number | null; formMcpServerNames: readonly string[]; formAllowClientTools: boolean; canaryTokensLicensed: boolean; formPlantCanaryTokens: boolean; toggleRole: (roleId: string) => void; toggleModel: (ref: string) => void; toggleMcpServer: (name: string) => void; resetForm: () => void; saveKey: () => void } = $props()
</script>

<Sheet bind:open={sheetOpen} title={editingKey ? "Edit integration access key" : "Create integration access key"} width="lg">
  {#snippet content()}
    <div class="px-6 py-5 space-y-4">
      <div>
        <label for="ik-label" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Platform</label>
        <input
          id="ik-label"
          type="text"
          value={formLabel}
          maxlength="255"
          placeholder="e.g. n8n"
          class="input-field"
          oninput={(e) => { formLabel = e.currentTarget.value }}
        />
        <p class="text-xs text-slate-400">Platform name (e.g. n8n, LangChain). Shown in Agent Fleet and Observability.</p>
      </div>

      <div>
        <label for="ik-user" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Acts as</label>
        <select
          id="ik-user"
          class="select-field"
          value={formAssignedUserId}
          onchange={(e) => { formAssignedUserId = e.currentTarget.value }}
        >
          <option value="">Its own service account (recommended)</option>
          {#each users as user (user.id)}
            <option value={user.id}>{user.displayName} &lt;{user.email}&gt;</option>
          {/each}
        </select>
        {#if formAssignedUserId}
          <p class="text-xs text-slate-400">Traffic is attributed to this person, and the key stops working if their account is disabled. The roles below grant access independently of their own roles.</p>
        {:else}
          <p class="text-xs text-slate-400">A service account is created for this key and traffic is attributed to it, so the key does not depend on any person remaining employed. Access comes from the roles below.</p>
        {/if}
      </div>

      <fieldset class="space-y-2">
        <legend class="block text-sm font-medium text-[var(--ellmgate-text)] mb-2">Roles</legend>
        {#if roles.length === 0}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">No roles available.</p>
        {:else}
          <div class="rounded-lg border border-[var(--ellmgate-border)] divide-y divide-[var(--ellmgate-border)] max-h-48 overflow-y-auto">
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
        <p class="text-xs text-slate-400">At least one role is required. Roles determine which models and policies apply.</p>
      </fieldset>

      <div>
        <span class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Allowed models</span>
        <select class="select-field mb-2" aria-label="Model access" bind:value={modelAccess}>
          <option value="selected">Only the models listed below</option>
          <option value="all">All models allowed by the selected roles</option>
        </select>
        {#if modelAccess === "selected"}
          {#if selectableModelCount === 0}
            <p class="mt-1 text-xs text-slate-400">This deployment has no enabled chat model. Add one in <a class="underline" href="/models">Models</a>.</p>
          {:else if formRoleIds.length === 0}
            <p class="mt-1 text-xs text-slate-400">Select a role first — the models it allows will appear here.</p>
          {:else if modelsForSelectedRoles.length === 0}
            <p class="mt-1 text-xs text-slate-400">None of the {selectableModelCount} configured models are allowed by the selected roles. Widen the roles above, or choose <span class="text-[var(--ellmgate-text-secondary)]">All models allowed by the selected roles</span>.</p>
          {:else}
            <div class="rounded-lg border border-[var(--ellmgate-border)] divide-y divide-[var(--ellmgate-border)] max-h-48 overflow-y-auto">
              {#each modelsForSelectedRoles as model (model.ref)}
                <label class="flex items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]">
                  <input type="checkbox" checked={formAllowedModelIds.includes(model.ref)} onchange={() => toggleModel(model.ref)} />
                  <span class="text-sm text-[var(--ellmgate-text)]">{model.modelId}</span>
                  <span class="ml-auto text-xs font-mono text-[var(--ellmgate-text-secondary)]">{model.providerId}</span>
                </label>
              {/each}
            </div>
            <p class="mt-1 text-xs text-slate-400">Pick at least one. Only models the selected roles already allow are listed, because this key can narrow that access but never widen it.</p>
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
          <p class="mt-1 text-xs text-slate-400">Every model the selected roles allow is available to this key. Choose <span class="text-[var(--ellmgate-text-secondary)]">Only the models listed below</span> to narrow it.</p>
        {/if}
      </div>

      <div>
        <label for="ik-ip-allowlist" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          IP allowlist
          <span class="ml-1 text-xs font-normal text-slate-400">(optional)</span>
        </label>
        <textarea
          id="ik-ip-allowlist"
          value={formIpAllowlist}
          rows="3"
          placeholder="10.0.0.0/8&#10;198.51.100.22"
          class="input-field font-mono text-sm"
          oninput={(e) => { formIpAllowlist = e.currentTarget.value }}
        ></textarea>
        <p class="mt-1 text-xs text-slate-400">One IPv4 or IPv6 address or CIDR per line. Leave empty to allow all source IPs.</p>
      </div>

      <fieldset class="space-y-2">
        <legend class="font-medium">Automatic rotation</legend>
        <label class="flex gap-2 items-center"><input type="checkbox" bind:checked={formSelfRotation} />Allow the application to rotate its own credential</label>
        <label for="rotation-interval">Rotation interval in hours</label>
        <input id="rotation-interval" class="input-field" type="number" min="24" max="8760" disabled={!formSelfRotation} value={formRotationHours ?? ""} placeholder="No schedule" oninput={(event) => { const value = event.currentTarget.value.trim(); formRotationHours = value ? Number(value) : null }} />
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">An enabled rotation client polls the Gateway and stores the replacement secret securely when due. Setting an interval alone does not install that client in the external application.</p>
      </fieldset>

      <fieldset class="space-y-2">
        <legend class="font-medium">MCP servers</legend>
        {#if activatableMcpServers.length === 0}
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">No MCP server in this deployment can run unattended. Servers set to per-user OAuth need a person to authorise in a browser, so they cannot be reached by an integration.</p>
        {:else}
          <div class="rounded-lg border border-[var(--ellmgate-border)] divide-y divide-[var(--ellmgate-border)] max-h-48 overflow-y-auto">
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

      <fieldset class="space-y-2">
        <legend class="font-medium">Client-declared tools</legend>
        <label class="flex gap-2 items-center"><input type="checkbox" bind:checked={formAllowClientTools} />Allow this integration to declare its own tools</label>
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">Agentic clients such as Cline send their own tool list on every request. Leave this off and those requests are refused unless every tool name appears in this key's MCP tool allow-list. Turn it on and the client's own tools pass through; the Gateway never runs them. Tools the Gateway does run stay governed either way.</p>
      </fieldset>

      {#if canaryTokensLicensed}
        <fieldset class="space-y-2">
          <legend class="font-medium">Canary tokens</legend>
          <label class="flex gap-2 items-center"><input type="checkbox" bind:checked={formPlantCanaryTokens} data-testid="ik-plant-canary-tokens" />Plant canary tokens</label>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">The Gateway adds the system canary token to the context of every request this key sends, so a model that leaks its instructions trips an alert. Turn it off for an integration whose traffic must reach the model unchanged. Canary detection still runs on this key's prompts and replies, and every change is recorded in the audit trail.</p>
        </fieldset>
      {/if}

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          {#if editingKey}
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">Current expiry: {editingKey.expiresAt ? new Date(editingKey.expiresAt).toLocaleString() : "Never"}. Leave unchanged to preserve it.</p>
            <label class="flex items-center gap-2 text-sm"><input type="checkbox" checked={expiryChanged && formExpiresHours === null} onchange={(e) => { expiryChanged = e.currentTarget.checked; formExpiresHours = null }} />Remove expiry</label>
          {/if}
          <label for="ik-expires" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Expires in hours</label>
          <input
            id="ik-expires"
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
        </div>
        <div>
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
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center gap-3 px-6 py-4">
      <button type="button" class="btn-primary" disabled={saving || !formLabel.trim() || formRoleIds.length === 0 || modelSelectionIncomplete} onclick={saveKey}>
        {saving ? "Saving…" : editingKey ? "Save changes" : "Create key"}
      </button>
      <button type="button" class="btn-ghost" onclick={resetForm}>Cancel</button>
    </div>
  {/snippet}
</Sheet>
