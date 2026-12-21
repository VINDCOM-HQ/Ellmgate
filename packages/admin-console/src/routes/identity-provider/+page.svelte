<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { describeIdpTestResult } from "#lib/identity-provider-test-result.ts"
  import {
    EMPTY_IDENTITY_PROVIDER_FORM,
    identityProviderConnectionTestBody,
    identityProviderPatchBody,
    listToLines,
    type IdentityProviderForm,
  } from "#lib/identity-provider-form.ts"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { confirmDialog } from "#lib/dialogs.svelte.ts"
  import { KeyRound, ShieldCheck, TriangleAlert, RefreshCw, Check } from "@lucide/svelte"
  import ProviderLogo from "#lib/components/ProviderLogo.svelte"
  import SessionAssurancePanel from "#lib/components/SessionAssurancePanel.svelte"
  import LicenseFeatureGate from "#lib/components/LicenseFeatureGate.svelte"
  import { isFeatureLicensed, toFeatureAccess } from "#lib/license-feature-ui.ts"

  type ProviderMeta = {
    id: string
    label: string
    desc: string
    fields: ReadonlyArray<"tenant" | "domain" | "hostedDomain" | "discovery">
  }

  type Form = IdentityProviderForm

  const EMPTY: Form = EMPTY_IDENTITY_PROVIDER_FORM

  let form = $state<Form>({ ...EMPTY })
  let loading = $state(true)
  let saving = $state(false)
  let stepUpPassword = $state("")
  let testing = $state(false)
  let hasSecret = $state(false)
  let hasWebuiSecret = $state(false)
  let configured = $state(false)

  const PROVIDER_META: ProviderMeta[] = [
    { id: "entra", label: "Microsoft Entra ID", desc: "Azure AD", fields: ["tenant"] },
    { id: "google", label: "Google Workspace", desc: "Workspace domain", fields: ["hostedDomain", "tenant"] },
    { id: "okta", label: "Okta", desc: "Okta org domain", fields: ["domain", "tenant"] },
    { id: "auth0", label: "Auth0", desc: "Auth0 tenant domain", fields: ["domain", "tenant"] },
    { id: "keycloak", label: "Keycloak", desc: "Self-hosted domain", fields: ["domain", "tenant"] },
    { id: "oidc", label: "Generic OIDC", desc: "Any provider", fields: ["discovery", "tenant"] },
  ]

  const activeMeta = $derived(PROVIDER_META.find((p) => p.id === form.provider) ?? PROVIDER_META[0])

  function selectProvider(id: string) {
    form = { ...form, provider: id }
  }


  const ssoAccess = $derived(toFeatureAccess(page.data.licenseFeatureAccess?.oidcSso, "needs_enterprise"))
  const ssoLicensed = $derived(isFeatureLicensed(ssoAccess))
  let savedWhileUnlicensed = $state(Boolean(page.data.identityProviderSaved))

  onMount(() => {
    if (ssoLicensed) {
      void load()
      return
    }
    loading = false
  })

  async function load() {
    loading = true
    try {
      const res = await consoleFetch("/api/v1/identity-provider")
      if (!res.ok) throw new Error("request failed")
      const { data } = await res.json()
      if (data) {
        configured = true
        hasSecret = data.hasAdminClientSecret
        hasWebuiSecret = data.hasWebuiClientSecret
        form = {
          provider: data.provider,
          adminClientId: data.adminClientId,
          adminClientSecret: "",
          agentClientIds: listToLines(data.agentClientIds ?? []),
          webuiClientId: data.webuiClientId ?? "",
          webuiClientSecret: "",
          additionalAudiences: listToLines(data.additionalAudiences ?? []),
          tenantDirectoryId: data.tenantDirectoryId ?? "",
          domain: data.domain ?? "",
          discoveryUrl: data.discoveryUrl ?? "",
          scopes: data.scopes ?? "",
          claimUserId: data.claimUserId ?? "",
          claimEmail: data.claimEmail ?? "",
          claimGroups: data.claimGroups ?? "",
          enabled: data.enabled,
        }
      }
    } catch {
      addToast("Failed to load identity provider configuration.", "error")
    } finally {
      loading = false
    }
  }


  async function save() {
    saving = true
    try {
      const res = await consoleFetch("/api/v1/identity-provider", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(identityProviderPatchBody(form, stepUpPassword)),
      })
      stepUpPassword = ""
      if (!res.ok) {
        const err = await res.json().catch(() => null)
        addToast(errorMessageOf(err, "Failed to save configuration."), "error")
        return
      }
      addToast("Identity provider configuration saved.")
      form = { ...form, adminClientSecret: "", webuiClientSecret: "" }
      await load()
    } catch {
      addToast("Failed to save configuration.", "error")
    } finally {
      saving = false
    }
  }

  async function test() {
    testing = true
    try {
      const res = await consoleFetch("/api/v1/identity-provider/connection-tests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(identityProviderConnectionTestBody(form)),
      })
      const { data } = await res.json()
      const result = describeIdpTestResult(data)
      addToast(result.text, result.ok ? undefined : "error")
    } catch {
      addToast("Connection test failed.", "error")
    } finally {
      testing = false
    }
  }

  async function removeConfig() {
    const message = ssoLicensed
      ? "Remove the identity provider and switch the admin console back to local sign-in?"
      : "Remove the saved identity provider? Local sign-in is already in effect and stays unchanged."
    if (!(await confirmDialog({ title: "Remove identity provider", message, confirmLabel: "Remove" }))) return
    saving = true
    try {
      const res = await consoleFetch("/api/v1/identity-provider", { method: "DELETE" })
      if (!res.ok) {
        addToast("Failed to remove configuration.", "error")
        return
      }
      addToast("Identity provider removed. Local sign-in is now in effect.")
      savedWhileUnlicensed = false
      form = { ...EMPTY }
      hasSecret = false
      hasWebuiSecret = false
      configured = false
    } catch {
      addToast("Failed to remove configuration.", "error")
    } finally {
      saving = false
    }
  }
</script>

<svelte:head>
  <title>Identity Provider - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div>
    <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Identity Provider</h1>
    <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
      Configure enterprise OIDC once here. The admin console uses the confidential client for its own sign-in; downstream
      apps discover the public (PKCE) client automatically. The owner account keeps a local break-glass sign-in.
    </p>
  </div>

  {#if !ssoLicensed}
    <LicenseFeatureGate access={ssoAccess} featureLabel="Identity Provider (single sign-on)" />
    {#if savedWhileUnlicensed}
      <div class="card p-4 flex items-start justify-between gap-4">
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          An identity provider saved under an earlier licence is not in use. Local sign-in is in effect.
        </p>
        <button class="btn-ghost-destructive shrink-0" onclick={removeConfig} disabled={saving}>
          Remove saved identity provider
        </button>
      </div>
    {/if}
  {:else if loading}
    <PanelSkeleton />
  {:else}
    {#if form.enabled}
      <div class="card p-4 flex items-start gap-3">
        <ShieldCheck class="h-5 w-5 shrink-0 text-[var(--ellmgate-success)]" aria-hidden="true" />
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          OIDC is <strong>enabled</strong>. Admins sign in with the identity provider; only the owner can still sign in
          locally (break-glass).
        </p>
      </div>
    {/if}

    <SessionAssurancePanel />

    <div class="card p-6 space-y-4">
      <div class="flex items-center gap-3">
        <KeyRound class="h-5 w-5 text-[var(--ellmgate-info)]" aria-hidden="true" />
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Provider</h2>
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">Choose your identity provider to configure the matching endpoint.</p>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {#each PROVIDER_META as p (p.id)}
          {@const selected = form.provider === p.id}
          <button
            type="button"
            onclick={() => selectProvider(p.id)}
            aria-pressed={selected}
            class="provider-tile relative flex flex-col gap-2 rounded-lg p-4 text-left transition-all {selected ? 'selected' : ''}"
          >
            {#if selected}
              <Check class="absolute right-3 top-3 h-4 w-4 text-[var(--ellmgate-primary)]" />
            {/if}
            <ProviderLogo provider={p.id} class="h-6 w-6 {selected ? 'text-[var(--ellmgate-primary)]' : 'text-[var(--ellmgate-text-secondary)]'}" />
            <div>
              <div class="text-sm font-medium text-[var(--ellmgate-text)]">{p.label}</div>
              <div class="text-xs text-[var(--ellmgate-text-secondary)]">{p.desc}</div>
            </div>
          </button>
        {/each}
      </div>

    </div>

    <div class="card p-6 space-y-6">
      <div class="flex items-center gap-3 border-b border-[var(--ellmgate-border)] pb-4">
        <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-primary)_12%,transparent)]">
          <ProviderLogo provider={form.provider} class="h-5 w-5 text-[var(--ellmgate-primary)]" />
        </span>
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Configuring {activeMeta.label}</h2>
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">Endpoint, app registrations, and claim mapping for this provider.</p>
        </div>
      </div>

      {#if activeMeta.fields.includes("domain")}
        <div>
          <label for="domain" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">{activeMeta.label} domain</label>
          <input id="domain" bind:value={form.domain} class="input-field max-w-md" placeholder="example.okta.com" />
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Host name only, optionally with a path such as <code>sso.example.com/realms/acme</code>. Or leave blank and enter a discovery URL.</p>
        </div>
      {/if}
      {#if activeMeta.fields.includes("hostedDomain")}
        <div>
          <label for="hosted-domain" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Workspace domain</label>
          <input id="hosted-domain" bind:value={form.domain} class="input-field max-w-md" placeholder="example.com" />
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Required. Only accounts in this Google Workspace domain can sign in; personal Google accounts are refused.</p>
        </div>
      {/if}
      {#if activeMeta.fields.includes("discovery") || (activeMeta.fields.includes("domain") && !form.domain.trim())}
        <div>
          <label for="discovery" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Discovery URL</label>
          <input id="discovery" bind:value={form.discoveryUrl} class="input-field" placeholder="https://idp.example.com/.well-known/openid-configuration" />
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Must use https and end in <code>/.well-known/openid-configuration</code>.</p>
        </div>
      {/if}
      {#if activeMeta.fields.includes("tenant")}
        <div>
          <label for="tenant" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Tenant directory ID</label>
          <input id="tenant" bind:value={form.tenantDirectoryId} class="input-field max-w-md font-mono text-sm" placeholder="00000000-0000-0000-0000-000000000000" />
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
            {#if form.provider === "entra"}
              Required. Your Microsoft Entra directory (tenant) ID.
            {:else}
              Required. {activeMeta.label} tokens carry no tenant, so the gateway binds every sign-in to this UUID. Use this deployment's existing tenant directory ID.
            {/if}
          </p>
        </div>
      {/if}

      <div class="space-y-4 border-t border-[var(--ellmgate-border)] pt-6">
        <div>
          <h3 class="text-base font-medium text-[var(--ellmgate-text)]">Admin console client (confidential)</h3>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">App registration A. Governs who can sign in to this console.</p>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label for="admin-client" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Client ID</label>
            <input id="admin-client" bind:value={form.adminClientId} class="input-field font-mono text-sm" />
          </div>
          <div>
            <label for="admin-secret" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">
              Client secret {#if hasSecret}<span class="text-[var(--ellmgate-success)]">(set — leave blank to keep)</span>{/if}
            </label>
            <input id="admin-secret" type="password" bind:value={form.adminClientSecret} class="input-field font-mono text-sm" placeholder={hasSecret ? "••••••••" : ""} />
          </div>
        </div>
      </div>

      <div class="space-y-4 border-t border-[var(--ellmgate-border)] pt-6">
        <div>
          <h3 class="text-base font-medium text-[var(--ellmgate-text)]">Agent client (public / PKCE)</h3>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">App registration B. Used by the TUI, desktop, and VS Code apps. No secret — PKCE. Governs who can use the agents.</p>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label for="agent-clients" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Agent client IDs <span class="text-[var(--ellmgate-text-secondary)]">(one per line)</span></label>
            <textarea id="agent-clients" bind:value={form.agentClientIds} rows="3" class="input-field font-mono text-sm"></textarea>
            <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">The gateway accepts tokens issued to these clients. Never list the admin console client here.</p>
          </div>
          <div>
            <label for="audiences" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Additional audiences <span class="text-[var(--ellmgate-text-secondary)]">(one per line)</span></label>
            <textarea id="audiences" bind:value={form.additionalAudiences} rows="3" class="input-field font-mono text-sm"></textarea>
          </div>
        </div>
        <div>
          <label for="webui-client" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">WebUI client ID <span class="text-[var(--ellmgate-text-secondary)]">(optional)</span></label>
          <input id="webui-client" bind:value={form.webuiClientId} class="input-field font-mono text-sm" maxlength="256" autocomplete="off" />
          <label for="webui-step-up" class="mt-3 block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Owner password <span class="text-[var(--ellmgate-text-secondary)]">(only to change the WebUI client ID while Require enrolled device is on)</span></label>
          <input id="webui-step-up" type="password" bind:value={stepUpPassword} class="input-field" maxlength="512" autocomplete="current-password" />
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">A separate single-page app registration used only by the WebUI. It must differ from the admin console, every agent client and every additional audience; Ellmgate's own client IDs are refused. When set, the WebUI stays usable while Require enrolled device is on; without it the WebUI is refused.</p>
          {#if form.provider === "google"}
            <label for="webui-secret" class="mt-3 block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">
              WebUI client secret {#if hasWebuiSecret}<span class="text-[var(--ellmgate-success)]">(set — leave blank to keep)</span>{/if}
            </label>
            <input id="webui-secret" type="password" bind:value={form.webuiClientSecret} class="input-field font-mono text-sm" maxlength="2048" autocomplete="off" placeholder={hasWebuiSecret ? "••••••••" : ""} />
            <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Google only. The secret of the WebUI's own Google Web application client. The console signs the WebUI in with it; it never reaches the browser and is dropped when the WebUI client ID changes.</p>
          {/if}
        </div>
        <div>
          <label for="scopes" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Scopes <span class="text-[var(--ellmgate-text-secondary)]">(space separated)</span></label>
          <input id="scopes" bind:value={form.scopes} class="input-field" placeholder="openid profile email offline_access" />
        </div>
      </div>

      <div class="space-y-4 border-t border-[var(--ellmgate-border)] pt-6">
        <h3 class="text-base font-medium text-[var(--ellmgate-text)]">Claim mapping <span class="text-sm font-normal text-[var(--ellmgate-text-secondary)]">(optional overrides)</span></h3>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label for="claim-user" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">User ID claim</label>
            <input id="claim-user" bind:value={form.claimUserId} class="input-field" placeholder="sub" />
            <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Must be a value the user cannot change, such as <code>sub</code> or <code>oid</code>.</p>
          </div>
          <div>
            <label for="claim-email" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Email claim</label>
            <input id="claim-email" bind:value={form.claimEmail} class="input-field" placeholder="email" />
          </div>
          <div>
            <label for="claim-groups" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">Groups claim</label>
            <input id="claim-groups" bind:value={form.claimGroups} class="input-field" placeholder="groups" />
          </div>
        </div>
      </div>
    </div>

    <div class="card p-6 space-y-4">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Enable OIDC sign-in</h2>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">When enabled, the admin console and the agents use this identity provider. Test the connection first.</p>
        </div>
        <button
          class="toggle {form.enabled ? 'toggle-on' : 'toggle-off'}"
          aria-label="Toggle OIDC sign-in"
          onclick={() => { form = { ...form, enabled: !form.enabled } }}
        >
          <span class="toggle-dot {form.enabled ? 'translate-x-6' : 'translate-x-1'}"></span>
        </button>
      </div>
      <div class="alert alert-warning">
        <TriangleAlert class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
        <p class="text-xs">
          The owner account can always sign in locally as break-glass, so a misconfigured provider will not lock you out. Break-glass sign-ins are recorded in the audit trail.
        </p>
      </div>
    </div>

    <div class="flex items-center justify-between">
      <button class="btn-ghost-destructive" onclick={removeConfig} disabled={saving || !configured}>
        Remove &amp; revert to local
      </button>
      <div class="flex items-center gap-3">
        <button class="btn-secondary inline-flex items-center gap-2" onclick={test} disabled={testing || !form.adminClientId}>
          <RefreshCw class="h-4 w-4 {testing ? 'animate-spin' : ''}" />
          {testing ? "Testing..." : "Test connection"}
        </button>
        <button class="btn-primary" onclick={save} disabled={saving || !form.adminClientId}>
          {saving ? "Saving..." : "Save"}
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .provider-tile {
    border: 1px solid var(--ellmgate-border);
    background: var(--ellmgate-surface);
  }
  .provider-tile:hover {
    border-color: var(--ellmgate-primary);
    background: color-mix(in srgb, var(--ellmgate-primary) 6%, transparent);
  }
  .provider-tile.selected {
    border-color: var(--ellmgate-primary);
    background: color-mix(in srgb, var(--ellmgate-primary) 10%, transparent);
    box-shadow: 0 0 0 1px var(--ellmgate-primary);
  }
</style>
