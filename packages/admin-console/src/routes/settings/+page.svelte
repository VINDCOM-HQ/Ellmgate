<script lang="ts">
  import SettingsNotice from "#lib/components/settings/SettingsNotice.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { beforeNavigate, goto } from "$app/navigation"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import { isFeatureLicensed } from "#lib/license-feature-ui.ts"
  import { CircleHelp } from "@lucide/svelte"
  import SessionExportPolicyPanel from "#lib/components/session-export/SessionExportPolicyPanel.svelte"
  import ConfigSigningCard from "#lib/components/settings/config-signing-card.svelte"
  import GatewayReachabilityNotice from "#lib/components/GatewayReachabilityNotice.svelte"
  import EnrolledDeviceCard from "#lib/components/settings/EnrolledDeviceCard.svelte"
  import EnterpriseViewHost from "#lib/components/EnterpriseViewHost.svelte"
  import { loadObservabilityView } from "#lib/enterprise-ui/loaders/observability.ts"
  import { ENTERPRISE_VIEW_LOAD_FAILED_MESSAGE } from "#lib/enterprise-ui/view-loader.ts"
  import NetworkProxyPanel from "#lib/components/settings/NetworkProxyPanel.svelte"
  import LoggingPanel from "#lib/components/settings/LoggingPanel.svelte"
  import EmailSettingsPanel from "#lib/components/settings/EmailSettingsPanel.svelte"
  import TrustedCertificatesPanel from "#lib/components/settings/TrustedCertificatesPanel.svelte"
  import EncryptionKeysPanel from "#lib/components/settings/EncryptionKeysPanel.svelte"
  import SettingRow from "#lib/components/settings/SettingRow.svelte"
  import SettingsSaveBar from "#lib/components/settings/SettingsSaveBar.svelte"
  import SettingsHelpSheet from "#lib/components/settings/SettingsHelpSheet.svelte"
  import {
    READ_ONLY_NOTE,
    SETTINGS_SECTIONS,
    TENANT_SAVE_NOTE,
    TENANT_SETTING_COPY as COPY,
    settingsSectionById,
    settingsSectionForHash,
    settingsSectionGroups,
    unsavedTenantSections,
    visibleSettingsSections,
    type SettingsSectionId,
  } from "#lib/components/settings/settings-sections.ts"
  import { SystemDiagnosticsView } from "#lib/system-diagnostics-view.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { confirmDialog } from "#lib/dialogs.svelte.ts"
  import { TenantSettings } from "#lib/tenant-settings.ts"
  import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"

  const INITIAL_SETTINGS: TenantSettings.Values = {
    name: "",
    slug: "",
    enabled: true,
    consoleIdleTimeoutMinutes: 30,
    consoleAbsoluteTimeoutHours: 8,
    agentIdleTimeoutMinutes: 60,
    agentAbsoluteTimeoutHours: 24,
    pciMode: false,
  }

  const oidcSsoAccess = $derived((page.data.licenseFeatureAccess?.oidcSso ?? "needs_enterprise") as FeatureAccess)
  const retentionAccess = $derived((page.data.licenseFeatureAccess?.siemExport ?? "needs_enterprise") as FeatureAccess)
  const ssoLicensed = $derived(isFeatureLicensed(oidcSsoAccess))
  const retentionLicensed = $derived(isFeatureLicensed(retentionAccess))
  const sections = $derived(visibleSettingsSections({ retentionLicensed }))
  const groups = $derived(settingsSectionGroups(sections))

  const initialHash = typeof window !== "undefined" ? window.location.hash : ""
  let chosenSection: SettingsSectionId = $state(settingsSectionForHash(initialHash, SETTINGS_SECTIONS) ?? "general")
  const activeSection = $derived(sections.some((section) => section.id === chosenSection) ? chosenSection : "general")
  const active = $derived(settingsSectionById(activeSection))

  $effect(() => {
    const fromHash = settingsSectionForHash(page.url.hash, SETTINGS_SECTIONS)
    if (fromHash) chosenSection = fromHash
  })

  let settings: TenantSettings.Values = $state(INITIAL_SETTINGS)
  let savedSettings: TenantSettings.Values = $state(INITIAL_SETTINGS)
  let ssoConfigured = $state(false)
  let db: SystemDiagnosticsView.ServiceStatus = $state({ connected: false, latencyMs: 0 })
  let redis: SystemDiagnosticsView.ServiceStatus = $state({ connected: false, latencyMs: 0 })
  let loading = $state(true)
  let saving = $state(false)
  let showHelp = $state(false)

  const consoleIdleMax = $derived(TenantSettings.consoleIdleMaxMinutes(settings.pciMode))
  const canSave = $derived(TenantSettings.canSave(page.data.permissionFlags))
  const unsaved = $derived(unsavedTenantSections(savedSettings, settings))
  const tenantDirty = $derived(unsaved.general || unsaved["session-timeouts"])

  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!tenantDirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved tenant and sign-in session settings?")) navigation.cancel()
  })

  onMount(async () => {
    try {
      const [tenantRes, diagnosticsRes] = await Promise.all([
        consoleFetch(TenantSettings.PATH),
        consoleFetch(SystemDiagnosticsView.PATH),
      ])
      if (tenantRes.ok) {
        const data = await tenantRes.json()
        if (data.data) {
          settings = TenantSettings.fromApi(data.data)
          savedSettings = settings
        }
      }
      if (diagnosticsRes.ok) {
        const diagnostics = SystemDiagnosticsView.fromResponse(await diagnosticsRes.json())
        if (diagnostics) {
          ssoConfigured = diagnostics.ssoConfigured
          db = diagnostics.db
          redis = diagnostics.redis
        }
      }
    } catch {
    } finally {
      loading = false
    }
  })

  function showSection(id: SettingsSectionId) {
    chosenSection = id
    void goto(`#${id}`, { replace: true, shallow: true, state: page.state })
  }

  function update(patch: Partial<TenantSettings.Values>) {
    settings = { ...settings, ...patch }
  }

  function formatIdleTimeout(minutes: number): string {
    if (minutes < 60) return `${minutes} min`
    const hrs = Math.floor(minutes / 60)
    const rem = minutes % 60
    return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`
  }

  async function confirmedSave(): Promise<boolean> {
    if (!TenantSettings.needsDisableConfirmation(savedSettings.enabled, settings.enabled)) return true
    return confirmDialog(TenantSettings.DISABLE_CONFIRMATION)
  }

  async function handleSave() {
    if (!canSave) return
    if (!(await confirmedSave())) return
    saving = true
    try {
      const response = await consoleFetch(TenantSettings.PATH, TenantSettings.saveRequest(settings))
      if (response.ok) {
        savedSettings = settings
        addToast(settings.enabled ? "Settings saved." : "Settings saved. The tenant is disabled and AI traffic is stopped.")
      } else {
        const body = await response.json().catch(() => null)
        addToast(errorMessageOf(body, "Failed to save settings."), "error")
      }
    } catch {
      addToast("Network error.", "error")
    } finally {
      saving = false
    }
  }
</script>

{#snippet tenantSaveBar()}
  {#if canSave}
    <SettingsSaveBar
      note={TENANT_SAVE_NOTE}
      label="Save settings"
      dirty={tenantDirty}
      {saving}
      testId="tenant-settings-save"
      onsave={handleSave}
    />
  {:else}
    <p class="read-only-bar">{READ_ONLY_NOTE}</p>
  {/if}
{/snippet}

{#snippet slider(
  id: string,
  describedBy: string,
  value: number,
  bounds: { min: number; max: number; minLabel: string; maxLabel: string },
  display: string,
  oninput: (value: number) => void,
)}
  <div class="max-w-xl">
    <div class="mb-1.5 flex justify-end">
      <output for={id} class="font-mono text-sm tabular-nums text-[var(--ellmgate-text)]">{display}</output>
    </div>
    <input
      {id}
      type="range"
      min={bounds.min}
      max={bounds.max}
      step="1"
      {value}
      aria-describedby={describedBy}
      aria-valuetext={display}
      class="slider w-full"
      oninput={(event) => oninput(parseInt(event.currentTarget.value))}
    />
    <div class="mt-0.5 flex justify-between text-[11px] text-[var(--ellmgate-text-secondary)]">
      <span>{bounds.minLabel}</span>
      <span>{bounds.maxLabel}</span>
    </div>
  </div>
{/snippet}

{#snippet statusCard(title: string, connected: boolean, okLabel: string, badLabel: string, detail: string)}
  <div class="status-card">
    <div class="mb-2 flex items-center justify-between gap-2">
      <span class="text-sm font-medium text-[var(--ellmgate-text)]">{title}</span>
      <span class="badge {connected ? 'badge-green' : 'badge-red'}">{connected ? okLabel : badLabel}</span>
    </div>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{detail}</p>
  </div>
{/snippet}

<svelte:head>
  <title>Settings - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="w-full space-y-6 pb-6">
  <PageHeader title="Settings" description="Deployment-wide settings for the tenant, its keys, devices, network and logs.">
    {#snippet actions()}
      <button class="icon-btn" onclick={() => { showHelp = true }} aria-label="Help" title="How settings work">
        <CircleHelp class="h-4 w-4" />
      </button>
    {/snippet}
  </PageHeader>

  {#if !loading && !savedSettings.enabled}
    <SettingsNotice tone="error" role="status">The tenant is disabled. AI traffic is stopped until you enable it under Tenant.</SettingsNotice>
  {/if}

  <div class="grid items-start gap-8 lg:grid-cols-[13rem_minmax(0,1fr)] animate-fade-in">
    <nav aria-label="Settings sections" class="section-nav">
      {#each groups as group (group.key)}
        <div class="settings-nav-group" role="group" aria-labelledby="settings-nav-{group.key}">
          <p id="settings-nav-{group.key}" class="settings-nav-label">{group.label}</p>
          {#each group.sections as item (item.id)}
            <button
              type="button"
              class="section-nav-item flex items-center justify-between gap-3"
              aria-current={activeSection === item.id ? "page" : undefined}
              onclick={() => showSection(item.id)}
            >
              {item.label}
              {#if (item.id === "general" || item.id === "session-timeouts") && unsaved[item.id]}
                <span class="status-dot" data-tone="amber" aria-hidden="true"></span>
                <span class="sr-only">(unsaved changes)</span>
              {/if}
            </button>
          {/each}
        </div>
      {/each}
    </nav>

    <div class="min-w-0 space-y-4">
      <div>
        <h2 class="text-lg font-semibold text-[var(--ellmgate-text)]">{active.label}</h2>
        {#if active.description}
          <p class="mt-1 max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">{active.description}</p>
        {/if}
      </div>

      {#if activeSection === "general" || activeSection === "session-timeouts" || activeSection === "infrastructure-status"}
        {#if loading}
          <PanelSkeleton />
        {:else if activeSection === "general"}
          <fieldset class="card min-w-0" disabled={!canSave} aria-label="Tenant">
            <SettingRow id="tenant-name" copy={COPY.name}>
              {#snippet control(describedBy)}
                <input
                  id="tenant-name"
                  type="text"
                  value={settings.name}
                  class="input-field max-w-md"
                  aria-describedby={describedBy}
                  oninput={(event) => update({ name: event.currentTarget.value })}
                />
              {/snippet}
            </SettingRow>
            <SettingRow id="tenant-slug" copy={COPY.slug}>
              {#snippet control(describedBy)}
                <input id="tenant-slug" type="text" value={settings.slug} class="input-field max-w-md font-mono" aria-describedby={describedBy} disabled />
              {/snippet}
            </SettingRow>
            <SettingRow id="tenant-enabled" layout="inline" copy={COPY.enabled}>
              {#snippet control(describedBy)}
                <Toggle
                  id="tenant-enabled"
                  describedby={describedBy}
                  checked={settings.enabled}
                  label={COPY.enabled.label}
                  disabled={!canSave}
                  onchange={(checked) => update({ enabled: checked })}
                />
              {/snippet}
            </SettingRow>
            {@render tenantSaveBar()}
          </fieldset>
        {:else if activeSection === "session-timeouts"}
          <fieldset class="card min-w-0" disabled={!canSave} aria-label="Sign-in sessions">
            <SettingRow id="pci-mode" layout="inline" copy={COPY.pciMode}>
              {#snippet control(describedBy)}
                <Toggle
                  id="pci-mode"
                  describedby={describedBy}
                  checked={settings.pciMode}
                  label={COPY.pciMode.label}
                  disabled={!canSave}
                  onchange={(checked) => { settings = TenantSettings.withPciMode(settings, checked) }}
                />
              {/snippet}
            </SettingRow>
            <SettingRow id="console-idle" copy={COPY.consoleIdle}>
              {#snippet control(describedBy)}
                {@render slider(
                  "console-idle",
                  describedBy,
                  settings.consoleIdleTimeoutMinutes,
                  { min: TenantSettings.CONSOLE_IDLE_MIN_MINUTES, max: consoleIdleMax, minLabel: `${TenantSettings.CONSOLE_IDLE_MIN_MINUTES} min`, maxLabel: `${consoleIdleMax} min` },
                  formatIdleTimeout(settings.consoleIdleTimeoutMinutes),
                  (value) => update({ consoleIdleTimeoutMinutes: value }),
                )}
              {/snippet}
            </SettingRow>
            <SettingRow id="console-absolute" copy={COPY.consoleDuration}>
              {#snippet control(describedBy)}
                {@render slider(
                  "console-absolute",
                  describedBy,
                  settings.consoleAbsoluteTimeoutHours,
                  { min: SessionTimeoutPolicy.MIN_ABSOLUTE_HOURS, max: SessionTimeoutPolicy.CONSOLE_SLIDER_MAX_ABSOLUTE_HOURS, minLabel: "1 hr", maxLabel: "24 hrs" },
                  SessionTimeoutPolicy.formatAbsoluteHours(settings.consoleAbsoluteTimeoutHours),
                  (value) => update({ consoleAbsoluteTimeoutHours: value }),
                )}
              {/snippet}
            </SettingRow>
            <SettingRow id="agent-idle" copy={COPY.agentIdle}>
              {#snippet control(describedBy)}
                {@render slider(
                  "agent-idle",
                  describedBy,
                  settings.agentIdleTimeoutMinutes,
                  { min: 1, max: 480, minLabel: "1 min", maxLabel: "480 min" },
                  formatIdleTimeout(settings.agentIdleTimeoutMinutes),
                  (value) => update({ agentIdleTimeoutMinutes: value }),
                )}
              {/snippet}
            </SettingRow>
            <SettingRow id="agent-absolute" copy={COPY.agentDuration}>
              {#snippet control(describedBy)}
                {@render slider(
                  "agent-absolute",
                  describedBy,
                  settings.agentAbsoluteTimeoutHours,
                  { min: SessionTimeoutPolicy.MIN_ABSOLUTE_HOURS, max: SessionTimeoutPolicy.AGENT_SLIDER_MAX_ABSOLUTE_HOURS, minLabel: "1 hr", maxLabel: "168 hrs (7d)" },
                  SessionTimeoutPolicy.formatAbsoluteHours(settings.agentAbsoluteTimeoutHours),
                  (value) => update({ agentAbsoluteTimeoutHours: value }),
                )}
              {/snippet}
            </SettingRow>
            {@render tenantSaveBar()}
          </fieldset>
        {:else}
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {@render statusCard("Database", db.connected, "Connected", "Disconnected", db.connected ? `PostgreSQL, ${db.latencyMs} ms latency.` : "Check the DATABASE_URL environment variable.")}
            {@render statusCard("Redis", redis.connected, "Connected", "Disconnected", redis.connected ? `Redis, ${redis.latencyMs} ms latency.` : "Check the REDIS_URL environment variable.")}
            {#if ssoLicensed}
              <div class="status-card">
                <div class="mb-2 flex items-center justify-between gap-2">
                  <span class="text-sm font-medium text-[var(--ellmgate-text)]">Single sign-on</span>
                  <span class="badge {ssoConfigured ? 'badge-green' : 'badge-red'}">{ssoConfigured ? "Configured" : "Not configured"}</span>
                </div>
                <p class="text-xs text-[var(--ellmgate-text-secondary)]">
                  Managed on the <a href="/identity-provider" class="underline underline-offset-2">Identity Provider</a> page.
                </p>
              </div>
            {/if}
          </div>
        {/if}
      {:else if activeSection === "encryption"}
        <EncryptionKeysPanel />
      {:else if activeSection === "config-signing"}
        <GatewayReachabilityNotice />
        <ConfigSigningCard />
      {:else if activeSection === "enrolled-devices"}
        <EnrolledDeviceCard />
      {:else if activeSection === "session-exports"}
        <SessionExportPolicyPanel />
      {:else if activeSection === "network-proxy"}
        <NetworkProxyPanel />
        <TrustedCertificatesPanel />
      {:else if activeSection === "email"}
        <EmailSettingsPanel />
      {:else if activeSection === "logging"}
        <LoggingPanel />
      {:else if activeSection === "data-retention"}
        {#await loadObservabilityView("retention")}
          <PanelSkeleton />
        {:then retentionView}
          <EnterpriseViewHost view={retentionView} featureLabel="Data retention" access={retentionAccess} props={{}} />
        {:catch}
          <SettingsNotice tone="error" role="alert">{ENTERPRISE_VIEW_LOAD_FAILED_MESSAGE}</SettingsNotice>
        {/await}
      {/if}
    </div>
  </div>
</div>

<SettingsHelpSheet bind:open={showHelp} {ssoLicensed} {retentionLicensed} />

<style>
  .settings-nav-group {
    display: contents;
  }

  .settings-nav-label {
    display: none;
  }

  @media (min-width: 1024px) {
    .settings-nav-group {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }

    .settings-nav-group + .settings-nav-group {
      margin-top: 0.875rem;
    }

    .settings-nav-label {
      display: block;
      padding: 0 0.75rem 0.25rem;
      font-size: 0.6875rem;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--ellmgate-text-secondary);
    }
  }

  fieldset.card {
    margin: 0;
    padding: 0;
  }

  .slider {
    accent-color: var(--ellmgate-primary);
  }

  .slider:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }

  .read-only-bar {
    padding: 0.875rem 1.25rem;
    border-top: 1px solid var(--border);
    font-size: 0.75rem;
    color: var(--ellmgate-text-secondary);
    background: color-mix(in srgb, var(--ellmgate-text) 2.5%, var(--card));
    border-bottom-left-radius: inherit;
    border-bottom-right-radius: inherit;
  }

  .status-card {
    border-radius: 0.5rem;
    border: 1px solid var(--border);
    background: var(--card);
    padding: 1rem;
  }
</style>
