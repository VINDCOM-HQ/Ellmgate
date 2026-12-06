<script lang="ts">
  import "../app.css"
  import { onMount, onDestroy, untrack } from "svelte"
  import { page } from "$app/state"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import { setServerCsrfToken } from "#lib/auth-session.ts"
  import { consoleFetch, onConsoleFetch } from "#lib/console-fetch.ts"
  import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"
  import { INITIAL_CONSOLE_HEALTH, nextConsoleHealth } from "#lib/console-health.ts"
  import type { GettingStartedResponse } from "#lib/getting-started/tasks.ts"
  import AppSidebar from "#lib/components/AppSidebar.svelte"
  import CommandPalette from "#lib/components/CommandPalette.svelte"
  import AdminAssistantPanel from "#lib/components/assistant/AdminAssistantPanel.svelte"
  import {
    GETTING_STARTED_CHANGED_EVENT,
    dismissGettingStartedChecklist as sendChecklistDismissal,
    fetchGettingStartedStatus,
    gettingStartedChangedAt,
    recentGettingStartedStatusRequest,
    type GettingStartedStatusRequest,
  } from "#lib/getting-started/events.ts"
  import {
    clearConsoleAssistantPersistence,
    readConsoleAssistantOpen,
    writeConsoleAssistantOpen,
  } from "#lib/console-assistant-session.ts"
  import UpdateBanner from "#lib/components/UpdateBanner.svelte"
  import DeploymentActivationBanner from "#lib/components/DeploymentActivationBanner.svelte"
  import RlsBreakGlassBanner from "#lib/components/RlsBreakGlassBanner.svelte"
  import ToastContainer from "#lib/components/ToastContainer.svelte"
  import DialogHost from "#lib/components/DialogHost.svelte"
  import GettingStartedChecklistModal from "#lib/components/GettingStartedChecklistModal.svelte"
  import { getSidebarState, sidebarUi } from "#lib/stores/sidebar.svelte.ts"
  import { applyThemeForPath, initTheme } from "#lib/stores/theme.svelte.ts"
  import { getGettingStartedUiState } from "#lib/stores/getting-started-ui.svelte.ts"
  import { goto } from "$app/navigation"
  import { AlertTriangle, ShieldAlert } from "@lucide/svelte"
  import type { Snippet } from "svelte"
  import type { LayoutData } from "./$types"

  let { data, children }: { data: LayoutData; children: Snippet } = $props()
  const branding = $derived(data.branding)
  const ssoConfigured = $derived(data.ssoConfigured)
  const ssoConfig = $derived(data.ssoConfig)
  const authMode = $derived(data.authMode)
  const setupCompleted = $derived(data.setupCompleted)
  const showAccessDenied = $derived(data.pageAccessDenied && !page.error)

  untrack(() => {
    if (sidebarUi.collapsed !== data.sidebarCollapsed) {
      sidebarUi.collapsed = data.sidebarCollapsed
    }
  })

  $effect(() => {
    if (data.csrfToken) {
      setServerCsrfToken(data.csrfToken)
    }
  })

  $effect(() => initTheme())

  $effect(() => {
    applyThemeForPath(page.url.pathname)
  })

  const PUBLIC_PATHS = ["/login", "/auth/callback", "/setup"]
  let authenticated = $derived(data.authenticated)
  let healthStatus = $state<"ok" | "degraded" | "error">("ok")
  let showSessionWarning = $state(false)
  let commandPaletteOpen = $state(false)
  let assistantOpen = $state(false)
  let assistantOpenPersistenceReady = $state(false)
  const sidebar = getSidebarState()
  const mainShellPaddingLeft = $derived(
    sidebarUi.collapsed
      ? "var(--sidebar-collapsed-width)"
      : "var(--sidebar-width)",
  )
  const gettingStartedUi = getGettingStartedUiState()
  let refreshedGettingStarted = $state<GettingStartedResponse["data"] | null>(null)
  let checklistModalOpen = $state(false)
  let activityThrottleTimer: ReturnType<typeof setTimeout> | null = null
  let authChannel: BroadcastChannel | null = null

  const gettingStartedStatus = $derived(refreshedGettingStarted ?? data.gettingStarted ?? null)
  const showSidebarGettingStartedNav = $derived(gettingStartedStatus === null || !gettingStartedStatus.setupComplete)
  const setupProgressLabel = $derived(
    gettingStartedStatus && !gettingStartedStatus.setupComplete && gettingStartedStatus.summary.requiredTotal > 0
      ? `Setup ${gettingStartedStatus.summary.requiredComplete}/${gettingStartedStatus.summary.requiredTotal}`
      : "Getting Started",
  )

  $effect(() => {
    checklistModalOpen = gettingStartedUi.checklistModalOpen
  })

  $effect(() => {
    gettingStartedUi.setChecklistModalOpen(checklistModalOpen)
  })

  let refreshedChecklistForThisOpen = false
  $effect(() => {
    if (typeof window === "undefined") return
    if (!checklistModalOpen) {
      refreshedChecklistForThisOpen = false
      return
    }
    if (refreshedChecklistForThisOpen) return
    refreshedChecklistForThisOpen = true
    void refreshGettingStartedStatus(recentGettingStartedStatusRequest())
  })

  $effect(() => {
    if (typeof window === "undefined") return
    if (!authenticated || !gettingStartedStatus) return
    if (page.url.pathname !== "/") return
    if (gettingStartedStatus.setupComplete) return
    void goto("/getting-started", { replace: true })
  })

  async function refreshGettingStartedStatus(request: GettingStartedStatusRequest = {}): Promise<void> {
    try {
      const status = await fetchGettingStartedStatus(request)
      if (status) refreshedGettingStarted = status
    } catch {
    }
  }

  async function dismissGettingStartedChecklist(): Promise<void> {
    try {
      await sendChecklistDismissal()
      await refreshGettingStartedStatus()
    } catch {
    }
  }


  let mountedAt = 0
  $effect(() => {
    if (typeof window === "undefined") return
    if (authMode === "oidc" && !ssoConfigured) return

    const path = page.url.pathname
    const isPublic = PUBLIC_PATHS.some(p => path === p || path.startsWith(p + "/"))
    if (isPublic) return

    if (!authenticated) {
      if (!mountedAt) mountedAt = Date.now()
      const elapsed = Date.now() - mountedAt
      const returnParam = path !== "/" ? `&returnUrl=${encodeURIComponent(path)}` : ""
      const target = authMode === "local" && !setupCompleted ? "/setup" : `/login?reason=unauthenticated${returnParam}`
      if (elapsed < 2000) {
        const timer = setTimeout(() => {
          if (!authenticated) {
            window.location.replace(target)
          }
        }, 500)
        return () => clearTimeout(timer)
      }
      window.location.replace(target)
    }
  })

  async function serverLogout(reason?: string) {
    if (data.tenantId) {
      clearConsoleAssistantPersistence(data.tenantId)
    }
    try { authChannel?.postMessage("logout") } catch { }
    try {
      await consoleFetch(BrowserSessionPaths.CURRENT, { method: "DELETE" })
    } catch { }
    window.location.replace(`/login?reason=${encodeURIComponent(reason ?? "logout")}`)
  }

  $effect.pre(() => {
    if (typeof window === "undefined" || !data.tenantId || assistantOpenPersistenceReady) return
    assistantOpen = readConsoleAssistantOpen(data.tenantId)
    assistantOpenPersistenceReady = true
  })

  $effect(() => {
    if (typeof window === "undefined" || !data.tenantId || !assistantOpenPersistenceReady) return
    writeConsoleAssistantOpen(data.tenantId, assistantOpen)
  })

  onMount(() => {
    document.documentElement.dataset.booted = "true"

    if (authenticated) {
      void refreshGettingStartedStatus(recentGettingStartedStatusRequest())
    }

    function handleCmdK(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "a") {
        if (!data.consoleAssistantLicensed) return
        e.preventDefault()
        assistantOpen = !assistantOpen
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault()
        commandPaletteOpen = !commandPaletteOpen
      }
    }
    document.addEventListener("keydown", handleCmdK)

    const refreshGettingStartedFromEvent = (event: Event) => {
      void refreshGettingStartedStatus({ notBefore: gettingStartedChangedAt(event) })
    }
    window.addEventListener(GETTING_STARTED_CHANGED_EVENT, refreshGettingStartedFromEvent)

    authChannel = new BroadcastChannel("ellmgate_auth")
    authChannel.onmessage = (event) => {
      if (event.data === "logout") {
        window.location.replace("/login?reason=logout_other_tab")
      }
    }

    let consoleHealth = INITIAL_CONSOLE_HEALTH
    const stopWatchingConsoleFetch = onConsoleFetch(async (event) => {
      consoleHealth = nextConsoleHealth(consoleHealth, event)
      healthStatus = consoleHealth.status
      if (event.kind === "unauthorized") await serverLogout("unauthenticated")
    })

    let lastActivityAt = Date.now()

    function handleActivity() {
      if (activityThrottleTimer) return
      lastActivityAt = Date.now()
      showSessionWarning = false
      activityThrottleTimer = setTimeout(() => {
        activityThrottleTimer = null
      }, 5_000)
    }

    const activityEvents = ["mousemove", "keydown", "click", "scroll", "touchstart"] as const
    for (const evt of activityEvents) {
      document.addEventListener(evt, handleActivity, { passive: true })
    }

    const sessionTimer = setInterval(() => {
      if (!authenticated) return
      const timeouts = data.sessionTimeouts
      if (!timeouts || timeouts.idleMs <= 0) return

      const remaining = timeouts.idleMs - (Date.now() - lastActivityAt)
      showSessionWarning = remaining > 0 && remaining <= 120_000
    }, 30_000)

    return () => {
      clearInterval(sessionTimer)
      if (activityThrottleTimer) clearTimeout(activityThrottleTimer)
      for (const evt of activityEvents) {
        document.removeEventListener(evt, handleActivity)
      }
      document.removeEventListener("keydown", handleCmdK)
      window.removeEventListener(GETTING_STARTED_CHANGED_EVENT, refreshGettingStartedFromEvent)
      authChannel?.close()
      authChannel = null
      stopWatchingConsoleFetch()
    }
  })

  onDestroy(() => {
    if (activityThrottleTimer) clearTimeout(activityThrottleTimer)
  })

  async function handleLogout() {
    try { authChannel?.postMessage("logout") } catch { }
    try {
      await consoleFetch(BrowserSessionPaths.CURRENT, { method: "DELETE" })
    } catch { }

    const endSessionUrl = ssoConfig?.endSessionEndpoint
    if (endSessionUrl) {
      const postLogoutUri = encodeURIComponent(`${window.location.origin}/login?reason=logout`)
      window.location.href = `${endSessionUrl}?post_logout_redirect_uri=${postLogoutUri}`
      return
    }

    window.location.replace("/login?reason=logout")
  }
</script>

<svelte:head>
  <meta name="description" content={branding.appDescription} />
  <meta name="theme-color" content={branding.themeColor} />
  <meta property="og:title" content={branding.appName} />
  <meta property="og:description" content={branding.appDescription} />
  <meta property="og:image" content={branding.logoDark || "/assets/branding/og-image.png"} />
  <meta property="og:type" content="website" />
  {#if branding.favicon}
    <link rel="icon" href="/assets/branding/favicon.svg" type="image/svg+xml" />
    <link rel="icon" href={branding.favicon} sizes="16x16 32x32" />
    <link rel="apple-touch-icon" href="/assets/branding/apple-touch-icon.png" />
  {/if}
</svelte:head>

<ToastContainer />
<DialogHost />

{#if authMode === "oidc" && !ssoConfigured}
  <div class="app-shell flex items-center justify-center px-4">
    <div class="w-full max-w-lg">
      <div class="text-center mb-8">
        <div class="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500 text-white text-xl font-bold mb-4">!</div>
        <h1 class="text-xl font-semibold text-[var(--ellmgate-text)]">Setup Required</h1>
        <p class="mt-1.5 text-sm text-[var(--ellmgate-text-secondary)]">SSO identity provider is not configured yet.</p>
      </div>
      <div class="card p-6 space-y-5">
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          To use {branding.appName}, configure an OIDC identity provider and restart the server:
        </p>
        <div class="space-y-3">
          <div class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] border border-[var(--ellmgate-border)] p-4">
            <div class="flex items-center justify-between mb-1">
              <code class="text-sm font-semibold text-[var(--ellmgate-text)]">SSO_PROVIDER</code>
              <span class="badge badge-red">Missing</span>
            </div>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">Your identity provider type (entra, google, okta, auth0, keycloak, oidc).</p>
          </div>
          <div class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] border border-[var(--ellmgate-border)] p-4">
            <div class="flex items-center justify-between mb-1">
              <code class="text-sm font-semibold text-[var(--ellmgate-text)]">SSO_CLIENT_ID</code>
              <span class="badge badge-red">Missing</span>
            </div>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">The OAuth client ID from your identity provider.</p>
          </div>
        </div>
        <div class="rounded-lg bg-slate-900 dark:bg-slate-800 p-4">
          <p class="text-xs text-slate-400 mb-2 font-medium">Example: Microsoft Entra</p>
          <pre class="text-sm font-mono text-emerald-400 whitespace-pre-wrap">SSO_PROVIDER=entra
SSO_CLIENT_ID=your-client-id
SSO_CLIENT_SECRET=your-client-secret
SSO_TENANT_ID=your-tenant-id</pre>
          <p class="text-xs text-slate-400 mt-3 mb-2 font-medium">Example: Generic OIDC</p>
          <pre class="text-sm font-mono text-emerald-400 whitespace-pre-wrap">SSO_PROVIDER=oidc
SSO_CLIENT_ID=your-client-id
SSO_CLIENT_SECRET=your-client-secret
SSO_DISCOVERY_URL=https://your-idp/.well-known/openid-configuration</pre>
        </div>
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">
          You also need <code>ENCRYPTION_KEY</code>, <code>DATABASE_URL</code>, and <code>ADMIN_CONSOLE_URL</code> configured. See the admin console README for the full list.
        </p>
      </div>
    </div>
  </div>
{:else if PUBLIC_PATHS.some(p => page.url.pathname === p || page.url.pathname.startsWith(p + "/"))}
  {@render children()}
{:else if authenticated}
  <div
    class="app-shell flex h-screen overflow-hidden"
    style="--topbar-height: {sidebar.effectivelyExpanded
      ? 'var(--sidebar-brand-height-expanded)'
      : 'var(--sidebar-brand-height-collapsed)'}"
  >
    <AppSidebar
      {branding}
      permissionFlags={data.permissionFlags}
      licenseFeatureAccess={data.licenseFeatureAccess}
      gettingStartedLabel={setupProgressLabel}
      showGettingStartedNav={showSidebarGettingStartedNav}
      licenseTier={data.licenseTier}
      licenseActivated={data.licenseActivated}
      {healthStatus}
      onOpenCommandPalette={() => (commandPaletteOpen = true)}
      onlogout={handleLogout}
    />
    <CommandPalette bind:open={commandPaletteOpen} permissionFlags={data.permissionFlags} />

    <div
      class="flex h-screen min-h-0 flex-1 min-w-0 flex-col overflow-hidden transition-[padding-left] duration-200 ease-out"
      style="padding-left: {mainShellPaddingLeft}"
    >
      <div class="app-panel flex min-h-0 flex-1 flex-col overflow-hidden">
      <UpdateBanner updates={data.updates} canDismiss={data.permissionFlags?.manage_platform === true} />

      <RlsBreakGlassBanner active={data.rlsBypass?.active ?? false} expiresAt={data.rlsBypass?.expiresAt ?? null} />

      {#if page.url.pathname !== "/license" && !page.url.pathname.startsWith("/getting-started")}
        <DeploymentActivationBanner licenseActivated={data.licenseActivated} />
      {/if}

      {#if showSessionWarning}
        <div class="mx-6 mt-2 flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <AlertTriangle class="h-4 w-4 flex-shrink-0" />
          <span>Your session will expire soon due to inactivity. Move your mouse or press any key to stay signed in.</span>
        </div>
      {/if}

      <div class="flex min-h-0 flex-1">
        <main class="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div class="content-scroll flex min-h-0 flex-1 flex-col overflow-auto p-6 animate-slide-up">
            {#if showAccessDenied}
              <EmptyState
                icon={ShieldAlert}
                title="You don't have access to this page"
                message="Your roles don't include the permission this page needs. Ask a Global Administrator if you need it."
              />
            {:else}
              {@render children()}
            {/if}
          </div>
          {#if gettingStartedStatus && checklistModalOpen}
            <GettingStartedChecklistModal
              bind:open={checklistModalOpen}
              tasks={gettingStartedStatus.tasks}
              summary={gettingStartedStatus.summary}
              setupComplete={gettingStartedStatus.setupComplete}
              onDismiss={() => {
                void dismissGettingStartedChecklist()
              }}
              onContinue={() => {
                void refreshGettingStartedStatus()
              }}
            />
          {/if}
        </main>
        {#if data.consoleAssistantLicensed}
          <AdminAssistantPanel bind:open={assistantOpen} />
        {/if}
      </div>
      </div>
    </div>
  </div>
{:else}
  <div class="app-shell flex items-center justify-center">
    <div class="flex flex-col items-center gap-3">
      <div class="h-8 w-8 animate-spin rounded-full border-2 border-slate-300" style="border-top-color:var(--ellmgate-primary, #3b82f6)"></div>
      <span class="text-sm text-slate-400">Redirecting to login...</span>
    </div>
  </div>
{/if}
