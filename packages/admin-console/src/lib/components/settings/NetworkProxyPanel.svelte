<script lang="ts">
  import SettingsNotice from "#lib/components/settings/SettingsNotice.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import type { NetworkProxy } from "@vindcom/platform-core/schemas/network-proxy"
  import {
    buildProxyUpdate,
    formFromSettings,
    invalidBypassEntries,
    needsCredentialsAgain,
    proxyRefusalMessage,
    urlProblem,
    type ProxyForm,
  } from "#lib/network-proxy-form.ts"

  const LOAD_FAILED = "Could not load the network proxy settings."
  const SAVE_FAILED = "Could not save the network proxy settings."
  const FORBIDDEN = "Only administrators can view or change the network proxy."

  let settings = $state<NetworkProxy.Settings | null>(null)
  let form = $state<ProxyForm | null>(null)
  let loading = $state(true)
  let saving = $state(false)
  let errorMessage = $state("")

  const urlError = $derived(form ? urlProblem(form.url, form.enabled) : null)
  const badBypass = $derived(form ? invalidBypassEntries(form.bypassText) : [])
  const reenter = $derived(form && settings ? needsCredentialsAgain(form, settings) : false)

  function statusMessage(status: number, fallback: string, body: unknown = null): string {
    if (status === 401 || status === 403) return FORBIDDEN
    if (status === 400) return proxyRefusalMessage(body) ?? "Check the proxy URL, bypass list and credentials."
    return fallback
  }

  function adopt(next: NetworkProxy.Settings) {
    settings = next
    form = formFromSettings(next)
  }

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/settings/network-proxy")
      if (!response.ok) throw new Error(statusMessage(response.status, LOAD_FAILED))
      adopt((await response.json()).data)
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : LOAD_FAILED
    } finally {
      loading = false
    }
  })

  function update(patch: Partial<ProxyForm>) {
    if (form) form = { ...form, ...patch }
  }

  async function save() {
    if (!form || !settings) return
    const built = buildProxyUpdate(form, settings)
    if (!built.ok) {
      errorMessage = built.message
      return
    }
    saving = true
    errorMessage = ""
    try {
      const response = await consoleFetch("/api/v1/settings/network-proxy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built.body),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(statusMessage(response.status, SAVE_FAILED, body))
      adopt(body.data)
      addToast("Network proxy saved. Devices apply it at their next configuration sync.")
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : SAVE_FAILED
    } finally {
      saving = false
    }
  }
</script>

{#if loading}
  <PanelSkeleton />
{:else if form && settings}
  <div class="card p-6 space-y-6">
    <div>
      <div class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Network Proxy</div>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Managed devices send gateway, console, web and MCP traffic through this proxy, never localhost traffic. Devices
        ignore proxy environment variables.
      </p>
    </div>

    {#if errorMessage}
      <SettingsNotice tone="error" role="alert">{errorMessage}</SettingsNotice>
    {/if}

    <div class="flex items-center justify-between py-1">
      <div>
        <span id="network-proxy-enabled-label" class="text-sm font-medium text-[var(--ellmgate-text)]">Use a proxy</span>
        <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">When off, devices connect directly.</p>
      </div>
      <Toggle checked={form.enabled} label="Use a proxy" onchange={(checked) => update({ enabled: checked })} />
    </div>

    <label class="block text-sm">
      <span class="font-medium text-[var(--ellmgate-text)]">Proxy URL</span>
      <input
        class="input-field mt-1.5 font-mono"
        type="url"
        placeholder="http://proxy.example.com:8080"
        autocomplete="off"
        spellcheck="false"
        value={form.url}
        aria-invalid={urlError !== null}
        aria-describedby="network-proxy-url-hint"
        oninput={(event) => update({ url: event.currentTarget.value })}
      />
      <span id="network-proxy-url-hint" class="mt-1.5 block text-xs text-[var(--ellmgate-text-secondary)]">
        {urlError ?? "http:// or https:// with a host and port. PAC files and SOCKS proxies are not supported."}
      </span>
    </label>

    <label class="block text-sm">
      <span class="font-medium text-[var(--ellmgate-text)]">Bypass list</span>
      <textarea
        class="input-field mt-1.5 font-mono"
        rows="4"
        spellcheck="false"
        placeholder={"corp.example.com\n10.0.0.0/8\n<local>"}
        value={form.bypassText}
        aria-invalid={badBypass.length > 0}
        aria-describedby="network-proxy-bypass-hint"
        oninput={(event) => update({ bypassText: event.currentTarget.value })}
      ></textarea>
      <span id="network-proxy-bypass-hint" class="mt-1.5 block text-xs text-[var(--ellmgate-text-secondary)]">
        {#if badBypass.length > 0}
          The engine cannot use: {badBypass.join(", ")}
        {:else}
          One per line. A domain also covers its subdomains. Use an address, a range such as 10.0.0.0/8, or &lt;local&gt;
          for host names without a dot.
        {/if}
      </span>
    </label>

    <label class="flex items-start gap-2 text-sm text-[var(--ellmgate-text)]">
      <input
        type="checkbox"
        class="mt-0.5"
        checked={form.proxyResolvesNames}
        aria-describedby="network-proxy-resolve-hint"
        onchange={(event) => update({ proxyResolvesNames: event.currentTarget.checked })}
      />
      <span>
        The proxy may resolve names this device can't
        <span id="network-proxy-resolve-hint" class="block text-xs text-[var(--ellmgate-text-secondary)]">
          Off: plugin calls and sandboxed commands refuse a host name that this device cannot resolve itself. On: those
          names go to the proxy by name, and the device cannot check where they lead. Names the device can resolve are
          always checked and sent to the checked address.
        </span>
      </span>
    </label>
    {#if form.proxyResolvesNames}
      <SettingsNotice tone="warning" role="status">
        Turn this on only if the proxy refuses internal destinations such as private, loopback, link-local and cloud
        metadata addresses. Otherwise a name that resolves to an internal address at the proxy can reach your internal
        network.
      </SettingsNotice>
    {/if}

    <fieldset class="space-y-3">
      <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Proxy credentials</legend>
      <div class="flex items-center gap-2">
        {#if settings.credentialsConfigured && !form.removeCredentials}
          <span class="badge badge-green">Saved</span>
          <span class="text-xs text-[var(--ellmgate-text-secondary)]">Saved credentials are never shown. Enter new ones to replace them.</span>
        {:else}
          <span class="badge badge-gray">None</span>
          <span class="text-xs text-[var(--ellmgate-text-secondary)]">Optional. Only Basic authentication is supported.</span>
        {/if}
      </div>
      {#if reenter}
        <SettingsNotice tone="warning" role="status">
          The proxy URL changed. Enter the credentials again, or remove them, so they are not sent to a different proxy.
        </SettingsNotice>
      {/if}
      <div class="grid gap-4 sm:grid-cols-2">
        <label class="block text-sm">
          <span class="font-medium text-[var(--ellmgate-text)]">User name</span>
          <input
            class="input-field mt-1.5"
            type="text"
            autocomplete="off"
            spellcheck="false"
            disabled={form.removeCredentials}
            value={form.username}
            oninput={(event) => update({ username: event.currentTarget.value })}
          />
        </label>
        <label class="block text-sm">
          <span class="font-medium text-[var(--ellmgate-text)]">Password</span>
          <input
            class="input-field mt-1.5"
            type="password"
            autocomplete="new-password"
            disabled={form.removeCredentials}
            value={form.password}
            oninput={(event) => update({ password: event.currentTarget.value })}
          />
        </label>
      </div>
      {#if settings.credentialsConfigured}
        <label class="flex items-center gap-2 text-sm text-[var(--ellmgate-text)]">
          <input
            type="checkbox"
            checked={form.removeCredentials}
            onchange={(event) => update({ removeCredentials: event.currentTarget.checked, username: "", password: "" })}
          />
          Remove the saved credentials
        </label>
      {/if}
      <label class="flex items-start gap-2 text-sm text-[var(--ellmgate-text)]">
        <input
          type="checkbox"
          class="mt-0.5"
          checked={form.shareCredentialsWithTools}
          aria-describedby="network-proxy-share-hint"
          onchange={(event) => update({ shareCredentialsWithTools: event.currentTarget.checked })}
        />
        <span>
          Share the credentials with agent tools
          <span id="network-proxy-share-hint" class="block text-xs text-[var(--ellmgate-text-secondary)]">
            Shell commands the engine starts get the proxy in HTTP_PROXY and HTTPS_PROXY. When this is on, the user name and
            password are in that URL, readable by any program those commands run. When off, tools get the proxy without
            credentials.
          </span>
        </span>
      </label>
    </fieldset>

    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      The credentials are encrypted in the console and delivered to devices inside the signed configuration. Devices
      apply a change at their next configuration sync.
    </p>

    <div class="flex justify-end">
      <button type="button" class="btn-primary" disabled={saving} onclick={save}>{saving ? "Saving..." : "Save proxy"}</button>
    </div>
  </div>
{:else}
  <SettingsNotice tone="error" role="alert">{errorMessage || LOAD_FAILED}</SettingsNotice>
{/if}
