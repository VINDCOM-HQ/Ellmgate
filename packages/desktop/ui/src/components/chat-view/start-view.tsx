import { Match, Switch } from "solid-js"
import { useLocale } from "@/context/locale/locale"
import { useEnterpriseBranding } from "@/context/enterprise-branding"
import { useActions } from "@/context/actions/actions"
import { EnterpriseLogo } from "@ellmgate-ai/ui/brand/logo"
import { HomeBackdrop } from "@/components/home-backdrop"
import { useComposerFolder } from "@/components/composer/composer-folder"

export function StartBackdrop() {
  return (
    <div class="relative isolate size-full overflow-hidden" aria-hidden="true">
      <HomeBackdrop />
    </div>
  )
}

const CHIP_FRAME = "flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 shadow-lift"

function FolderChip() {
  const i18n = useLocale()
  const actions = useActions()
  const folder = useComposerFolder()
  return (
    <Switch
      fallback={
        <button
          type="button"
          class="flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 type-body-sm text-muted-foreground shadow-lift transition-colors hover:border-border-strong hover:text-foreground"
          title={folder.label().path}
          onClick={() => actions.trigger("project:browse")}
        >
          <span>{i18n.t("start.folderLabel")}</span>
          <span class="font-medium text-foreground">{folder.label().name}</span>
        </button>
      }
    >
      <Match when={folder.label().resolving}>
        <div class={CHIP_FRAME} data-state="resolving" aria-busy="true">
          <span class="type-body-sm text-muted-foreground">{i18n.t("compose.folder.resolving")}</span>
        </div>
      </Match>
      <Match when={folder.label().chatOnly}>
        <div class={CHIP_FRAME}>
          <span class="type-body-sm text-muted-foreground">{i18n.t("start.chatOnly")}</span>
          <button
            type="button"
            class="type-label-sm text-link hover:underline"
            onClick={() => actions.trigger("project:browse")}
          >
            {i18n.t("start.pickFolder")}
          </button>
        </div>
      </Match>
    </Switch>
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
