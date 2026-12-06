<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import LicenseFeatureGate from "#lib/components/LicenseFeatureGate.svelte"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import { isFeatureLicensed } from "#lib/license-feature-ui.ts"
  import { CircleHelp, X } from "@lucide/svelte"
  import Tabs from "#lib/components/Tabs.svelte"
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
  import { SystemDiagnosticsView } from "#lib/system-diagnostics-view.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { confirmDialog } from "#lib/dialogs.svelte.ts"
  import { TenantSettings } from "#lib/tenant-settings.ts"
  import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"

  const settingsTabs = [
    { id: "general", label: "General" },
    { id: "session-exports", label: "Session Exports" },
    { id: "config-signing", label: "Config Signing" },
    { id: "enrolled-devices", label: "Enrolled Devices" },
    { id: "network-proxy", label: "Network Proxy" },
    { id: "logging", label: "Logging" },
    { id: "email", label: "Email" },
    { id: "data-retention", label: "Data Retention" },
  ]
  const initialTab = typeof window !== "undefined" ? window.location.hash.slice(1) : ""
  let activeTab = $state(settingsTabs.some((tab) => tab.id === initialTab) ? initialTab : "general")

  $effect(() => {
    const hash = page.url.hash.slice(1)
    if (settingsTabs.some((tab) => tab.id === hash)) activeTab = hash
  })

  const PCI_MAX_CONSOLE_IDLE_MINUTES = TenantSettings.PCI_MAX_CONSOLE_IDLE_MINUTES

  let settings: TenantSettings.Values = $state({
    name: "",
    slug: "",
    enabled: true,
    consoleIdleTimeoutMinutes: 30,
    consoleAbsoluteTimeoutHours: 8,
    agentIdleTimeoutMinutes: 60,
    agentAbsoluteTimeoutHours: 24,
    pciMode: false,
  })
  let savedEnabled = $state(true)
  let ssoConfigured = $state(false)
  let db: SystemDiagnosticsView.ServiceStatus = $state({ connected: false, latencyMs: 0 })
  let redis: SystemDiagnosticsView.ServiceStatus = $state({ connected: false, latencyMs: 0 })
  let loading = $state(true)
  let saving = $state(false)
  let showHelp = $state(false)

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
          savedEnabled = settings.enabled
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

  const consoleIdleMax = $derived(TenantSettings.consoleIdleMaxMinutes(settings.pciMode))
  const canSave = $derived(TenantSettings.canSave(page.data.permissionFlags))

  function setPciMode(enabled: boolean) {
    settings = TenantSettings.withPciMode(settings, enabled)
  }

  function formatIdleTimeout(minutes: number): string {
    if (minutes < 60) return `${minutes} min`
    const hrs = Math.floor(minutes / 60)
    const rem = minutes % 60
    return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`
  }

  async function confirmedSave(): Promise<boolean> {
    if (!TenantSettings.needsDisableConfirmation(savedEnabled, settings.enabled)) return true
    return confirmDialog(TenantSettings.DISABLE_CONFIRMATION)
  }

  async function handleSave() {
    if (!canSave) return
    if (!(await confirmedSave())) return
    saving = true
    try {
      const response = await consoleFetch(TenantSettings.PATH, TenantSettings.saveRequest(settings))
      if (response.ok) {
        savedEnabled = settings.enabled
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

  const oidcSsoAccess = $derived((page.data.licenseFeatureAccess?.oidcSso ?? "needs_enterprise") as FeatureAccess)
  const retentionAccess = $derived((page.data.licenseFeatureAccess?.siemExport ?? "needs_enterprise") as FeatureAccess)
</script>

<svelte:head>
  <title>Settings - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Tenant Settings</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Manage your organisation's tenant configuration.</p>
    </div>
    <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure tenant settings">
      <CircleHelp class="h-4 w-4" />
    </button>
  </div>
  <Tabs bind:value={activeTab} tabs={settingsTabs}>
  {#snippet children(tab)}
  {#if tab === "session-exports"}
    <SessionExportPolicyPanel />
  {:else if tab === "config-signing"}
    <div class="space-y-4">
      <GatewayReachabilityNotice />
      <ConfigSigningCard />
    </div>
  {:else if tab === "enrolled-devices"}
    <EnrolledDeviceCard />
  {:else if tab === "data-retention"}
    {#await loadObservabilityView("retention")}
      <PanelSkeleton />
    {:then retentionView}
      <EnterpriseViewHost view={retentionView} featureLabel="Data retention" access={retentionAccess} props={{}} />
    {:catch}
      <div class="alert-error text-sm" role="alert">{ENTERPRISE_VIEW_LOAD_FAILED_MESSAGE}</div>
    {/await}
  {:else if tab === "network-proxy"}
    <NetworkProxyPanel />
  {:else if tab === "logging"}
    <LoggingPanel />
  {:else if tab === "email"}
    <EmailSettingsPanel />
    <TrustedCertificatesPanel />
  {:else if loading}
    <PanelSkeleton />
  {:else}
    <div class="card p-6 space-y-6">
      <div class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Tenant</div>
      <div>
        <label for="tenant-name" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Tenant Name</label>
        <input
          id="tenant-name"
          type="text"
          value={settings.name}
          class="input-field"
          oninput={(e) => { settings = { ...settings, name: e.currentTarget.value } }}
        />
      </div>
      <div>
        <label for="tenant-slug" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Slug</label>
        <input
          id="tenant-slug"
          type="text"
          value={settings.slug}
          class="input-field input-disabled"
          disabled
        />
        <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1.5">The slug cannot be changed after creation.</p>
      </div>
      <div class="flex items-center justify-between py-1">
        <div>
          <span id="tenant-enabled-label" class="text-sm font-medium text-[var(--ellmgate-text)]">Tenant Enabled</span>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">Disabling stops all AI traffic. The gateway refuses every AI request until the tenant is enabled again. You are asked to confirm before it is saved.</p>
          {#if !savedEnabled}
            <p class="text-xs font-medium text-[var(--ellmgate-error)] mt-1" role="status">The tenant is disabled. AI traffic is stopped.</p>
          {/if}
        </div>
        <button
          role="switch"
          aria-checked={settings.enabled}
          aria-labelledby="tenant-enabled-label"
          class="toggle {settings.enabled ? 'toggle-on' : 'bg-slate-200 dark:bg-slate-700'}"
          onclick={() => { settings = { ...settings, enabled: !settings.enabled } }}
        >
          <span class="toggle-dot {settings.enabled ? 'translate-x-6' : 'translate-x-1'}"></span>
        </button>
      </div>
      <div class="flex justify-end pt-2">
        {#if canSave}
          <button class="btn-primary" onclick={handleSave} disabled={saving}>
            {saving ? "Saving..." : "Save Settings"}
          </button>
        {:else}
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">Read only. Saving needs the Manage the platform permission.</p>
        {/if}
      </div>
    </div>

    <div class="card p-6 space-y-6">
      <div>
        <div class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Session Timeouts</div>
        <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1">
          Configure idle and absolute session timeouts. Idle timeouts are always on, with a minimum of 1 minute. Session durations are always on too, with a minimum of 1 hour: every session ends when its duration runs out, however active it is.
        </p>
      </div>

      <label class="flex items-start gap-3">
        <input
          id="pci-mode"
          type="checkbox"
          class="mt-1 accent-blue-600"
          checked={settings.pciMode}
          onchange={(e) => setPciMode(e.currentTarget.checked)}
        />
        <span>
          <span class="block text-sm font-medium text-[var(--ellmgate-text)]">PCI mode</span>
          <span class="block text-xs text-[var(--ellmgate-text-secondary)]">
            Caps the admin console idle timeout at {PCI_MAX_CONSOLE_IDLE_MINUTES} minutes (PCI DSS 8.2.8) and requires at least one letter and one digit in new local passwords (PCI DSS 8.3.6).
          </span>
        </span>
      </label>

      <div>
        <div class="flex items-center justify-between mb-2">
          <label for="console-idle" class="text-sm font-medium text-[var(--ellmgate-text)]">Admin Console Idle Timeout</label>
          <span class="text-sm font-mono text-[var(--ellmgate-text-secondary)] tabular-nums">{formatIdleTimeout(settings.consoleIdleTimeoutMinutes)}</span>
        </div>
        <input
          id="console-idle"
          type="range"
          min={TenantSettings.CONSOLE_IDLE_MIN_MINUTES}
          max={consoleIdleMax}
          step="1"
          value={settings.consoleIdleTimeoutMinutes}
          class="w-full accent-blue-600"
          oninput={(e) => { settings = { ...settings, consoleIdleTimeoutMinutes: parseInt(e.currentTarget.value) } }}
        />
        <div class="flex justify-between text-[10px] text-slate-400 mt-0.5">
          <span>1 min</span>
          <span>{consoleIdleMax} min</span>
        </div>
      </div>

      <div>
        <div class="flex items-center justify-between mb-2">
          <label for="console-absolute" class="text-sm font-medium text-[var(--ellmgate-text)]">Admin Console Session Duration</label>
          <span class="text-sm font-mono text-[var(--ellmgate-text-secondary)] tabular-nums">{SessionTimeoutPolicy.formatAbsoluteHours(settings.consoleAbsoluteTimeoutHours)}</span>
        </div>
        <input
          id="console-absolute"
          type="range"
          min={SessionTimeoutPolicy.MIN_ABSOLUTE_HOURS}
          max={SessionTimeoutPolicy.CONSOLE_SLIDER_MAX_ABSOLUTE_HOURS}
          step="1"
          value={settings.consoleAbsoluteTimeoutHours}
          class="w-full accent-blue-600"
          oninput={(e) => { settings = { ...settings, consoleAbsoluteTimeoutHours: parseInt(e.currentTarget.value) } }}
        />
        <div class="flex justify-between text-[10px] text-slate-400 mt-0.5">
          <span>1 hr</span>
          <span>24 hrs</span>
        </div>
      </div>

      <div>
        <div class="flex items-center justify-between mb-2">
          <label for="agent-idle" class="text-sm font-medium text-[var(--ellmgate-text)]">Agent Idle Timeout</label>
          <span class="text-sm font-mono text-[var(--ellmgate-text-secondary)] tabular-nums">{formatIdleTimeout(settings.agentIdleTimeoutMinutes)}</span>
        </div>
        <input
          id="agent-idle"
          type="range"
          min="1"
          max="480"
          step="1"
          value={settings.agentIdleTimeoutMinutes}
          class="w-full accent-blue-600"
          oninput={(e) => { settings = { ...settings, agentIdleTimeoutMinutes: parseInt(e.currentTarget.value) } }}
        />
        <div class="flex justify-between text-[10px] text-slate-400 mt-0.5">
          <span>1 min</span>
          <span>480 min</span>
        </div>
      </div>

      <div>
        <div class="flex items-center justify-between mb-2">
          <label for="agent-absolute" class="text-sm font-medium text-[var(--ellmgate-text)]">Agent Session Duration</label>
          <span class="text-sm font-mono text-[var(--ellmgate-text-secondary)] tabular-nums">{SessionTimeoutPolicy.formatAbsoluteHours(settings.agentAbsoluteTimeoutHours)}</span>
        </div>
        <input
          id="agent-absolute"
          type="range"
          min={SessionTimeoutPolicy.MIN_ABSOLUTE_HOURS}
          max={SessionTimeoutPolicy.AGENT_SLIDER_MAX_ABSOLUTE_HOURS}
          step="1"
          value={settings.agentAbsoluteTimeoutHours}
          class="w-full accent-blue-600"
          oninput={(e) => { settings = { ...settings, agentAbsoluteTimeoutHours: parseInt(e.currentTarget.value) } }}
        />
        <div class="flex justify-between text-[10px] text-slate-400 mt-0.5">
          <span>1 hr</span>
          <span>168 hrs (7d)</span>
        </div>
      </div>
    </div>

    <div class="card p-6 space-y-4">
      <div class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Infrastructure</div>
      <p class="text-xs text-[var(--ellmgate-text-secondary)] -mt-2">These are configured via environment variables at deploy time and cannot be changed from the UI.</p>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {#if isFeatureLicensed(oidcSsoAccess)}
        <div class="rounded-lg border border-[var(--ellmgate-border)] bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] p-4">
          <div class="flex items-center justify-between mb-2">
            <span class="text-sm font-medium text-[var(--ellmgate-text)]">Single sign-on</span>
            {#if ssoConfigured}
              <span class="badge badge-green">Configured</span>
            {:else}
              <span class="badge badge-red">Not Configured</span>
            {/if}
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            Managed on the <a href="/identity-provider" class="underline">Identity Provider</a> page. The gateway picks up changes automatically.
          </p>
        </div>
        {:else}
        <LicenseFeatureGate access={oidcSsoAccess} featureLabel="OIDC / SSO" compact />
        {/if}

        <div class="rounded-lg border border-[var(--ellmgate-border)] bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] p-4">
          <div class="flex items-center justify-between mb-2">
            <span class="text-sm font-medium text-[var(--ellmgate-text)]">Database</span>
            {#if db.connected}
              <span class="badge badge-green">Connected</span>
            {:else}
              <span class="badge badge-red">Disconnected</span>
            {/if}
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            {#if db.connected}
              PostgreSQL connected ({db.latencyMs}ms latency).
            {:else}
              Check <code>DATABASE_URL</code> environment variable.
            {/if}
          </p>
        </div>

        <div class="rounded-lg border border-[var(--ellmgate-border)] bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] p-4">
          <div class="flex items-center justify-between mb-2">
            <span class="text-sm font-medium text-[var(--ellmgate-text)]">Redis</span>
            {#if redis.connected}
              <span class="badge badge-green">Connected</span>
            {:else}
              <span class="badge badge-red">Disconnected</span>
            {/if}
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            {#if redis.connected}
              Redis connected ({redis.latencyMs}ms latency).
            {:else}
              Check <code>REDIS_URL</code> environment variable.
            {/if}
          </p>
        </div>
      </div>
    </div>
  {/if}
  {/snippet}
  </Tabs>
</div>

<Sheet bind:open={showHelp} title="Tenant Settings" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>Configure tenant identity, availability, session timeouts, and view infrastructure health. SSO, database, and Redis status are read-only and reflect environment configuration at deploy time.</p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Saving Settings</h3>
        <p class="text-[var(--ellmgate-text-secondary)]"><strong class="text-[var(--ellmgate-text)]">Save Settings</strong> on the Tenant card persists tenant name, enabled state, <em>and all session timeout sliders</em> in one request to <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">PATCH /api/v1/tenant</code>. There is no separate save button on the Session Timeouts card. Saving needs the Manage the platform permission, and every save is recorded in the audit trail.</p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Field Reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]"><tr><th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500 w-[140px]">Field</th><th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">Description</th></tr></thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr><td class="px-4 py-2.5 font-medium align-top">Tenant Name</td><td class="px-4 py-2.5 text-slate-500">Display name shown in the console.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Slug</td><td class="px-4 py-2.5 text-slate-500">Set when the tenant is created and cannot be changed. The API refuses a request that tries to change it.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Tenant Enabled</td><td class="px-4 py-2.5 text-slate-500">When disabled, all AI traffic stops: the gateway refuses every AI request from agents, apps and integration keys. The console asks you to confirm before saving a disable. The admin console stays available so you can enable the tenant again.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Console Idle Timeout</td><td class="px-4 py-2.5 text-slate-500">Slider from 1 to 120 minutes. Minutes of inactivity before admin console sessions expire. It cannot be turned off. PCI mode caps it at 15 minutes.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Console Session Duration</td><td class="px-4 py-2.5 text-slate-500">Slider from 1 to 24 hours. Maximum session lifetime regardless of activity. It cannot be turned off.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Agent Idle Timeout</td><td class="px-4 py-2.5 text-slate-500">Slider from 1 to 480 minutes. Minutes before agent sessions expire from inactivity. It cannot be turned off.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Agent Session Duration</td><td class="px-4 py-2.5 text-slate-500">Slider from 1 to 168 hours (7 days). Maximum agent session lifetime. It cannot be turned off.</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Network Proxy</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">The <strong class="text-[var(--ellmgate-text)]">Network Proxy</strong> tab sets the corporate proxy that managed devices use for gateway, admin console, web and MCP traffic. Devices ignore proxy environment variables. Localhost traffic never uses the proxy. Saved credentials are encrypted and never shown again; changing the proxy URL requires entering them again. Agent tools get the proxy without credentials unless you choose to share them. The <strong class="text-[var(--ellmgate-text)]">Trusted Certificate Authorities</strong> card adds certificate authorities, for example a TLS-inspecting proxy's, to the roots devices trust.</p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Logging</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">The <strong class="text-[var(--ellmgate-text)]">Logging</strong> tab sets one default log level (Error, Warning, Information or Debug) and optional overrides for the engine, the terminal app, the Desktop app, the VS Code extension, the sandbox network proxy, the gateway and the WebUI. Clients apply it at their next configuration sync and the gateway at its next trust sync. While no default level is set, nothing is sent and every component keeps its built-in level. Upgrade the gateway and devices before setting a level.</p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Infrastructure Status</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-2">Database and Redis connectivity are always shown. The <strong class="text-[var(--ellmgate-text)]">Single sign-on</strong> card requires an Enterprise licence. Without it, a compact upgrade gate is shown instead. SSO is configured via <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">SSO_PROVIDER</code>, <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">SSO_CLIENT_ID</code>, and provider-specific variables (e.g. <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">SSO_TENANT_ID</code> for Entra).</p>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
