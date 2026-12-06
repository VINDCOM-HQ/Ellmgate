import { render } from "solid-js/web"
import "./index.css"
import { ErrorBoundary, For, Show, type Accessor, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Router, Route, useNavigate } from "@solidjs/router"
import type {
  WebuiEnterpriseExtension,
  WebuiEnterpriseRoute,
} from "@vindcom/platform-core/enterprise-contracts/webui-extension"
import { MarkdownParserProvider } from "@ellmgate-ai/ui/providers/markdown-parser"
import { onMount, type ParentProps } from "solid-js"
import { EnterpriseAuthGate } from "./context/enterprise-auth-gate"
import { WebuiThemeProvider } from "./context/webui-theme"
import { VoiceProvider } from "./context/voice"
import { App } from "./app"
import AuthCallback from "./pages/auth-callback"
import LoginPage from "./pages/login"
import SharedChat from "./pages/shared-chat"
import NotFoundPage from "./pages/not-found"
import { applyForcedLoginDark, seedWebuiDocumentTheme } from "@/utils/webui-theme"
import { AuthCard, AuthRetryButton, AuthShell } from "@/components/auth-shell"
import { LoginNotice } from "@/components/login-notice"
import { getGatewayUrl } from "@/config/gateway-url"
import {
  boundaryClientEvent,
  summariseBoundaryError,
  type BoundaryErrorSummary,
} from "@/utils/summarise-boundary-error"
import { clientEventReporter, registerClientEventRoute } from "@/utils/client-event-reporter"
import { logout } from "@/utils/auth-actions"
import { dismissBootSplash } from "@/lib/boot-splash"
import { loadWebuiEnterpriseExtension } from "@/utils/enterprise-loader"
import { createWebuiExtensionState, type WebuiExtensionState } from "@/utils/webui-extension-state"
import { createWebuiEnterprisePageHost } from "@/context/webui-enterprise-host"
import { useEnterpriseConfig } from "@/context/enterprise-config"
import { errorNameOf, webuiLog } from "@/utils/client-log"

if (typeof document !== "undefined") {
  seedWebuiDocumentTheme()
}

function WebuiUiProviders(props: ParentProps) {
  return <MarkdownParserProvider>{props.children}</MarkdownParserProvider>
}

function AuthenticatedShell(props: { extension: Accessor<WebuiEnterpriseExtension | null> }) {
  return (
    <EnterpriseAuthGate>
      <WebuiThemeProvider>
        <WebuiUiProviders>
          <VoiceProvider>
            <App extension={props.extension} />
          </VoiceProvider>
        </WebuiUiProviders>
      </WebuiThemeProvider>
    </EnterpriseAuthGate>
  )
}

function SharedShell() {
  return (
    <EnterpriseAuthGate>
      <WebuiThemeProvider>
        <WebuiUiProviders>
          <SharedChat />
        </WebuiUiProviders>
      </WebuiThemeProvider>
    </EnterpriseAuthGate>
  )
}

function EnterpriseRoutePage(props: { route: WebuiEnterpriseRoute }) {
  const goTo = useNavigate()
  const host = createWebuiEnterprisePageHost({
    baseUrl: getGatewayUrl(),
    enterprise: useEnterpriseConfig(),
    navigate: (path) => goTo(path),
  })
  return <Dynamic component={props.route.component} host={host} />
}

function enterpriseRouteShell(route: WebuiEnterpriseRoute) {
  registerClientEventRoute(route.path)
  return function EnterpriseRouteShell() {
    return (
      <EnterpriseAuthGate>
        <WebuiThemeProvider>
          <WebuiUiProviders>
            <EnterpriseRoutePage route={route} />
          </WebuiUiProviders>
        </WebuiThemeProvider>
      </EnterpriseAuthGate>
    )
  }
}

function ExtensionRoutePending(props: { settled: Accessor<boolean> }) {
  return (
    <Show when={props.settled()} fallback={<RoutePendingStatus />}>
      <NotFoundPage />
    </Show>
  )
}

function RoutePendingStatus() {
  return (
    <div class="webui-route-pending" role="status" aria-live="polite" aria-busy="true">
      Loading…
    </div>
  )
}

function readGatewayUrlSafe(): string | null {
  try {
    return getGatewayUrl()
  } catch {
    return null
  }
}

function SessionExpiredRedirect(props: { summary: BoundaryErrorSummary }): JSX.Element {
  onMount(() => {
    applyForcedLoginDark()
    void logout()
  })
  return (
    <AuthShell>
      <AuthCard title={props.summary.title} body={props.summary.description}>
        <AuthRetryButton onClick={() => void logout()}>Sign in</AuthRetryButton>
      </AuthCard>
    </AuthShell>
  )
}

function webuiErrorFallback(err: unknown): JSX.Element {
  webuiLog.error("error boundary caught an error", { errorName: errorNameOf(err) })
  clientEventReporter.record(boundaryClientEvent(err))
  void clientEventReporter.flush()
  const summary = summariseBoundaryError(err, {
    gatewayUrl: readGatewayUrlSafe(),
    includeDetail: import.meta.env.DEV,
  })
  if (summary.sessionExpired) {
    return <SessionExpiredRedirect summary={summary} />
  }
  applyForcedLoginDark()
  return (
    <AuthShell>
      <AuthCard title={summary.title} body={summary.description}>
        <LoginNotice tone="error">
          <strong>{summary.headline}</strong>
        </LoginNotice>

        {summary.detail && summary.detail !== summary.headline ? (
          <pre data-slot="auth-detail">{summary.detail}</pre>
        ) : null}

        {summary.action === "sign_in" ? (
          <AuthRetryButton onClick={() => void logout()}>Sign in</AuthRetryButton>
        ) : (
          <AuthRetryButton onClick={() => window.location.reload()}>Reload</AuthRetryButton>
        )}

        <p data-slot="auth-hint">If this keeps happening, contact your administrator.</p>
      </AuthCard>
    </AuthShell>
  )
}

function renderWebui(root: HTMLElement, extensionState: WebuiExtensionState): void {
  const enterpriseRoutes = () => extensionState.extension()?.routes ?? []
  render(
    () => (
      <ErrorBoundary fallback={webuiErrorFallback}>
        <Router>
          <Route path="/auth/callback" component={AuthCallback} />
          <Route path="/login" component={LoginPage} />
          <Route path="/shared/:id" component={SharedShell} />
          <For each={enterpriseRoutes()}>
            {(route) => <Route path={route.path} component={enterpriseRouteShell(route)} />}
          </For>
          <Route path="/" component={() => <AuthenticatedShell extension={extensionState.extension} />} />
          <Route path="*pending" component={() => <ExtensionRoutePending settled={extensionState.settled} />} />
        </Router>
      </ErrorBoundary>
    ),
    root,
  )
  dismissBootSplash()
}

const root = document.getElementById("root")
if (root) renderWebui(root, createWebuiExtensionState(loadWebuiEnterpriseExtension))
