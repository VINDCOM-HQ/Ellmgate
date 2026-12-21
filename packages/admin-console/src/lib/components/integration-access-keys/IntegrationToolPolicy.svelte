<script lang="ts">
  import type { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
  import { onMount } from "svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { effectiveToolRules, stageToolRule, clientToolInventory, type ToolRule, type ToolRuleChange } from "#lib/integration-tool-policy-draft.ts"

  let { enabled, knownNames = $bindable(), executionRules, addRule, keyId, changes = $bindable(), saving }: { enabled: boolean; knownNames: string[]; executionRules: IntegrationAccessKey.ClientExecutionRules; addRule: (name: string) => void; keyId: string; changes: ToolRuleChange[]; saving: boolean } = $props()
  let savedRules: ToolRule[] = $state([])
  const rules = $derived(effectiveToolRules(savedRules, changes))
  let observed: { name: string; lastSeenAt: string }[] = $state([])
  const inventory = $derived(clientToolInventory(observed, rules))
  let loading = $state(true)
  let error = $state("")
  let kind = $state("client_function")
  let name = $state("")
  const valid = $derived(kind === "client_function" ? /^[A-Za-z0-9_-]{1,64}$/.test(name) : /^[a-zA-Z0-9_./:-]{1,128}$/.test(name) && !name.includes("..") && !/^[/.]/.test(name))
  const gatewayRules = $derived(rules.filter((rule) => rule.capabilityKind !== "client_function"))

  async function load() {
    loading = true
    error = ""
    try {
      const [policy, discovery] = await Promise.all([
        consoleFetch(`/api/v1/gateway-mcp-tool-allowlists?integrationAccessKeyId=${keyId}`),
        consoleFetch(`/api/v1/integration-access-keys/${keyId}/observed-client-tools`),
      ])
      if (!policy.ok || !discovery.ok) throw new Error("Tool permissions could not be loaded. Retry before making changes.")
      savedRules = (await policy.json()).data ?? []
      observed = (await discovery.json()).data ?? []
      knownNames = observed.map((tool) => tool.name)
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "Tool permissions could not be loaded."
    } finally {
      loading = false
    }
  }

  function setRule(tool: string, capabilityKind: string, allowed: boolean) {
    changes = stageToolRule(changes, { capabilityName: tool, capabilityKind, isAllowed: allowed })
    name = ""
  }

  onMount(load)
</script>

<div class="space-y-5">
  <p class="text-sm text-[var(--muted-foreground)]">Changes apply when you save. Execution rules still apply after you unblock a tool.</p>
  {#if error}<div role="alert" class="rounded-lg border border-[var(--destructive)] p-3 text-sm">{error} <button type="button" class="btn-ghost" disabled={saving} onclick={load}>Retry</button></div>{/if}
  {#if loading}
    <p role="status" class="text-sm text-[var(--muted-foreground)]">Loading tool permissions…</p>
  {:else}
    {#each [{ title: "Gateway tool permissions", entries: gatewayRules }] as group (group.title)}
      <section class="space-y-2">
        <h4 class="text-sm font-semibold">{group.title}</h4>
        {#if group.entries.length === 0}
          <p class="text-sm text-[var(--muted-foreground)]">No explicit permissions.</p>
        {:else}
          <ul class="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
            {#each group.entries as rule (rule.id)}
              <li class="flex flex-wrap items-center gap-3 px-3 py-2">
                <span class="min-w-0 flex-1 break-all font-mono text-xs">{rule.capabilityNameNormalised}</span>
                <span class="badge {rule.enabled && rule.isAllowed ? 'badge-green' : 'badge-gray'}">{rule.enabled && rule.isAllowed ? "Allowed" : "Blocked"}</span>
                <button type="button" class="btn-ghost" disabled={saving || !!error} onclick={() => setRule(rule.capabilityNameNormalised, rule.capabilityKind, !(rule.enabled && rule.isAllowed))}>{rule.enabled && rule.isAllowed ? "Block" : "Allow"}</button>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/each}
    <section class="space-y-2">
      <div class="flex items-center justify-between gap-3">
        <h4 class="text-sm font-semibold">Client tools</h4>
        <button type="button" class="btn-ghost" disabled={saving || loading} onclick={load}>Refresh</button>
      </div>
      <p class="text-xs text-[var(--muted-foreground)]">Observed names stay for 30 days. Blocks stay until you unblock them.</p>
      {#if inventory.length === 0}
        <p class="text-sm text-[var(--muted-foreground)]">No tools observed yet. Send a request with tools, then refresh.</p>
      {:else}
        <ul class="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
          {#each inventory as tool (tool.name)}
            {@const conditional = executionRules.some((rule) => rule.tool === tool.name)}
            {@const status = !enabled ? "Disabled" : tool.blocked ? "Blocked" : conditional ? "Conditional" : "Unblocked"}
            <li class="flex flex-wrap items-center gap-3 px-3 py-2">
              <span class="min-w-0 flex-1 break-all font-mono text-xs">{tool.name}</span>
              <span class="badge {status === 'Unblocked' ? 'badge-green' : 'badge-gray'}">{status}</span>
              <button type="button" class="btn-ghost" aria-label={`Add rule for ${tool.name}`} disabled={saving || !!error || executionRules.length >= 32} onclick={() => addRule(tool.name)}>Add rule</button>
              <button type="button" class="btn-ghost" aria-label={`${tool.blocked ? "Unblock" : "Block"} ${tool.name}`} disabled={saving || !!error} onclick={() => setRule(tool.name, "client_function", tool.blocked)}>{tool.blocked ? "Unblock" : "Block"}</button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
    <details class="rounded-lg border border-[var(--border)] p-3">
      <summary class="cursor-pointer text-sm font-medium">Add a tool by name</summary>
      <div class="mt-3 space-y-3">
        <label class="block text-sm" for="ik-tool-kind">Runs in</label>
        <select id="ik-tool-kind" class="select-field" bind:value={kind}>
          <option value="client_function">External client</option>
          <option value="mcp_tool">Gateway — MCP server</option>
          <option value="function_tool">Gateway — managed function</option>
        </select>
        <label class="block text-sm" for="ik-tool-name">Exact tool name</label>
        <input id="ik-tool-name" class="input-field font-mono" bind:value={name} maxlength={kind === "client_function" ? 64 : 128} aria-describedby="ik-tool-name-help" />
        <p id="ik-tool-name-help" class="text-xs text-[var(--muted-foreground)]">{kind === "client_function" ? "Case-sensitive. Use letters, numbers, underscores or hyphens, up to 64 characters. A block applies only to this exact name." : "Use the tool's policy name from the Gateway catalogue. This permission only narrows existing access."}</p>
        <div class="flex gap-2">{#if kind !== "client_function"}<button type="button" class="btn-secondary" disabled={saving || !!error || !valid} onclick={() => setRule(name, kind, true)}>Allow tool</button>{/if}<button type="button" class="btn-ghost" disabled={saving || !!error || !valid} onclick={() => setRule(name, kind, false)}>Block tool</button></div>
      </div>
    </details>
  {/if}
</div>
