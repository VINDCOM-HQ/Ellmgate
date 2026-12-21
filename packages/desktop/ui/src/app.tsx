import "@/app-styles.css"
import { ErrorBoundary, Show, Suspense, lazy, type Component, type JSX, type ParentProps } from "solid-js"
import { Navigate, Route, Router, type RouteSectionProps } from "@solidjs/router"
import { MetaProvider } from "@solidjs/meta"
import { Toast } from "@ellmgate-ai/ui/feedback/toast"
import { Font } from "@ellmgate-ai/ui/brand/font"
import { MarkdownParserProvider } from "@ellmgate-ai/ui/providers/markdown-parser"
import { CodeViewProvider, DiffViewProvider } from "@ellmgate-ai/ui/providers/renderers"
import { ModalStackProvider } from "@ellmgate-ai/ui/providers/modal-stack"
import { KitStringsProvider } from "@ellmgate-ai/ui/providers/kit-strings"
import { Diff } from "@ellmgate-ai/ui/files/diff"
import { Code } from "@ellmgate-ai/ui/files/code"
import { ThemeProvider } from "@ellmgate-ai/ui/theme"
import { WorkspaceStoreProvider } from "@/context/workspace/workspace-store"
import { WorkbenchProvider } from "@/context/workbench/workbench"
import { EngineClientProvider } from "@/context/engine/engine-client"
import { EngineConnectionProvider, useEngineConnection } from "@/context/engine/engine-connection"
import { RecoveryNoticeAnnouncer } from "@/context/recovery-notice-announcer"
import { PreferencesProvider } from "@/context/preferences/preferences"
import { ComposerDraftProvider } from "@/context/composer/composer-draft"
import { VoiceProvider } from "@/context/voice"
import { FileStoreProvider } from "@/context/files/file-store"
import { ReviewNotesProvider } from "@/context/review/review-notes"
import { AlertsProvider } from "@/context/alerts/alerts"
import { ModelCatalogProvider } from "@/context/models/model-catalog"
import { ActionsProvider } from "@/context/actions/actions"
import { LocaleProvider, useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { EnterpriseBrandingProvider } from "@/context/enterprise-branding"
import Layout from "@/pages/shell"
import { useUpdatePoller } from "@/pages/shell/update-poller"
import DirectoryLayout from "@/pages/project-scope"
import { ErrorPage } from "@/pages/crash-screen"
import { pickServerUrl, readServerUrlEnv } from "@/app-server-url"

declare global {
  interface Window {
    __ELLMGATE__?: { updaterEnabled?: boolean; serverPassword?: string; deepLinks?: string[] }
    __ELLMGATE_ENTERPRISE__?: { adminConsoleUrl?: string; brandingEnabled?: boolean }
  }
}

const HomePage = lazy(() => import("@/pages/landing"))
const SessionPage = lazy(() => import("@/pages/chat"))

const Placeholder = () => <div class="size-full" />

const ToSession = () => <Navigate href="session" />

const showError = (error: unknown) => <ErrorPage error={error} />

const deferred = (Page: Component) => () => (
  <Suspense fallback={<Placeholder />}>
    <Page />
  </Suspense>
)

function LocaleBridge(props: ParentProps) {
  const { locale, t } = useLocale()
  return <KitStringsProvider strings={{ locale, t }}>{props.children}</KitStringsProvider>
}

function HostMarkdown(props: ParentProps) {
  const { parseMarkdown } = useHost()
  return <MarkdownParserProvider hostRenderer={parseMarkdown}>{props.children}</MarkdownParserProvider>
}

function RenderingProviders(props: ParentProps) {
  return (
    <HostMarkdown>
      <CodeViewProvider view={Code}>
        <DiffViewProvider view={Diff}>{props.children}</DiffViewProvider>
      </CodeViewProvider>
    </HostMarkdown>
  )
}

function UpdateCheck() {
  useUpdatePoller({ hostBridge: useHost(), i18n: useLocale() })
  return null
}

export const AppBaseProviders = (props: ParentProps) => {
  return (
    <MetaProvider>
      <Font />
      <ThemeProvider>
        <LocaleProvider>
          <LocaleBridge>
            <Toast.Region />
            <UpdateCheck />
            <ErrorBoundary fallback={showError}>
              <ModalStackProvider>
                <PreferencesProvider>
                  <RenderingProviders>{props.children}</RenderingProviders>
                </PreferencesProvider>
              </ModalStackProvider>
            </ErrorBoundary>
          </LocaleBridge>
        </LocaleProvider>
      </ThemeProvider>
    </MetaProvider>
  )
}

function RemountOnEngineChange(props: ParentProps) {
  const connection = useEngineConnection()
  return (
    <Show when={connection.url} keyed>
      {props.children}
    </Show>
  )
}

function EngineLayer(props: ParentProps<{ url: string }>) {
  return (
    <EngineConnectionProvider defaultUrl={props.url}>
      <RemountOnEngineChange>
        <EngineClientProvider>
          <RecoveryNoticeAnnouncer>{props.children}</RecoveryNoticeAnnouncer>
        </EngineClientProvider>
      </RemountOnEngineChange>
    </EngineConnectionProvider>
  )
}

function EnterpriseLayer(props: ParentProps) {
  return <EnterpriseBrandingProvider>{props.children}</EnterpriseBrandingProvider>
}

function WorkbenchLayer(props: ParentProps) {
  return (
    <ActionsProvider>
      <WorkbenchProvider>
        <ModelCatalogProvider>
          <AlertsProvider>{props.children}</AlertsProvider>
        </ModelCatalogProvider>
      </WorkbenchProvider>
    </ActionsProvider>
  )
}

function ChatLayer(props: ParentProps) {
  return (
    <FileStoreProvider>
      <ReviewNotesProvider>
        <ComposerDraftProvider>
          <VoiceProvider>{props.children}</VoiceProvider>
        </ComposerDraftProvider>
      </ReviewNotesProvider>
    </FileStoreProvider>
  )
}

function ChatRoute(props: RouteSectionProps) {
  return (
    <Show when={props.params.id ?? "new"}>
      <ChatLayer>
        <Suspense fallback={<Placeholder />}>
          <SessionPage />
        </Suspense>
      </ChatLayer>
    </Show>
  )
}

export function AppInterface(props: { defaultUrl?: string; children?: JSX.Element }) {
  const serverUrl = () =>
    pickServerUrl({
      requested: props.defaultUrl,
      origin: window.location.origin,
      env: readServerUrlEnv(),
    })

  return (
    <EngineLayer url={serverUrl()}>
      <EnterpriseLayer>
        <WorkspaceStoreProvider>
          <Router
            root={(routerProps) => (
              <WorkbenchLayer>
                <Layout>
                  {props.children}
                  {routerProps.children}
                </Layout>
              </WorkbenchLayer>
            )}
          >
            <Route path="/" component={deferred(HomePage)} />
            <Route path="/:dir" component={DirectoryLayout}>
              <Route path="/" component={ToSession} />
              <Route path="/session/:id?" component={ChatRoute} />
            </Route>
          </Router>
        </WorkspaceStoreProvider>
      </EnterpriseLayer>
    </EngineLayer>
  )
}
