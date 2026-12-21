<script lang="ts">
  import { refreshAll } from "$app/navigation"
  import { page } from "$app/state"
  import { onMount } from "svelte"
  import { CircleHelp, Scale } from "@lucide/svelte"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import LicenseLegalPanel from "#lib/components/LicenseLegalPanel.svelte"
  import LicenseSummaryCard from "#lib/components/license/LicenseSummaryCard.svelte"
  import CommunityActivationCard from "#lib/components/license/CommunityActivationCard.svelte"
  import EnterpriseActivationCard from "#lib/components/license/EnterpriseActivationCard.svelte"
  import LicenseDeactivateRow from "#lib/components/license/LicenseDeactivateRow.svelte"
  import LicenseHelpSheet from "#lib/components/license/LicenseHelpSheet.svelte"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import { LICENSE_ACTIVATION_SECTION_ID, scrollToLicenseActivationSection } from "#lib/license-page.ts"
  import { enterpriseAdditions } from "#lib/license-summary.ts"

  let { data, form } = $props()

  const license = $derived(data.license)
  const activationServerUrl = $derived(license.activationServerUrl)
  const activationServerConfigured = $derived(license.activationServerConfigured)
  const canManageLicence = $derived(page.data.permissionFlags?.manage_platform === true)

  let showHelp = $state(false)
  let showSoftwareLicence = $state(false)
  let showEnterpriseKeyForm = $state(false)

  $effect(() => {
    if (form?.error && !form?.community) {
      showEnterpriseKeyForm = true
    }
  })

  const isUnactivated = $derived(!license.licensed)
  const hasEnterpriseEdition = $derived(license.licensed && license.tier === "enterprise")
  const canActivateCommunity = $derived(
    isUnactivated || license.status === "expired" || license.status === "suspended",
  )
  const canActivateEnterprise = $derived(!hasEnterpriseEdition)
  const canDeactivate = $derived(!isUnactivated && license.status === "active")
  const additions = $derived(enterpriseAdditions(license.featureCatalog ?? []))
  const enterpriseActivated = $derived(
    form?.success && form?.tier === "enterprise" && !form?.community && !form?.enterpriseRequest && !form?.deactivated,
  )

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
  <PageHeader title="License" description="Which edition this deployment runs, and how to change it.">
    {#snippet actions()}
      <button class="icon-btn" onclick={() => { showSoftwareLicence = true }} aria-label="Software licence" title="Ellmgate software licence">
        <Scale class="h-4 w-4" />
      </button>
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="About licensing">
        <CircleHelp class="h-4 w-4" />
      </button>
    {/snippet}
  </PageHeader>

  {#if !canManageLicence}
    <p role="note" class="text-xs text-[var(--ellmgate-text-secondary)]">
      Read only. Changing the licence needs the Manage the platform permission.
    </p>
  {/if}

  <LicenseSummaryCard {license} />

  <section
    id={LICENSE_ACTIVATION_SECTION_ID}
    class="scroll-mt-24 space-y-4"
    aria-labelledby="license-activation-title"
  >
    <div>
      <h2 id="license-activation-title" class="text-lg font-semibold text-[var(--ellmgate-text)]">
        {hasEnterpriseEdition ? "Replace or deactivate" : "Activate"}
      </h2>
      {#if activationServerConfigured}
        <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
          Through the VINDCOM activation service at
          <code class="break-all font-mono text-xs text-[var(--ellmgate-text)]">{activationServerUrl}</code>.
          The console needs outbound HTTPS to it.
        </p>
      {:else}
        <p class="alert alert-warning mt-2">
          No activation server in this test build. Set ACTIVATION_SERVER_URL and restart to enable activation.
        </p>
      {/if}
    </div>

    {#if form?.success && form?.community}
      <p class="alert alert-success" role="status">Community licence activated.</p>
    {/if}
    {#if enterpriseActivated}
      <p class="alert alert-success" role="status">Enterprise license activated successfully.</p>
    {/if}
    {#if form?.success && form?.enterpriseRequest}
      <div class="alert alert-success" role="status">
        <div>
          Interest registered. You will be contacted when Enterprise is available.
          {#if form.requestId}
            <span class="mt-1 block font-mono text-xs opacity-80">Request ID: {form.requestId}</span>
          {/if}
        </div>
      </div>
    {/if}
    {#if form?.error}
      <p class="alert alert-error" role="alert">{form.error}</p>
    {/if}

    {#if canActivateCommunity || canActivateEnterprise}
      <div
        class="grid grid-cols-1 gap-4 lg:items-start {canActivateCommunity && canActivateEnterprise
          ? 'lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]'
          : ''}"
      >
        {#if canActivateCommunity}
          <CommunityActivationCard
            canManage={canManageLicence}
            serverConfigured={activationServerConfigured}
            onSettled={afterLicenseFormUpdate}
          />
        {/if}
        {#if canActivateEnterprise}
          <EnterpriseActivationCard
            canManage={canManageLicence}
            serverConfigured={activationServerConfigured}
            {additions}
            interestIsPrimary={!canActivateCommunity}
            wide={!canActivateCommunity}
            bind:showKeyForm={showEnterpriseKeyForm}
            onSettled={afterLicenseFormUpdate}
          />
        {/if}
      </div>
    {/if}

    {#if canDeactivate}
      <LicenseDeactivateRow
        canManage={canManageLicence}
        replaceHint={hasEnterpriseEdition}
        onSettled={afterLicenseFormUpdate}
      />
    {:else if !canActivateCommunity && !canActivateEnterprise}
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">
        A renewal made at the activation service is picked up at the next licence check.
      </p>
    {/if}
  </section>
</div>

<LicenseLegalPanel
  bind:open={showSoftwareLicence}
  model={data.softwareLicence.model}
  documents={data.softwareLicence.documents}
/>

<LicenseHelpSheet bind:open={showHelp} />
