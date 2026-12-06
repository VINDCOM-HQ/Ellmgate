<script lang="ts">
  import { ExternalLink } from "@lucide/svelte"
  import {
    modelsForRole,
    policiesForRole,
    policyTypeLabel,
    type ModelSummary,
    type PolicySummary,
  } from "#lib/role-form-lookups.ts"

  let {
    roleId,
    policies,
    models,
    loading,
    failed,
  }: {
    roleId: string | null
    policies: readonly PolicySummary[]
    models: readonly ModelSummary[]
    loading: boolean
    failed: boolean
  } = $props()

  const rolePolicies = $derived(roleId ? policiesForRole(policies, roleId) : { scoped: [], everyone: [] })
  const roleModels = $derived(roleId ? modelsForRole(models, roleId) : [])
</script>

<section class="space-y-4 rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4">
  <div>
    <h4 class="text-sm font-medium text-[var(--ellmgate-text)]">Tools, files and models</h4>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Tool, file and content rules live on <a href="/policies" class="text-[var(--ellmgate-primary)] hover:underline">Policies</a>,
      and model access lives on <a href="/models" class="text-[var(--ellmgate-primary)] hover:underline">Models</a>. Scope a policy or model to this role there.
    </p>
  </div>

  {#if !roleId}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Once the role is created, the policies and models that apply to it are listed here.
    </p>
  {:else if loading}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">Loading policies and models...</p>
  {:else if failed}
    <p class="text-xs text-[var(--ellmgate-warning)]">Policies and models could not be loaded. Open the Policies and Models pages to check them.</p>
  {:else}
    <div>
      <h5 class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] mb-2">Policies that apply to this role</h5>
      {#if rolePolicies.scoped.length === 0}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">
          No policy is scoped to this role yet. <a href="/policies" class="text-[var(--ellmgate-primary)] hover:underline">Add one on Policies</a>.
        </p>
      {:else}
        <ul class="space-y-1">
          {#each rolePolicies.scoped as policy (policy.id)}
            <li>
              <a href="/policies" class="inline-flex items-center gap-1.5 text-sm text-[var(--ellmgate-text)] hover:text-[var(--ellmgate-primary)]">
                {policy.name}
                <span class="text-xs text-[var(--ellmgate-text-secondary)]">{policyTypeLabel(policy.type)}</span>
                <ExternalLink class="h-3 w-3" />
              </a>
            </li>
          {/each}
        </ul>
      {/if}
      {#if rolePolicies.everyone.length > 0}
        <p class="mt-2 text-xs text-[var(--ellmgate-text-secondary)]">
          {rolePolicies.everyone.length} more {rolePolicies.everyone.length === 1 ? "policy has" : "policies have"} no role scope and {rolePolicies.everyone.length === 1 ? "applies" : "apply"} to everyone, including this role.
        </p>
      {/if}
    </div>

    <div>
      <h5 class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] mb-2">Models this role can use</h5>
      {#if roleModels.length === 0}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">
          No enabled model is open to this role. <a href="/models" class="text-[var(--ellmgate-primary)] hover:underline">Choose models on Models</a>.
        </p>
      {:else}
        <ul class="flex flex-wrap gap-2">
          {#each roleModels as model (model.id)}
            <li>
              <a
                href="/models"
                class="inline-flex items-center gap-1.5 rounded-full border border-[var(--ellmgate-border)] px-2.5 py-0.5 text-xs text-[var(--ellmgate-text)] hover:border-[var(--ellmgate-primary)]"
              >
                <span class="font-mono">{model.modelId}</span>
                {#if model.providerId}
                  <span class="text-[var(--ellmgate-text-secondary)]">{model.providerId}</span>
                {/if}
              </a>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</section>
