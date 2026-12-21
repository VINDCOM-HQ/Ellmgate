<script lang="ts">
  import type { PolicyRule } from "#lib/permission-rules.ts"

  let {
    rule,
    onupdate,
    onflag,
  }: {
    rule: PolicyRule
    onupdate: (field: keyof PolicyRule, value: string | undefined) => void
    onflag: (field: "recursive" | "force", value: boolean | undefined) => void
  } = $props()

  function flagSelectValue(value: boolean | undefined): string {
    return value === undefined ? "" : value ? "yes" : "no"
  }

  function parseFlagSelect(value: string): boolean | undefined {
    return value === "" ? undefined : value === "yes"
  }
</script>

<div class="grid grid-cols-[120px_1fr_120px] gap-2 items-center pl-1">
  <select
    value={rule.intent ?? ""}
    class="select-field text-xs"
    title="When set, this rule fires on the parsed shell intent regardless of which shell (bash, powershell, cmd, wsl) the LLM picks."
    onchange={(e) => onupdate("intent", e.currentTarget.value || undefined)}
  >
    <option value="">Literal pattern</option>
    <option value="delete">Intent: delete</option>
    <option value="write">Intent: write</option>
    <option value="read">Intent: read</option>
    <option value="network">Intent: network</option>
    <option value="env">Intent: env</option>
  </select>
  {#if rule.intent === "delete" || rule.intent === "write" || rule.intent === "read"}
    <input
      type="text"
      value={rule.pathPattern ?? ""}
      placeholder="Path glob (e.g. /etc/**, ~/.aws/**, *.env)"
      class="input-field text-xs font-mono"
      oninput={(e) => onupdate("pathPattern", e.currentTarget.value)}
    />
  {:else if rule.intent === "network"}
    <input
      type="text"
      value={rule.urlPattern ?? ""}
      placeholder="URL glob (e.g. https://api.internal/*)"
      class="input-field text-xs font-mono"
      oninput={(e) => onupdate("urlPattern", e.currentTarget.value)}
    />
  {:else if rule.intent === "env"}
    <input
      type="text"
      value={rule.envPattern ?? ""}
      placeholder="Env var glob (e.g. AWS_*, *_TOKEN)"
      class="input-field text-xs font-mono"
      oninput={(e) => onupdate("envPattern", e.currentTarget.value)}
    />
  {:else}
    <span class="text-xs text-[var(--ellmgate-text-secondary)] italic">Pick an intent to apply shell-agnostic matching.</span>
  {/if}
  <span></span>
</div>
{#if rule.intent === "delete"}
  <div class="grid grid-cols-[120px_1fr_120px] gap-2 items-center pl-1">
    <span class="text-xs text-[var(--ellmgate-text-secondary)] pl-1">Flags</span>
    <div class="flex items-center gap-3">
      <label class="flex items-center gap-1.5 text-xs text-[var(--ellmgate-text-secondary)]">
        Recursive
        <select
          value={flagSelectValue(rule.recursive)}
          class="select-field text-xs"
          title="Match the parsed command's recursive flag (e.g. rm -r/-R, PowerShell -Recurse, cmd /s). Any matches either value -- set to distinguish rm -rf from a non-recursive rm -f."
          onchange={(e) => onflag("recursive", parseFlagSelect(e.currentTarget.value))}
        >
          <option value="">Any</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      </label>
      <label class="flex items-center gap-1.5 text-xs text-[var(--ellmgate-text-secondary)]">
        Force
        <select
          value={flagSelectValue(rule.force)}
          class="select-field text-xs"
          title="Match the parsed command's force flag (e.g. rm -f, PowerShell -Force). Any matches either value."
          onchange={(e) => onflag("force", parseFlagSelect(e.currentTarget.value))}
        >
          <option value="">Any</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      </label>
    </div>
    <span></span>
  </div>
{/if}
