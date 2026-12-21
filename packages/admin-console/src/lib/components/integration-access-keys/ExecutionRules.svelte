<script lang="ts">
  import { tick } from "svelte"
  import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"

  let { rules = $bindable(), knownNames, saving }: {
    rules: IntegrationAccessKey.ClientExecutionRules
    knownNames: string[]
    saving: boolean
  } = $props()

  export async function add(tool = "") {
    if (saving || rules.length >= 32) return
    const index = rules.length
    rules = [...rules, { tool, operation: "command", path: "", value: "" }]
    await tick()
    document.getElementById(`ik-${tool ? "path" : "tool"}-${index}`)?.focus()
  }

  function remove(index: number) {
    rules = rules.filter((_, i) => i !== index)
    void tick().then(() => document.getElementById("ik-add-rule")?.focus())
  }
</script>

<fieldset disabled={saving} class="space-y-3 text-sm" aria-describedby="ik-execution-help">
  <legend class="font-medium">Execution rules</legend>
  <p id="ik-execution-help" class="text-xs text-[var(--muted-foreground)]">Block matching calls only. Select an advertised tool or enter its exact name. Other calls remain available unless blocked separately.</p>
  <datalist id="ik-discovered-tools">
    {#each knownNames as name (name)}<option value={name}></option>{/each}
  </datalist>
  {#each rules as rule, i (i)}
    {@const named = rule.operation === "program" || rule.operation === "action"}
    {@const invalid = !IntegrationAccessKey.ClientExecutionRule.safeParse(rule).success}
    {@const duplicate = rules.slice(0, i).some((other) => other.tool === rule.tool && other.path === rule.path && other.operation === rule.operation && other.value === rule.value)}
    <fieldset class="space-y-2 rounded-lg border border-[var(--border)] px-3 pb-3">
      <legend class="px-1 text-xs font-medium">Block rule {i + 1}</legend>
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <label class="grid gap-1">Tool name
          <input id={"ik-tool-" + i} class="input-field min-w-0" list="ik-discovered-tools" maxlength="64" bind:value={rule.tool} autocomplete="off" />
        </label>
        <label class="grid gap-1">Block
          <select class="select-field min-w-0" value={rule.operation} onchange={(event) => {
            rule.operation = event.currentTarget.value as IntegrationAccessKey.ClientExecutionRule["operation"]
            rule.value = ""
          }}>
            <option value="command">Shell command</option>
            <option value="script">Inline script</option>
            <option value="program">Specific program</option>
            <option value="action">Specific action</option>
          </select>
        </label>
        <label class="grid gap-1">Argument path
          <input id={"ik-path-" + i} class="input-field min-w-0" bind:value={rule.path} maxlength="128" placeholder="job.command" autocomplete="off" />
        </label>
        {#if named}
          <label class="grid gap-1">{rule.operation === "program" ? "Program name" : "Action name"}
            <input class="input-field min-w-0" bind:value={rule.value} maxlength="64" autocomplete="off" />
          </label>
        {/if}
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-xs text-[var(--muted-foreground)]">
          {#if rule.operation === "program"}Matches the executable filename or first item of an argument array. Shell text is not parsed.
          {:else if rule.operation === "action"}Matches the exact action string.
          {:else}Blocks every call containing this field, regardless of its value.{/if}
          Use dots for nested fields. Names are case-sensitive. Missing fields pass. Invalid field types block the call.
        </p>
        <button type="button" class="btn-ghost" aria-label={"Remove rule " + (i + 1)} onclick={() => remove(i)}>Remove</button>
      </div>
      {#if invalid || duplicate}
        <p role="status" class="text-xs text-[var(--destructive)]">{duplicate ? "This rule already exists." : "Enter a tool, a path of up to six fields and any required name. Use letters, numbers, underscores or hyphens."}</p>
      {/if}
    </fieldset>
  {/each}
  <button type="button" id="ik-add-rule" class="btn-ghost" disabled={rules.length >= 32} onclick={() => add()}>Add execution rule</button>
  {#if rules.length >= 32}<span class="text-xs">32 rules maximum</span>{/if}
</fieldset>
