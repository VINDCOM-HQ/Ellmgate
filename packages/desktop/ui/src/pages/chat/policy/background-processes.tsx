import { createSignal, For, Show } from "solid-js"
import type { BackgroundProcess } from "@ellmgate-ai/sdk"
import { plainRefusalText } from "@ellmgate-ai/sdk/refusal-text"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

export function startedTime(startedAt: string, locale: string): string {
  const instant = new Date(startedAt)
  if (Number.isNaN(instant.getTime())) return ""
  return instant.toLocaleTimeString(locale, { timeStyle: "short" })
}

export const processLabel = (process: BackgroundProcess) => plainRefusalText(process.description) ?? ""

export function BackgroundProcessList(props: {
  processes: readonly BackgroundProcess[]
  t: Translate
  locale: string
  stopping: (processId: string) => boolean
  onStop: (process: BackgroundProcess) => void
}) {
  const [open, setOpen] = createSignal(false)
  return (
    <Show when={props.processes.length > 0}>
      <section data-component="background-processes" class="mb-2 rounded-lg border border-border bg-raised">
        <button
          type="button"
          data-slot="background-toggle"
          aria-expanded={open()}
          class="flex w-full items-center gap-2 px-3 py-1.5 text-left"
          onClick={() => setOpen((value) => !value)}
        >
          <Icon name="code-lines" size="sm" class="text-muted-foreground" />
          <span class="type-label text-foreground">{props.t("background.title")}</span>
          <span data-slot="background-count" class="rounded-full bg-inset px-1.5 type-label-sm text-muted-foreground">
            {props.processes.length}
          </span>
          <span class="ml-auto flex text-muted-foreground">
            <Icon name="chevron-down" size="sm" class="transition-transform" classList={{ "rotate-180": open() }} />
          </span>
        </button>
        <Show when={open()}>
          <ul data-slot="background-list" class="grid gap-0.5 border-t border-border px-1 py-1">
            <For each={props.processes}>
              {(process) => (
                <li data-slot="background-item" class="flex items-center gap-2 rounded-md px-2 py-1">
                  <div class="grid min-w-0 flex-1">
                    <span data-slot="background-description" class="truncate type-body-sm text-foreground">
                      {processLabel(process)}
                    </span>
                    <span data-slot="background-started" class="type-body-sm text-muted-foreground">
                      {props.t("background.started", { time: startedTime(process.startedAt, props.locale) })}
                    </span>
                  </div>
                  <Button
                    look="quiet"
                    size="sm"
                    data-action="background-stop"
                    disabled={props.stopping(process.id)}
                    onClick={() => props.onStop(process)}
                  >
                    {props.t("background.stop")}
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
    </Show>
  )
}

export function StopProcessDialog(props: {
  process: BackgroundProcess
  t: Translate
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog title={props.t("background.stop.heading")} fit>
      <section data-component="stop-process-dialog" class="grid gap-4 pl-6 pr-2.5 pb-3">
        <p class="type-body text-foreground">
          {props.t("background.stop.question", { description: processLabel(props.process) })}
        </p>
        <footer class="flex justify-end gap-2">
          <Button look="quiet" size="lg" onClick={props.onCancel}>
            {props.t("shared.btn.cancel")}
          </Button>
          <Button look="filled" size="lg" onClick={props.onConfirm} data-action="confirm-stop-process">
            {props.t("background.stop.go")}
          </Button>
        </footer>
      </section>
    </Dialog>
  )
}
