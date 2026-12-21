import { createMemo, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { useParams } from "@solidjs/router"
import { useWorkbench } from "@/context/workbench/workbench"
import { useActions } from "@/context/actions/actions"
import { useLocale } from "@/context/locale/locale"
import { useConversations } from "@/context/conversation/conversation-store"
import { tryDecodeBase64 } from "@/utils/safe-base64"
import { projectLabel } from "./project-label"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Shortcut } from "@ellmgate-ai/ui/display/shortcut"
import { StatusMenu } from "../status/status-menu"
import { DialogShareSession, sessionExportsEnabled } from "../session-export"

const TITLEBAR_CENTER = "ellmgate-titlebar-center"
const TITLEBAR_RIGHT = "ellmgate-titlebar-right"

function TitlebarSlot(props: { id: string; when?: boolean; children: JSX.Element }) {
  const target = document.getElementById(props.id)
  return (
    <Show when={(props.when ?? true) && target}>{(mount) => <Portal mount={mount()}>{props.children}</Portal>}</Show>
  )
}

function ProjectSearchLauncher(props: { project: string }) {
  const actions = useActions()
  const shortcut = createMemo(() => actions.keybind("files:find"))
  const openSearch = () => actions.trigger("files:find")
  const { t } = useLocale()

  return (
    <button
      type="button"
      class="flex h-7 w-8 justify-center md:h-auto md:w-[320px] max-w-full min-w-0 items-center gap-2 rounded-md border border-border bg-raised p-1 md:justify-between md:pl-1.5 cursor-default transition-colors hover:bg-raised-hover focus-visible:bg-raised-hover active:bg-raised-active"
      aria-label={t("header.search", { project: props.project })}
      onClick={openSearch}
    >
      <span class="flex min-w-0 items-center gap-2 md:flex-1">
        <Icon name="magnifying-glass" size="md" class="shrink-0 text-muted-foreground" />
        <span class="hidden md:flex h-4.5 flex-1 min-w-0 items-center truncate type-body text-muted-foreground">
          {t("header.search", { project: props.project })}
        </span>
      </span>
      <Show when={shortcut()}>{(keys) => <Shortcut class="hidden shrink-0 md:inline-flex">{keys()}</Shortcut>}</Show>
    </button>
  )
}

export function ChatHeader(props: { workspace?: JSX.Element }): JSX.Element {
  const params = useParams()
  const directory = createMemo(() => tryDecodeBase64(params.dir) ?? "")
  const bench = useWorkbench()
  const project = createMemo(() => projectLabel(directory(), bench.projects.list()))
  const chats = useConversations()
  const { t } = useLocale()
  const dialog = useModalStack()
  const session = createMemo(() => chats.data.session.find((item) => item.id === params.id))
  const canShare = createMemo(() => !!session() && sessionExportsEnabled(chats.data.config))

  const share = () => {
    const current = session()
    if (current) dialog.open(() => <DialogShareSession sessionId={current.id} directory={directory()} />)
  }

  return (
    <>
      <TitlebarSlot id={TITLEBAR_CENTER}>
        <ProjectSearchLauncher project={project()} />
      </TitlebarSlot>
      <TitlebarSlot id={TITLEBAR_RIGHT}>
        <div class="flex items-center gap-1 md:gap-2">
          {props.workspace}
          <StatusMenu />
          <Show when={canShare()}>
            <Button
              look="outlined"
              class="h-[24px] rounded-sm px-3"
              aria-label={t("run.share.session")}
              onClick={share}
            >
              {t("sharing.share.action")}
            </Button>
          </Show>
        </div>
      </TitlebarSlot>
    </>
  )
}
