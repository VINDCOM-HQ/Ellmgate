<script lang="ts">
  import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
  import {
    deploymentIdentityRows,
    type DeploymentIdentityField,
  } from "#lib/enrollment/deployment-identity-view.ts"

  let { identity, loading }: { identity: EnrollmentToken.DeploymentIdentity | null; loading: boolean } = $props()

  let copied = $state<DeploymentIdentityField | null>(null)

  async function copy(field: DeploymentIdentityField, value: string): Promise<void> {
    await navigator.clipboard.writeText(value)
    copied = field
    setTimeout(() => {
      copied = null
    }, 2000)
  }

  let rows = $derived(identity ? deploymentIdentityRows(identity) : [])
</script>

<div class="card space-y-4 p-5">
  <div>
    <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">This deployment</h2>
    <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
      Public values for MDM machine policy and for checking a device during enrolment. None are secret.
    </p>
  </div>
  {#if loading}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Loading…</p>
  {:else if !identity}
    <div class="alert-error rounded-lg px-3 py-2 text-sm" role="alert">The deployment ID could not be loaded.</div>
  {:else}
    <dl class="space-y-3">
      {#each rows as row (row.field)}
        <div>
          <div class="mb-1 flex items-center justify-between gap-3">
            <dt class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">{row.label}</dt>
            <button type="button" class="btn-ghost text-xs" onclick={() => copy(row.field, row.value)}>
              {copied === row.field ? "Copied" : "Copy"}
            </button>
          </div>
          <dd>
            <code
              class="block select-all break-all rounded-md border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] px-3 py-2 font-mono text-sm text-[var(--ellmgate-text)]"
              >{row.display}</code
            >
            <p class="mt-1 text-[11px] text-[var(--ellmgate-text-secondary)]">{row.hint}</p>
          </dd>
        </div>
      {/each}
      {#if !identity.consoleUrl}
        <div class="alert-warning rounded-lg px-3 py-2 text-sm">
          ADMIN_CONSOLE_URL is not set to a valid console address, so devices cannot enrol yet.
        </div>
      {/if}
    </dl>
  {/if}
</div>
