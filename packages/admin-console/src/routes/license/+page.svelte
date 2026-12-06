<script lang="ts">
  import { enhance } from "$app/forms"
  import Sheet from "#lib/components/Sheet.svelte"
  import { refreshAll } from "$app/navigation"
  import { page } from "$app/state"
  import { onMount } from "svelte"
  import { CircleHelp, X, KeyRound, ChevronDown, ChevronUp, Bot, Settings, Sparkles, Building2, Shield, Activity, Layers, Users, Server, Scale } from "@lucide/svelte"
  import type { Component } from "svelte"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import LicenseLegalPanel from "#lib/components/LicenseLegalPanel.svelte"
  import ActivationPrivacyNotice from "#lib/components/ActivationPrivacyNotice.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import {
    LICENSE_ACTIVATION_SECTION_ID,
    hasEnterpriseLicenseKeyInput,
    scrollToLicenseActivationSection,
  } from "#lib/license-page.ts"

  let { data, form } = $props()

  const activationServerUrl = $derived(data.license.activationServerUrl)
  const activationServerConfigured = $derived(data.license.activationServerConfigured)
  const canManageLicence = $derived(page.data.permissionFlags?.manage_platform === true)

  let licenseKey = $state("")
  let enterpriseRequestNotes = $state("")
  let activatingCommunity = $state(false)
  let activatingEnterprise = $state(false)
  let requestingEnterprise = $state(false)
  let deactivating = $state(false)
  let showHelp = $state(false)
  let showSoftwareLicence = $state(false)
  let showEnterpriseKeyForm = $state(false)
  let showDeactivateConfirm = $state(false)
  let deactivateForm = $state<HTMLFormElement | null>(null)

  $effect(() => {
    if (form?.error && !form?.community) {
      showEnterpriseKeyForm = true
    }
  })

  const enterpriseKeyReady = $derived(hasEnterpriseLicenseKeyInput(licenseKey))

  const license = $derived(data.license)
  const isUnactivated = $derived(!license.licensed)
  const hasCommunityEdition = $derived(license.licensed)
  const hasEnterpriseEdition = $derived(license.licensed && license.tier === "enterprise")
  const canActivateCommunity = $derived(
    isUnactivated || license.status === "expired" || license.status === "suspended",
  )
  const canActivateEnterprise = $derived(!hasEnterpriseEdition)
  const showCommunityLicenseCard = $derived(canActivateCommunity || hasCommunityEdition)

  type LicenseHighlight = {
    label: string
    icon: Component<{ class?: string }>
  }

  const communityHighlights: LicenseHighlight[] = [
    { label: "Console assistant for administrators", icon: Bot },
    { label: "Core Community administration features", icon: Settings },
    { label: "Free self-activation — no license key required", icon: Sparkles },
  ]

  const enterpriseHighlights: LicenseHighlight[] = [
    { label: "OIDC / SSO and enterprise identity", icon: KeyRound },
    { label: "Advanced data protection and shadow AI", icon: Shield },
    { label: "SIEM export and operational telemetry", icon: Activity },
    { label: "All Community features included", icon: Layers },
  ]
  const isExpiring = $derived.by(() => {
    if (!license.expiresAt) return false
    const daysLeft = (new Date(license.expiresAt).getTime() - Date.now()) / 86400_000
    return daysLeft <= 14 && daysLeft > 0
  })
  const daysUntilExpiry = $derived.by(() => {
    if (!license.expiresAt) return null
    return Math.ceil((new Date(license.expiresAt).getTime() - Date.now()) / 86400_000)
  })

  const featureMatrix = $derived(
    (license.featureCatalog ?? []).map((entry) => ({
      ...entry,
      access: (license.featureAccess?.[entry.key] ?? "needs_enterprise") as FeatureAccess,
    })),
  )

  function featureStatusLabel(access: FeatureAccess): string {
    if (access === "available") return "Included"
    if (access === "needs_community") return "Community"
    if (access === "needs_enterprise") return "Enterprise"
    return "Unavailable"
  }

  function featureStatusVariant(access: FeatureAccess): "green" | "blue" | "purple" | "gray" | "amber" {
    if (access === "available") return "green"
    if (access === "needs_community") return "blue"
    if (access === "needs_enterprise") return "purple"
    if (access === "unavailable") return "amber"
    return "gray"
  }

  function tierBadgeVariant(tier: string): "gray" | "blue" | "purple" {
    if (tier === "community") return "blue"
    if (tier === "enterprise") return "purple"
    return "gray"
  }

  function statusBadgeVariant(status: string): "green" | "amber" | "red" | "gray" {
    if (status === "active") return "green"
    if (status === "grace_period") return "amber"
    if (status === "expired" || status === "suspended") return "red"
    return "gray"
  }

  function formatStatusLabel(status: string): string {
    if (status === "grace_period") return "Grace period"
    return status.charAt(0).toUpperCase() + status.slice(1)
  }

  async function afterLicenseFormUpdate(update: () => Promise<void>, succeeded: boolean): Promise<void> {
    await update()
    if (!succeeded) return
    notifyGettingStartedChanged({ source: "license" })
    await refreshAll()
  }

  $effect(() => {
    if (page.url.pathname !== "/license") return
    if (page.url.hash !== `#${LICENSE_ACTIVATION_SECTION_ID}`) return
    requestAnimationFrame(() => {
      scrollToLicenseActivationSection()
    })
  })

  onMount(() => {
    if (window.location.hash === `#${LICENSE_ACTIVATION_SECTION_ID}`) {
      requestAnimationFrame(() => {
        scrollToLicenseActivationSection()
      })
    }
  })
</script>

<svelte:head>
  <title>License - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="License"
    description="Manage your edition, enabled features, and activation status."
  >
    {#snippet actions()}
      <button class="icon-btn" onclick={() => { showSoftwareLicence = true }} aria-label="Software licence" title="Ellmgate software licence">
        <Scale class="h-4 w-4" />
      </button>
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="About licensing">
        <CircleHelp class="h-4 w-4" />
      </button>
      <Badge variant={tierBadgeVariant(license.tier)}>
        {license.tier.charAt(0).toUpperCase() + license.tier.slice(1)}
      </Badge>
      <Badge variant={statusBadgeVariant(license.status)}>
        {formatStatusLabel(license.status)}
      </Badge>
    {/snippet}
  </PageHeader>

  <LicenseLegalPanel
    bind:open={showSoftwareLicence}
    model={data.softwareLicence.model}
    documents={data.softwareLicence.documents}
  />

  {#if !canManageLicence}
    <div role="note" class="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
      Changing the licence needs the manage platform permission. Ask an administrator to activate, request or deactivate a licence.
    </div>
  {/if}

  {#if license.status === "grace_period" && license.gracePeriodUntil}
    <div class="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-700/50 dark:bg-amber-900/20 dark:text-amber-200">
      License expired. Grace period ends {new Date(license.gracePeriodUntil).toLocaleDateString()}.
      Activate a new license to continue using all features.
    </div>
  {/if}

  {#if license.status === "expired"}
    <div class="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-700/50 dark:bg-red-900/20 dark:text-red-200">
      License expired. Agent sessions are blocked. Please activate a valid license key.
    </div>
  {/if}

  {#if isExpiring && license.status === "active"}
    <div class="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-700/50 dark:bg-amber-900/20 dark:text-amber-200">
      License expires in {daysUntilExpiry} day{daysUntilExpiry === 1 ? "" : "s"}.
      Contact your administrator to renew.
    </div>
  {/if}

  <div class="card p-6">
    <h2 class="mb-4 text-lg font-medium text-[var(--ellmgate-text)]">Details</h2>
    <dl class="grid grid-cols-2 gap-4 text-sm">
      <div>
        <dt class="text-[var(--ellmgate-text-secondary)]">Edition</dt>
        <dd class="font-medium text-[var(--ellmgate-text)]">
          {license.tier.charAt(0).toUpperCase() + license.tier.slice(1)}
        </dd>
      </div>
      <div>
        <dt class="text-[var(--ellmgate-text-secondary)]">Status</dt>
        <dd class="font-medium text-[var(--ellmgate-text)]">{formatStatusLabel(license.status)}</dd>
      </div>
      <div>
        <dt class="text-[var(--ellmgate-text-secondary)]">Expiry</dt>
        <dd class="font-medium text-[var(--ellmgate-text)]">
          {#if license.expiresAt}
            {new Date(license.expiresAt).toLocaleDateString()}
          {:else}
            Never (perpetual)
          {/if}
        </dd>
      </div>
      <div>
        <dt class="text-[var(--ellmgate-text-secondary)]">Last check</dt>
        <dd class="font-medium text-[var(--ellmgate-text)]">
          {#if license.lastCheckAt}
            {new Date(license.lastCheckAt).toLocaleString()}
          {:else}
            Never
          {/if}
        </dd>
      </div>
    </dl>
  </div>

  {#if form?.success && form?.community}
    <div class="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-700/50 dark:bg-green-900/20 dark:text-green-200">
      Community licence activated.
    </div>
  {/if}

  {#if form?.error}
    <div class="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-700/50 dark:bg-red-900/20 dark:text-red-200">
      {form.error}
    </div>
  {/if}

  <div
    id={LICENSE_ACTIVATION_SECTION_ID}
    class="scroll-mt-24 grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-stretch"
  >
    {#if showCommunityLicenseCard}
      <div class="card flex min-h-[28rem] flex-col p-6">
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-100 dark:bg-blue-500/15">
              <Users class="h-5 w-5 text-blue-600 dark:text-blue-400" />
            </div>
            <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Community license</h2>
          </div>
          {#if hasCommunityEdition}
            <Badge variant="green">Active</Badge>
          {:else}
            <Badge variant="blue">Free</Badge>
          {/if}
        </div>

        <p class="mt-2 min-h-[2.75rem] text-sm text-[var(--ellmgate-text-secondary)]">
          Unlock the console assistant and core Community features with free self-activation through the official activation server.
        </p>

        <ul class="mt-4 space-y-2.5">
          {#each communityHighlights as highlight (highlight.label)}
            {@const HighlightIcon = highlight.icon}
            <li class="flex items-start gap-2.5 text-sm text-[var(--ellmgate-text)]">
              <div class="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-blue-50 dark:bg-blue-500/10">
                <HighlightIcon class="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              </div>
              <span class="pt-1">{highlight.label}</span>
            </li>
          {/each}
        </ul>

        <div class="mt-auto space-y-4 border-t border-slate-200 pt-5 dark:border-slate-700">
          {#if canActivateCommunity}
            <form
              method="POST"
              action="?/activateCommunity"
              use:enhance={() => {
                activatingCommunity = true
                return async ({ update, result }) => {
                  activatingCommunity = false
                  await afterLicenseFormUpdate(update, result.type === "success")
                }
              }}
              class="space-y-4"
            >
              <div>
                <span class="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-[var(--ellmgate-text)]">
                  <Server class="h-3.5 w-3.5" />
                  Activation server
                </span>
                {#if activationServerConfigured}
                  <p class="break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
                    {activationServerUrl}
                  </p>
                  <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
                    VINDCOM activation service. The console needs outbound HTTPS to this address.
                  </p>
                {:else}
                  <p class="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-600/40 dark:bg-amber-900/20 dark:text-amber-100">
                    No activation server in this test build. Set ACTIVATION_SERVER_URL and restart to enable activation.
                  </p>
                {/if}
              </div>
              <ActivationPrivacyNotice kind="activate" />
              <div class="flex justify-center">
                <button
                  type="submit"
                  disabled={activatingCommunity || !activationServerConfigured || !canManageLicence}
                  class="btn-primary inline-flex items-center gap-2"
                >
                  <Sparkles class="h-4 w-4" />
                  {activatingCommunity ? "Activating…" : "Activate Community license"}
                </button>
              </div>
            </form>
          {:else}
            <div class="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
              {#if hasEnterpriseEdition}
                Community capabilities are included with your Enterprise edition.
              {:else}
                Community license is active. Enterprise features remain visible in the console but stay locked until you activate Enterprise.
              {/if}
            </div>
          {/if}
        </div>
      </div>
    {/if}

    <div class="card flex min-h-[28rem] flex-col p-6 {!showCommunityLicenseCard ? 'lg:col-span-2' : ''}">
      <div class="flex items-start justify-between gap-3">
        <div class="flex min-w-0 items-center gap-3">
          <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--ellmgate-accent)_14%,transparent)]">
            <Building2 class="h-5 w-5 text-[var(--ellmgate-accent)]" />
          </div>
          <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Enterprise license</h2>
        </div>
        {#if hasEnterpriseEdition}
          <Badge variant="green">Active</Badge>
        {:else}
          <Badge variant="purple">Launching soon</Badge>
        {/if}
      </div>

      <p class="mt-2 min-h-[2.75rem] text-sm text-[var(--ellmgate-text-secondary)]">
        {#if hasEnterpriseEdition}
          Your Enterprise licence is active: SSO, advanced data protection, SIEM export and the full Enterprise feature set are unlocked.
        {:else}
          Enterprise is launching soon, adding SSO, advanced data protection, SIEM export and the full Enterprise feature set. Register your interest below, or activate a key you have been given.
        {/if}
      </p>

      <ul class="mt-4 space-y-2.5">
        {#each enterpriseHighlights as highlight (highlight.label)}
          {@const HighlightIcon = highlight.icon}
          <li class="flex items-start gap-2.5 text-sm text-[var(--ellmgate-text)]">
            <div class="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[color-mix(in_srgb,var(--ellmgate-accent)_10%,transparent)]">
              <HighlightIcon class="h-3.5 w-3.5 text-[var(--ellmgate-accent)]" />
            </div>
            <span class="pt-1">{highlight.label}</span>
          </li>
        {/each}
      </ul>

      <div class="mt-auto space-y-4 border-t border-slate-200 pt-5 dark:border-slate-700">
        {#if form?.success && form?.enterpriseRequest}
          <div class="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-700/50 dark:bg-green-900/20 dark:text-green-200">
            Interest registered. Your request was sent encrypted, and you will be contacted when Enterprise is available.
            {#if form.requestId}
              <span class="mt-1 block font-mono text-xs opacity-80">Request ID: {form.requestId}</span>
            {/if}
          </div>
        {/if}

        {#if form?.success && form?.tier === "enterprise" && !form?.community && !form?.enterpriseRequest && !form?.deactivated}
          <div class="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-700/50 dark:bg-green-900/20 dark:text-green-200">
            Enterprise license activated successfully.
          </div>
        {/if}

        {#if canActivateEnterprise}
          <button
            type="button"
            class="flex w-full items-center justify-center gap-1.5 text-sm font-medium text-[var(--ellmgate-text-secondary)] transition-colors hover:text-[var(--ellmgate-text)]"
            onclick={() => {
              showEnterpriseKeyForm = !showEnterpriseKeyForm
            }}
          >
            {#if showEnterpriseKeyForm}
              <ChevronUp class="h-4 w-4" />
              Hide license key activation
            {:else}
              <ChevronDown class="h-4 w-4" />
              Already have a license key?
            {/if}
          </button>

          {#if showEnterpriseKeyForm}
            <form
              method="POST"
              action="?/activate"
              use:enhance={() => {
                activatingEnterprise = true
                return async ({ update, result }) => {
                  activatingEnterprise = false
                  await afterLicenseFormUpdate(update, result.type === "success")
                }
              }}
              class="space-y-4"
            >
              <div>
                <span class="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-[var(--ellmgate-text)]">
                  <Server class="h-3.5 w-3.5" />
                  Activation server
                </span>
                {#if activationServerConfigured}
                  <p class="break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
                    {activationServerUrl}
                  </p>
                {:else}
                  <p class="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-600/40 dark:bg-amber-900/20 dark:text-amber-100">
                    No activation server in this test build.
                  </p>
                {/if}
              </div>
              <div>
                <label for="licenseKey" class="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-[var(--ellmgate-text)]">
                  <KeyRound class="h-3.5 w-3.5" />
                  Enterprise license key
                </label>
                <input
                  id="licenseKey"
                  name="licenseKey"
                  type="text"
                  bind:value={licenseKey}
                  placeholder="ELLM-ENTERPRISE-..."
                  required
                  class="input-field w-full font-mono"
                />
              </div>
              <ActivationPrivacyNotice kind="activate" />
              <div class="flex justify-center">
                <button
                  type="submit"
                  disabled={activatingEnterprise || !licenseKey || !activationServerConfigured || !canManageLicence}
                  class="{enterpriseKeyReady ? 'btn-primary' : 'btn-secondary'} inline-flex items-center gap-2"
                >
                  <KeyRound class="h-4 w-4" />
                  {activatingEnterprise ? "Activating…" : "Activate Enterprise license"}
                </button>
              </div>
            </form>
          {/if}

          <form
            method="POST"
            action="?/requestEnterprise"
            use:enhance={() => {
              requestingEnterprise = true
              return async ({ update, result }) => {
                requestingEnterprise = false
                await update()
              }
            }}
            class="space-y-4"
          >
            <div>
              <label for="enterpriseRequestNotes" class="mb-1.5 block text-sm font-medium text-[var(--ellmgate-text)]">
                Additional details (optional)
              </label>
              <textarea
                id="enterpriseRequestNotes"
                name="notes"
                bind:value={enterpriseRequestNotes}
                rows="3"
                maxlength="2000"
                placeholder="Team size, deployment timeline, or other context for your license request."
                class="input-field w-full resize-y"
              ></textarea>
            </div>
            <ActivationPrivacyNotice kind="request" />
            <div class="flex justify-center">
              <button
                type="submit"
                disabled={requestingEnterprise || !activationServerConfigured || enterpriseKeyReady || !canManageLicence}
                class="{enterpriseKeyReady ? 'btn-secondary' : 'btn-primary'} inline-flex items-center gap-2"
              >
                <Building2 class="h-4 w-4" />
                {requestingEnterprise ? "Registering interest…" : "Register interest"}
              </button>
            </div>
          </form>
        {:else}
          <div class="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
            All Enterprise features in the feature matrix are included in your current edition.
          </div>
        {/if}
      </div>
    </div>
  </div>

  <ConfirmDialog
    bind:open={showDeactivateConfirm}
    title="Deactivate license"
    message="Are you sure you want to deactivate your license? Your tenant will return to the unactivated state and entitled features will be disabled."
    confirmLabel="Deactivate license"
    variant="danger"
    onconfirm={() => {
      deactivateForm?.requestSubmit()
    }}
  />

  {#if isUnactivated}
    <div class="card p-6 text-center">
      <h3 class="text-lg font-medium text-[var(--ellmgate-text)]">Upgrade to unlock features</h3>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Community unlocks the console assistant. Enterprise unlocks all features including SSO, security policies, and audit export.
      </p>
      <a href="/pricing" class="btn-primary mt-4 inline-flex">
        Compare editions
      </a>
    </div>
  {/if}

  <div class="card p-6 space-y-4">
    <div class="flex items-center gap-2">
      <KeyRound class="h-5 w-5 text-[var(--ellmgate-text-secondary)]" />
      <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Feature matrix</h2>
    </div>
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">
      Enterprise capabilities stay visible across the console and unlock when you activate the matching edition.
    </p>
    <div class="overflow-hidden rounded-lg border border-[var(--ellmgate-border)]">
      <table class="data-table">
        <thead>
          <tr>
            <th>Feature</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {#each featureMatrix as entry (entry.key)}
            <tr>
              <td>
                <div class="font-medium text-[var(--ellmgate-text)]">{entry.label}</div>
                <div class="text-xs text-[var(--ellmgate-text-secondary)]">{entry.description}</div>
              </td>
              <td>
                <Badge variant={featureStatusVariant(entry.access)}>{featureStatusLabel(entry.access)}</Badge>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>

  {#if !isUnactivated && license.status === "active"}
    <div class="card p-6">
      <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Deactivate license</h2>
      <div class="mt-1 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          Voluntarily deactivate your license. Your tenant returns to the unactivated state.
        </p>
        <form
          bind:this={deactivateForm}
          method="POST"
          action="?/deactivate"
          class="shrink-0"
          use:enhance={() => {
            deactivating = true
            return async ({ update, result }) => {
              deactivating = false
              await afterLicenseFormUpdate(update, result.type === "success")
            }
          }}
        >
          <button
            type="button"
            disabled={deactivating || !canManageLicence}
            class="btn-destructive w-full sm:w-auto"
            onclick={() => {
              showDeactivateConfirm = true
            }}
          >
            {deactivating ? "Deactivating…" : "Deactivate license"}
          </button>
        </form>
      </div>
    </div>
  {/if}
</div>

<Sheet bind:open={showHelp} title="License" width="2xl">
  {#snippet content()}
    <div class="space-y-6 px-6 py-5 text-sm text-[var(--ellmgate-text-secondary)]">
      <p>Manage your Ellmgate license edition, activation status, and feature entitlements. Licensing is feature-based &mdash; agent fleet size is not gated. Tier and status badges appear in the page header.</p>

      <div>
        <h3 class="mb-3 font-semibold text-[var(--ellmgate-text)]">Page Layout</h3>
        <ul class="list-inside list-disc space-y-1.5 text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text)]">Software licence</strong> &mdash; opens the legal panel (Ellmgate software licence documents).</li>
          <li><strong class="text-[var(--ellmgate-text)]">Details card</strong> &mdash; edition, status, expiry, and last activation-server check.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Community license</strong> &mdash; free self-activation with activation server URL; the license is issued and stored automatically.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Enterprise license</strong> &mdash; Enterprise is launching soon: a form to register interest, plus a collapsible &ldquo;Already have a license key?&rdquo; section for direct activation.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Deactivate license</strong> &mdash; shown when activated and status is active; returns the tenant to the unactivated state.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Compare editions</strong> &mdash; unactivated-state card linking to the editions page.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Feature matrix</strong> &mdash; bottom table listing every capability and whether it is included, needs Community, or needs Enterprise.</li>
        </ul>
      </div>

      <div>
        <h3 class="mb-3 font-semibold text-[var(--ellmgate-text)]">Editions</h3>
        <ul class="list-inside list-disc space-y-1.5 text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text)]">Free</strong> &mdash; core admin console and agents; no console assistant.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Community</strong> &mdash; unlocks the console assistant and core Community administration.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Enterprise</strong> &mdash; SSO, security policies, advanced data protection, shadow AI, SIEM export, and all Community features.</li>
        </ul>
      </div>

      <div>
        <h3 class="mb-3 font-semibold text-[var(--ellmgate-text)]">Activation</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-2">
          The console activates against the VINDCOM activation service at <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">https://activation.ellmgate.ai</code>. The address is built in and cannot be changed from the console. Community self-activation registers your tenant and stores the license automatically.
        </p>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Enterprise can be requested via the form (operator contacts you with a key) or activated immediately if you already have a key. Deactivation returns the tenant to the unactivated state.
        </p>
      </div>

      <div>
        <h3 class="mb-3 font-semibold text-[var(--ellmgate-text)]">Status &amp; enforcement</h3>
        <ul class="list-inside list-disc space-y-1.5 text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text)]">Active</strong> &mdash; license is valid and entitled features are available.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Grace period</strong> &mdash; license expired but still within the grace window; renew before it ends.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Expired</strong> &mdash; agent sessions may be blocked until a valid license is activated.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Suspended</strong> &mdash; license revoked or suspended by the operator; re-activation required.</li>
        </ul>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end">
      <button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button>
    </div>
  {/snippet}
</Sheet>
