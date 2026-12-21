import { createEffect, createMemo, createSignal, Match, Show, Switch } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { EnterpriseLogo } from "@ellmgate-ai/ui/brand/logo"
import { HomeBackdrop } from "@/components/home-backdrop"
import { useEnterpriseBranding } from "@/context/enterprise-branding"
import { useEnterpriseConfig } from "@/context/enterprise-config"
import { useWorkbench } from "@/context/workbench/workbench"
import { useNavigate } from "@solidjs/router"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { useEngineConnection } from "@/context/engine/engine-connection"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useLocale } from "@/context/locale/locale"

export default function Home() {
  const workspaceStore = useWorkspaceStore()
  const bench = useWorkbench()
  const branding = useEnterpriseBranding()
  const enterprise = useEnterpriseConfig()
  const navigate = useNavigate()
  const connection = useEngineConnection()
  const i18n = useLocale()

  const [autoOpened, setAutoOpened] = createSignal(false)
  createEffect(() => {
    if (autoOpened()) return
    if (connection.healthy() !== true) return
    if (!workspaceStore.data.ready) return
    const home = workspaceStore.data.path.homePath
    if (!home) return

    if (workspaceStore.data.project.length > 0) return

    setAutoOpened(true)
    bench.projects.open(home)
    connection.projects.touch(home)
    navigate(`/${toBase64Url(home)}/session`)
  })

  function startNewChat() {
    const home = workspaceStore.data.path.homePath
    if (!home) return
    bench.projects.open(home)
    connection.projects.touch(home)
    navigate(`/${toBase64Url(home)}/session`)
  }

  const welcomeMessage = createMemo(() => {
    const user = enterprise?.state.user
    if (user?.displayName) {
      return i18n.t("welcome.greetingName", { name: user.displayName })
    }
    return i18n.t("welcome.greeting")
  })

  const appName = createMemo(() => {
    return branding?.branding()?.appName ?? i18n.t("welcome.tagline")
  })

  const orgName = createMemo(() => {
    const name = branding?.branding()?.orgName
    return name || null
  })

  return (
    <div class="view-enter relative isolate size-full overflow-hidden">
      <HomeBackdrop />
      <div class="relative z-[1] mx-auto mt-40 w-full max-w-lg px-4 flex flex-col items-center">
        <EnterpriseLogo
          logoUrl={branding?.branding()?.logoLight}
          fallback={<img src="/logo-mark-eg.svg" alt="" class="-my-7 h-32 w-32" draggable={false} />}
          class="max-h-16"
        />

        <div class="mt-6 text-center">
          <h1 class="type-title text-foreground">{welcomeMessage()}</h1>
          <p class="mt-1 type-body text-muted-foreground">{appName()}</p>
          <Show when={orgName()}>
            <p class="mt-0.5 type-body-sm text-muted-foreground">{orgName()}</p>
          </Show>
        </div>

        <Switch>
          <Match when={connection.healthy() === undefined}>
            <div class="mt-10 flex flex-col items-center gap-3">
              <div class="size-3 rounded-full bg-border animate-pulse" />
              <p class="type-body text-muted-foreground">{i18n.t("welcome.connecting")}</p>
            </div>
          </Match>

          <Match when={connection.healthy() === false}>
            <div class="mt-10 flex flex-col items-center gap-4">
              <div class="flex items-center gap-2">
                <div class="size-2 rounded-full bg-destructive" />
                <span class="type-label text-foreground">{i18n.t("welcome.offline.title")}</span>
              </div>
              <p class="type-body-sm text-muted-foreground text-center max-w-sm">{i18n.t("welcome.offline.body")}</p>
              <Button
                size="lg"
                onClick={() => {
                  connection.retry()
                }}
              >
                {i18n.t("welcome.offline.retry")}
              </Button>
            </div>
          </Match>

          <Match when={connection.healthy() === true}>
            <div class="mt-10 flex flex-col items-center gap-4">
              <Button size="lg" class="px-6" onClick={startNewChat}>
                <Icon name="plus-small" />
                {i18n.t("welcome.start")}
              </Button>
            </div>
          </Match>
        </Switch>
      </div>
    </div>
  )
}
