import { Match, Show, Switch, createSignal, type Component } from "solid-js"
import { TextField } from "@ellmgate-ai/ui/controls/text-field"
import { Logo } from "@ellmgate-ai/ui/brand/logo"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { useHost } from "@/context/host/host-bridge"
import { useLocale } from "@/context/locale/locale"
import { installAndRestart, runUpdateCheck } from "@/components/settings/update-check"
import { formatError } from "./error-format"
import { SUPPORT_FEEDBACK_URL } from "@/utils/support-contact"

export type { InitError } from "./error-format"

type UpdatePhase = { name: "idle" } | { name: "checking" } | { name: "ready"; version: string }

function UpdateButton() {
  const host = useHost()
  const { t } = useLocale()
  const [phase, setPhase] = createSignal<UpdatePhase>({ name: "idle" })

  const probe = async () => {
    setPhase({ name: "checking" })
    const outcome = await runUpdateCheck(host)
    const found = outcome.kind === "available" && outcome.version
    setPhase(found ? { name: "ready", version: outcome.version } : { name: "idle" })
  }

  const readyVersion = () => {
    const current = phase()
    return current.name === "ready" ? current.version : undefined
  }

  return (
    <Switch
      fallback={
        <Button size="lg" look="quiet" onClick={probe} disabled={phase().name === "checking"}>
          {t(phase().name === "checking" ? "crash.checking" : "crash.findUpdate")}
        </Button>
      }
    >
      <Match when={readyVersion()}>
        {(version) => (
          <Button size="lg" onClick={() => void installAndRestart(host)}>
            {t("crash.installVersion", { version: version() })}
          </Button>
        )}
      </Match>
    </Switch>
  )
}

function RecoveryActions() {
  const host = useHost()
  const { t } = useLocale()
  return (
    <div class="flex gap-3 items-center">
      <Button size="lg" onClick={() => void host.restart()}>
        {t("crash.restart")}
      </Button>
      <Show when={Boolean(host.checkUpdate)}>
        <UpdateButton />
      </Show>
    </div>
  )
}

function FeedbackFooter() {
  const hostBridge = useHost()
  const { t } = useLocale()
  return (
    <footer class="flex flex-col gap-2 items-center">
      <span class="flex gap-1 items-center justify-center">
        {t("crash.report.lead")}
        <button
          type="button"
          class="flex items-center gap-1 text-link"
          onClick={() => void hostBridge.openLink(SUPPORT_FEEDBACK_URL)}
        >
          <span>{t("crash.report.link")}</span>
          <Icon name="square-arrow-top-right" class="text-link" />
        </button>
      </span>
      {hostBridge.version ? (
        <p class="text-xs text-muted-foreground">{t("crash.version", { version: hostBridge.version })}</p>
      ) : null}
    </footer>
  )
}

export const ErrorPage: Component<{ error: unknown }> = (props) => {
  const { t } = useLocale()
  const host = useHost()
  const details = () => formatError(props.error, t)

  return (
    <div class="relative flex h-screen min-h-0 w-screen flex-1 flex-col items-center justify-center bg-background font-sans">
      <Show when={host.platform === "desktop" && host.os === "windows"}>
        <div
          data-tauri-drag-region=""
          data-window-chrome=""
          class="fixed inset-x-0 top-0 h-11"
          style={{ right: "var(--window-captions-width, 0px)" }}
        />
      </Show>
      <main class="flex w-2/3 max-w-3xl flex-col items-center justify-center gap-8">
        <Logo class="w-58.5 shrink-0 opacity-70" />
        <header class="flex flex-col gap-2 items-center text-center">
          <h1 class="type-title text-foreground">{t("crash.heading")}</h1>
          <p class="type-body-sm text-muted-foreground">{t("crash.body")}</p>
        </header>
        <TextField
          value={details()}
          readOnly
          copyable
          multiline
          class="no-scrollbar max-h-96 w-full font-mono text-xs"
          label={t("crash.details")}
          hideLabel
        />
        <RecoveryActions />
        <FeedbackFooter />
      </main>
    </div>
  )
}
