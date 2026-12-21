<script lang="ts">
  import Toggle from "#lib/components/Toggle.svelte"
  import type { WebSearchPolicyForm } from "./web-search-policy-form"

  let {
    config,
    onchange,
  }: {
    config: WebSearchPolicyForm
    onchange: (next: WebSearchPolicyForm) => void
  } = $props()
</script>

<div class="space-y-6">
  {#if !config.enabled}
    <div class="card p-6" data-testid="privacy-policy-off">
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">
        The policy is off, so these settings do not apply. Turn it on under Rules to change them.
      </p>
    </div>
  {:else}
    <div class="card p-6">
      <div class="flex items-start justify-between gap-4">
        <div>
          <h3 class="text-base font-medium text-[var(--ellmgate-text)]">Record search terms in the activity log</h3>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">
            Off by default. Search text is kept for 90 days and can reveal personal details, so check your privacy
            policy and tell your staff first.
          </p>
        </div>
        <Toggle
          checked={config.recordSearchTerms}
          label="Record search terms in the activity log"
          onchange={(recordSearchTerms) => onchange({ ...config, recordSearchTerms })}
        />
      </div>
    </div>

    <div class="card p-6 space-y-4">
      <div class="flex items-start justify-between gap-4">
        <div>
          <h3 class="text-base font-medium text-[var(--ellmgate-text)]">Allow AI shell commands to reach local services</h3>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">
            On by default. Commands can use the user's local development servers, databases and Docker. Internet
            traffic still goes through this policy.
          </p>
        </div>
        <Toggle
          checked={config.allowLocalServices}
          label="Allow AI shell commands to reach local services"
          onchange={(allowLocalServices) => onchange({ ...config, allowLocalServices })}
        />
      </div>
      <details class="rounded-lg border border-[var(--ellmgate-border)]" data-testid="local-services-risk">
        <summary class="cursor-pointer px-3 py-2 text-sm font-medium text-[var(--ellmgate-text)]">
          Risk and where this applies
        </summary>
        <div class="space-y-2 border-t border-[var(--ellmgate-border)] p-3 text-xs text-[var(--ellmgate-text-secondary)]">
          <p>
            A local service that forwards traffic, such as the Docker daemon, an SSH tunnel or a local proxy, can carry
            a command's traffic to the internet outside this policy. Turn this off for the strictest enforcement; local
            servers, databases, Docker and test suites then stop working inside AI shell commands.
          </p>
          <p>
            It matters only where the sandbox confines AI shell commands to the policy: a sandbox policy applies and
            this policy is set to Enforce. On Windows, turning it off stops the policy proxy relaying to the user's
            computer, but direct connections to local services remain possible.
          </p>
        </div>
      </details>
    </div>
  {/if}
</div>
