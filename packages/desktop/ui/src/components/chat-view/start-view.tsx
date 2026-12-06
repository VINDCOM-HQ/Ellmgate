import { Show } from "solid-js"
import { useLocale } from "@/context/locale/locale"
import { useEnterpriseBranding } from "@/context/enterprise-branding"
import { useConversations } from "@/context/conversation/conversation-store"
import { useActions } from "@/context/actions/actions"
import { EnterpriseLogo } from "@ellmgate-ai/ui/brand/logo"
import { HomeBackdrop } from "@/components/home-backdrop"

function normalizePath(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, "") : value
}

function useWorkingFolder() {
  const chats = useConversations()
  const directory = () => normalizePath(chats.data.path.workspacePath ?? "")
  const chatOnly = () => {
    const dir = directory()
    const home = normalizePath(chats.data.path.homePath ?? "")
    return dir === "" || dir === "/" || dir === home
  }
  const name = () => directory().split("/").filter(Boolean).pop() ?? directory()
  return { directory, chatOnly, name }
}

export function StartBackdrop() {
  return (
    <div class="relative isolate size-full overflow-hidden" aria-hidden="true">
      <HomeBackdrop />
    </div>
  )
}

function FolderChip() {
  const i18n = useLocale()
  const actions = useActions()
  const folder = useWorkingFolder()
  return (
    <Show
      when={folder.chatOnly()}
      fallback={
        <button
          type="button"
          class="flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 type-body-sm text-muted-foreground shadow-lift transition-colors hover:border-border-strong hover:text-foreground"
          title={folder.directory()}
          onClick={() => actions.trigger("project:browse")}
        >
          <span>{i18n.t("start.folderLabel")}</span>
          <span class="font-medium text-foreground">{folder.name()}</span>
        </button>
      }
    >
      <div class="flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 shadow-lift">
        <span class="type-body-sm text-muted-foreground">{i18n.t("start.chatOnly")}</span>
        <button
          type="button"
          class="type-label-sm text-link hover:underline"
          onClick={() => actions.trigger("project:browse")}
        >
          {i18n.t("start.pickFolder")}
        </button>
      </div>
    </Show>
  )
}

export function StartHero() {
  const i18n = useLocale()
  const branding = useEnterpriseBranding()
  return (
    <div class="mb-6 flex flex-col items-center gap-5 px-2 text-center" data-component="start-hero">
      <div class="flex items-center justify-center gap-3">
        <EnterpriseLogo
          logoUrl={branding?.branding()?.logoLight}
          fallback={<img src="/logo-mark-eg.svg" alt="" class="size-11" draggable={false} />}
          class="max-h-11"
        />
        <h1
          class="text-balance text-[1.75rem] font-medium leading-tight tracking-tight text-foreground"
          style={{ "font-family": "var(--type-display)" }}
        >
          {i18n.t("start.hero")}
        </h1>
      </div>
      <FolderChip />
    </div>
  )
}
