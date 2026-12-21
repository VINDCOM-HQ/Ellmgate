import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import type { TerminalCommand } from "@ellmgate-ai/ui/chat/turn"
import type { Terminal } from "@xterm/xterm"
import type { FitAddon } from "@xterm/addon-fit"
import { type ProjectTerminalEvent, useHost } from "@/context/host/host-bridge"
import { useLocale } from "@/context/locale/locale"
import { useLinkOpener } from "@/hooks/use-link-opener"
import "@xterm/xterm/css/xterm.css"

type Phase = "idle" | "starting" | "ready" | "exited" | "disconnected" | "restricted" | "failed"

function isRestricted(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "terminal_restricted"
}

export function InteractiveTerminal(props: {
  directory: string
  visible: boolean
  command?: TerminalCommand
  onFinished?: () => void
}) {
  const { t } = useLocale()
  const host = useHost()
  const shell = host.projectTerminal
  const openLink = useLinkOpener()
  const [phase, setPhase] = createSignal<Phase>("idle")
  const [exitCode, setExitCode] = createSignal<number>()
  const active = () => phase() === "ready"
  const notices = {
    exited: "sessionWorkspace.terminalExited",
    disconnected: "sessionWorkspace.terminalDisconnected",
    restricted: "sessionWorkspace.terminalRestricted",
    failed: "sessionWorkspace.terminalError",
  } as const
  const notice = () => {
    const current = phase()
    return current in notices ? notices[current as keyof typeof notices] : undefined
  }

  let surface!: HTMLDivElement
  let renderer: Terminal | undefined
  let fit: FitAddon | undefined
  let id: string | undefined
  let generation = 0
  let dimensions = ""
  let writes = Promise.resolve()
  let frame = 0

  const disconnect = (next: Phase) => {
    generation++
    const terminal = id
    id = undefined
    if (renderer) renderer.options.disableStdin = true
    if (terminal) void shell?.close(terminal).catch(() => {})
    setPhase(next)
    if (next !== "idle") props.onFinished?.()
  }

  const resize = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (!renderer || !fit || !props.visible || !surface.clientWidth || !surface.clientHeight) return
      fit.fit()
      const key = `${renderer.rows}:${renderer.cols}`
      if (!shell || !id || dimensions === key) return
      dimensions = key
      const terminal = id
      void shell.resize(terminal, renderer.rows, renderer.cols).catch(() => {
        if (id === terminal) dimensions = ""
      })
    })
  }

  const theme = () => {
    const style = getComputedStyle(surface)
    return {
      background: style.backgroundColor,
      foreground: style.color,
      cursor: style.color,
      selectionBackground: style.getPropertyValue("--selected").trim(),
    }
  }

  const send = (data: string) => {
    const terminal = id
    if (!shell || !terminal || !active()) return
    writes = writes.then(async () => {
      for (const chunk of data.matchAll(/.{1,8192}/gsu)) {
        if (id !== terminal) return
        await shell.write(terminal, chunk[0])
      }
    }).catch((error: unknown) => {
      if (id === terminal) disconnect(isRestricted(error) ? "restricted" : "disconnected")
    })
  }

  const start = async () => {
    if (!shell || phase() === "starting" || active()) return
    const ticket = ++generation
    const directory = props.directory
    setExitCode(undefined)
    setPhase("starting")

    try {
      if (!renderer) {
        const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")])
        if (ticket !== generation) return
        renderer = new Terminal({
          theme: theme(),
          fontFamily: getComputedStyle(surface).fontFamily,
          fontSize: 13,
          lineHeight: 1.15,
          scrollback: 1000,
          disableStdin: true,
          cursorBlink: false,
          screenReaderMode: true,
          linkHandler: { activate: (_event, uri) => openLink(uri) },
        })
        fit = new FitAddon()
        renderer.loadAddon(fit)
        renderer.open(surface)
        renderer.textarea?.setAttribute("aria-label", t("sessionWorkspace.terminalShell"))
        renderer.onData(send)
      } else {
        renderer.reset()
      }

      dimensions = ""
      const startup: ProjectTerminalEvent[] = []
      let attached = false
      const receive = (event: ProjectTerminalEvent) => {
        if (ticket !== generation) return
        switch (event.type) {
          case "data": renderer?.write(Uint8Array.from(event.bytes)); break
          case "exit": setExitCode(event.code); disconnect("exited"); break
          case "restricted": disconnect("restricted"); break
          case "closed": disconnect("disconnected"); break
        }
      }
      const terminal = await shell.open(directory, (event) => {
        if (ticket !== generation) return
        if (attached) receive(event)
        else startup.push(event)
      }, props.command)
      if (ticket !== generation) {
        void shell.close(terminal).catch(() => {})
        return
      }
      id = terminal
      renderer.options.disableStdin = false
      setPhase("ready")
      attached = true
      for (const event of startup) receive(event)
      if (!active()) return
      resize()
      if (props.visible) renderer.focus()
    } catch (error) {
      if (ticket === generation) disconnect(isRestricted(error) ? "restricted" : "failed")
    }
  }

  createEffect(() => {
    if (props.visible) resize()
  })

  onMount(() => {
    if (props.command) void start()
    const observer = new ResizeObserver(resize)
    observer.observe(surface)
    const appearance = new MutationObserver(() => {
      if (renderer) {
        renderer.options.theme = theme()
        renderer.options.fontFamily = getComputedStyle(surface).fontFamily
      }
      resize()
    })
    appearance.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-palette", "data-theme", "data-color-scheme", "class", "style"],
    })
    onCleanup(() => {
      observer.disconnect()
      appearance.disconnect()
    })
  })

  onCleanup(() => {
    disconnect("idle")
    renderer?.dispose()
    cancelAnimationFrame(frame)
  })

  return (
    <div class="relative flex min-h-0 flex-1 flex-col bg-background">
      <Show when={phase() !== "idle"}>
        <div class="flex shrink-0 items-center justify-between gap-3 px-3 pb-1 pt-2 text-muted-foreground">
          <span class="type-label-sm" role="status">
            {props.command && phase() === "exited" && exitCode() !== undefined
              ? t("sessionWorkspace.terminalCommandExit", { code: exitCode()! })
              : notice() ? t(notice()!) : t(props.command ? "sessionWorkspace.terminalCommand" : "sessionWorkspace.terminalShell")}
          </span>
          <Show when={active()} fallback={
            <Show when={!props.command && phase() !== "starting"}>
              <Button type="button" look="quiet" size="sm" onClick={() => void start()}>
                {t("sessionWorkspace.terminalStart")}
              </Button>
            </Show>
          }>
            <Button type="button" look="quiet" size="sm" onClick={() => disconnect("exited")}>
              {t("sessionWorkspace.terminalStop")}
            </Button>
          </Show>
        </div>
      </Show>
      <div class="relative flex min-h-0 flex-1 flex-col p-3">
        <div ref={surface} class="min-h-0 flex-1 bg-background font-mono text-foreground" data-slot="project-terminal" />
        <Show when={phase() === "idle" || phase() === "starting"}>
          <div class="absolute inset-0 flex items-center justify-center bg-background/95">
            <Show when={shell} fallback={<p class="p-5 text-center type-body-sm text-muted-foreground">{t("sessionWorkspace.terminalUnavailable")}</p>}>
              <Show when={!props.command} fallback={<span role="status" class="type-label-sm text-muted-foreground">{t("sessionWorkspace.terminalStarting")}</span>}>
                <Button look="outlined" size="sm" disabled={phase() === "starting"} onClick={() => void start()}>
                  {t(phase() === "starting" ? "sessionWorkspace.terminalStarting" : "sessionWorkspace.terminalStart")}
                </Button>
              </Show>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}
