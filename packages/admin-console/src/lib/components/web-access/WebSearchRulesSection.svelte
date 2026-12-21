<script lang="ts">
  import Toggle from "#lib/components/Toggle.svelte"
  import PolicyChoice from "./PolicyChoice.svelte"
  import type { WebSearchPolicyForm } from "./web-search-policy-form"

  let {
    config,
    onchange,
  }: {
    config: WebSearchPolicyForm
    onchange: (next: WebSearchPolicyForm) => void
  } = $props()

  const ENFORCEMENT_OPTIONS = [
    { value: "enforce", label: "Enforce", description: "Blocked sites are refused and blocked results are withheld." },
    {
      value: "observe",
      label: "Observe only",
      description: "Nothing is blocked by your domain rules. What they would block is logged as Would block.",
    },
  ] as const

  const MODE_OPTIONS = [
    { value: "blocklist", label: "Blocklist", description: "Allow every site except the ones you block. Best for most organisations." },
    { value: "allowlist", label: "Allowlist", description: "Block every site except the ones you allow. Strictest control." },
  ] as const
</script>

<div class="space-y-6">
  <div class="card p-6">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h3 class="text-base font-medium text-[var(--ellmgate-text)]">Apply the web search policy</h3>
        <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">
          {config.enabled
            ? "Web searches, page fetches, AI shell commands and tool calls are checked against these rules."
            : "Off. No domain filtering applies, whatever the lists on this page hold."}
        </p>
      </div>
      <Toggle
        checked={config.enabled}
        label="Apply the web search policy"
        onchange={(enabled) => onchange({ ...config, enabled })}
      />
    </div>
  </div>

  {#if config.enabled}
    <div class="card p-6 space-y-4">
      <div>
        <h3 class="text-base font-medium text-[var(--ellmgate-text)]">Filtering mode</h3>
        <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">Choose where to start, then list sites under Domains.</p>
      </div>
      <PolicyChoice
        name="Filtering mode"
        options={MODE_OPTIONS}
        value={config.mode}
        onselect={(mode) => onchange({ ...config, mode })}
      />
    </div>

    <div class="card p-6 space-y-4">
      <div>
        <h3 class="text-base font-medium text-[var(--ellmgate-text)]">Enforcement</h3>
        <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">Try a new policy in Observe only, check the activity log, then switch to Enforce.</p>
      </div>
      <PolicyChoice
        name="Enforcement"
        options={ENFORCEMENT_OPTIONS}
        value={config.enforcement}
        onselect={(enforcement) => onchange({ ...config, enforcement })}
      />
      {#if config.enforcement === "observe"}
        <div class="alert alert-warning" role="status" data-testid="observe-mode-warning">
          <span>
            <span class="font-medium">Observe only is on.</span> Agents can reach sites your rules list as blocked.
            Private addresses, credential checks and rate limits still apply.
          </span>
        </div>
      {/if}
    </div>
  {/if}
</div>
