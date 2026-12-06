import { createSignal, type Accessor } from "solid-js"
import { scenarios, type DemoAttachment, type DemoRuntime, type DemoTurn } from "@/data/product-demo-scenarios"
import type { Phase, StageProps } from "./shared"

const PACE = {
  opening: 1400,
  resume: 450,
  keystroke: 26,
  beforeSend: 360,
  afterFirstSend: 720,
  afterSend: 420,
  beforeReply: 640,
  beforeStep: 520,
  afterReply: 780,
  afterStep: 520,
  holdPolicy: 2600,
  beforeLoop: 5200,
} as const

type UserTurn = Extract<DemoTurn, { kind: "user" }>

export function tokenDelta(turn: DemoTurn): number {
  if (turn.kind === "assistant") return 900 + turn.text.length * 4
  if (turn.kind === "tool") return 240
  if (turn.kind === "user") return 1200 + turn.text.length * 2
  return 0
}

function afterTurn(turn: DemoTurn): number {
  if (turn.kind === "assistant") return PACE.afterReply
  if (turn.kind === "policy") return PACE.holdPolicy
  return PACE.afterStep
}

function tokensFor(turns: readonly DemoTurn[]): number {
  return turns.reduce((total, turn) => total + tokenDelta(turn), 0)
}

export function turnsThrough(runtime: DemoRuntime, count: number): readonly DemoTurn[] {
  return scenarios.slice(0, count).flatMap((scenario) => scenario.turns[runtime])
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"))
      return
    }
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        reject(new DOMException("Aborted", "AbortError"))
      },
      { once: true },
    )
  })
}

export interface DemoPlayback {
  readonly stage: Accessor<StageProps>
  readonly scenarioIndex: Accessor<number>
  readonly play: (index: number) => void
  readonly stop: () => void
}

export function createDemoPlayback(options: {
  runtime: Accessor<DemoRuntime>
  reducedMotion: Accessor<boolean>
}): DemoPlayback {
  const [events, setEvents] = createSignal<readonly DemoTurn[]>([])
  const [typing, setTyping] = createSignal("")
  const [typingAttachment, setTypingAttachment] = createSignal<DemoAttachment | null>(null)
  const [isTyping, setIsTyping] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [tokens, setTokens] = createSignal(0)
  const [phase, setPhase] = createSignal<Phase>("home")
  const [scenarioIndex, setScenarioIndex] = createSignal(0)
  const [controller, setController] = createSignal<AbortController | null>(null)

  function show(turns: readonly DemoTurn[]) {
    setEvents(turns)
    setTokens(tokensFor(turns))
    setPhase(turns.length > 0 ? "session" : "home")
    setTyping("")
    setTypingAttachment(null)
    setIsTyping(false)
    setBusy(false)
  }

  function append(turn: DemoTurn) {
    setEvents((previous) => [...previous, turn])
    setTokens((total) => total + tokenDelta(turn))
  }

  async function typeUserTurn(turn: UserTurn, signal: AbortSignal): Promise<void> {
    setIsTyping(true)
    setTypingAttachment(turn.attachment ?? null)
    for (const end of Array.from({ length: turn.text.length + 1 }, (_, index) => index)) {
      setTyping(turn.text.slice(0, end))
      await sleep(PACE.keystroke, signal)
    }
    await sleep(PACE.beforeSend, signal)
    const opening = phase() === "home"
    append(turn)
    setTyping("")
    setTypingAttachment(null)
    setIsTyping(false)
    setBusy(true)
    setPhase("session")
    await sleep(opening ? PACE.afterFirstSend : PACE.afterSend, signal)
  }

  async function playTurn(turn: DemoTurn, signal: AbortSignal): Promise<void> {
    if (turn.kind === "user") {
      await typeUserTurn(turn, signal)
      return
    }
    await sleep(turn.kind === "assistant" ? PACE.beforeReply : PACE.beforeStep, signal)
    append(turn)
    if (turn.kind !== "tool") setBusy(false)
    await sleep(afterTurn(turn), signal)
  }

  async function playScenario(index: number, signal: AbortSignal): Promise<void> {
    setScenarioIndex(index)
    for (const turn of scenarios[index]?.turns[options.runtime()] ?? []) {
      await playTurn(turn, signal)
    }
  }

  async function playFrom(start: number, signal: AbortSignal): Promise<void> {
    setScenarioIndex(start)
    show(turnsThrough(options.runtime(), start))
    await sleep(start === 0 ? PACE.opening : PACE.resume, signal)
    for (const index of scenarios.keys()) {
      if (index >= start) await playScenario(index, signal)
    }
    await sleep(PACE.beforeLoop, signal)
  }

  async function loop(start: number, signal: AbortSignal): Promise<void> {
    await playFrom(start, signal)
    while (!signal.aborted) {
      await playFrom(0, signal)
    }
  }

  function stop() {
    controller()?.abort()
    setController(null)
  }

  function play(index: number) {
    stop()
    const bounded = Math.max(0, Math.min(scenarios.length - 1, index))
    if (options.reducedMotion()) {
      setScenarioIndex(bounded)
      show(turnsThrough(options.runtime(), bounded + 1))
      return
    }
    const next = new AbortController()
    setController(next)
    loop(bounded, next.signal).catch(() => undefined)
  }

  const stage = (): StageProps => ({
    events: events(),
    typing: typing(),
    typingAttachment: typingAttachment(),
    isTyping: isTyping(),
    busy: busy(),
    tokens: tokens(),
    phase: phase(),
  })

  return { stage, scenarioIndex, play, stop }
}
