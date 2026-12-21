<script lang="ts">
  import { enhance } from "$app/forms"
  import { Building2, ChevronDown, ExternalLink, KeyRound } from "@lucide/svelte"
  import ActivationPrivacyNotice from "#lib/components/ActivationPrivacyNotice.svelte"
  import { hasEnterpriseLicenseKeyInput } from "#lib/license-page.ts"
  import { EDITIONS_PAGE_URL, type FeatureGroup } from "#lib/license-summary.ts"

  let {
    canManage,
    serverConfigured,
    additions,
    interestIsPrimary,
    wide = false,
    showKeyForm = $bindable(false),
    onSettled,
  }: {
    canManage: boolean
    serverConfigured: boolean
    additions: readonly FeatureGroup[]
    interestIsPrimary: boolean
    wide?: boolean
    showKeyForm?: boolean
    onSettled: (update: () => Promise<void>, succeeded: boolean) => Promise<void>
  } = $props()

  let licenseKey = $state("")
  let notes = $state("")
  let activating = $state(false)
  let requesting = $state(false)

  const keyReady = $derived(hasEnterpriseLicenseKeyInput(licenseKey))
  const interestClass = $derived(interestIsPrimary && !keyReady ? "btn-primary" : "btn-secondary")
</script>

<section class="card flex flex-col gap-5 p-6" aria-labelledby="enterprise-activation-title">
  <div class="flex items-start justify-between gap-3">
    <div>
      <h3 id="enterprise-activation-title" class="font-display text-lg font-semibold text-[var(--ellmgate-text)]">Enterprise</h3>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Launching soon. Register interest, or activate a key you were given.</p>
    </div>
    <span class="badge badge-cyan shrink-0">Launching soon</span>
  </div>

  <div class="grid gap-5 {wide ? 'xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] xl:items-start xl:gap-8' : ''}">
    <div class="rounded-lg border border-[var(--ellmgate-border)] p-4">
      <div class="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h4 class="text-sm font-medium text-[var(--ellmgate-text)]">What Enterprise adds</h4>
        <a
          href={EDITIONS_PAGE_URL}
          target="_blank"
          rel="noopener noreferrer"
          class="link-primary inline-flex items-center gap-1 text-xs"
        >
          Compare editions
          <ExternalLink class="h-3 w-3" aria-hidden="true" />
          <span class="sr-only">(opens ellmgate.ai in a new tab)</span>
        </a>
      </div>
      <dl class="grid gap-3 sm:grid-cols-2">
        {#each additions as group (group.id)}
          <div class="min-w-0">
            <dt class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">{group.label}</dt>
            <dd class="mt-1 text-sm leading-relaxed text-[var(--ellmgate-text)]">{group.features.join(" · ")}</dd>
          </div>
        {/each}
      </dl>
    </div>

    <div class="flex flex-col gap-5">
      <form
        method="POST"
        action="?/requestEnterprise"
        use:enhance={() => {
          requesting = true
          return async ({ update }) => {
            requesting = false
            await update()
          }
        }}
        class="flex flex-col gap-3"
      >
        <div>
          <label for="enterpriseRequestNotes" class="mb-1.5 block text-sm font-medium text-[var(--ellmgate-text)]">
            Details for your request <span class="font-normal text-[var(--ellmgate-text-secondary)]">(optional)</span>
          </label>
          <textarea
            id="enterpriseRequestNotes"
            name="notes"
            bind:value={notes}
            rows="2"
            maxlength="2000"
            placeholder="Team size or timeline"
            class="input-field w-full resize-y"
          ></textarea>
        </div>
        <ActivationPrivacyNotice kind="request" />
        <div>
          <button
            type="submit"
            disabled={requesting || !serverConfigured || keyReady || !canManage}
            class="{interestClass} inline-flex items-center gap-2"
          >
            <Building2 class="h-4 w-4" aria-hidden="true" />
            {requesting ? "Registering interest…" : "Register interest"}
          </button>
        </div>
      </form>

      <div class="border-t border-[var(--ellmgate-border)] pt-4">
        <button
          type="button"
          class="key-toggle inline-flex items-center gap-1.5 rounded-md text-sm font-medium"
          aria-expanded={showKeyForm}
          aria-controls="enterprise-key-form"
          onclick={() => {
            showKeyForm = !showKeyForm
          }}
        >
          <ChevronDown class="key-toggle-chevron h-4 w-4" aria-hidden="true" />
          Already have a license key?
        </button>

        {#if showKeyForm}
          <form
            id="enterprise-key-form"
            method="POST"
            action="?/activate"
            use:enhance={() => {
              activating = true
              return async ({ update, result }) => {
                activating = false
                await onSettled(update, result.type === "success")
              }
            }}
            class="mt-4 flex flex-col gap-3"
          >
            <div>
              <label for="licenseKey" class="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-[var(--ellmgate-text)]">
                <KeyRound class="h-3.5 w-3.5" aria-hidden="true" />
                Enterprise license key
              </label>
              <input
                id="licenseKey"
                name="licenseKey"
                type="text"
                bind:value={licenseKey}
                placeholder="ELLM-ENTERPRISE-..."
                autocomplete="off"
                spellcheck="false"
                required
                class="input-field w-full font-mono"
              />
            </div>
            <ActivationPrivacyNotice kind="activate" />
            <div>
              <button
                type="submit"
                disabled={activating || !licenseKey || !serverConfigured || !canManage}
                class="{keyReady ? 'btn-primary' : 'btn-secondary'} inline-flex items-center gap-2"
              >
                <KeyRound class="h-4 w-4" aria-hidden="true" />
                {activating ? "Activating…" : "Activate Enterprise license"}
              </button>
            </div>
          </form>
        {/if}
      </div>
    </div>
  </div>
</section>

<style>
  .key-toggle {
    color: var(--ellmgate-text-secondary);
    transition: color 150ms ease;
  }

  .key-toggle:hover {
    color: var(--ellmgate-text);
  }

  .key-toggle:focus-visible {
    outline: 2px solid var(--ellmgate-primary);
    outline-offset: 2px;
  }

  .key-toggle :global(.key-toggle-chevron) {
    transition: transform 150ms ease;
  }

  .key-toggle[aria-expanded="true"] :global(.key-toggle-chevron) {
    transform: rotate(180deg);
  }

  @media (prefers-reduced-motion: reduce) {
    .key-toggle,
    .key-toggle :global(.key-toggle-chevron) {
      transition: none;
    }
  }
</style>
