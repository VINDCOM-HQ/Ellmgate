import { DateTime, type DurationUnit, Interval } from "luxon"
import { type Accessor, createEffect, createSignal, onCleanup } from "solid-js"

const STATUS_HOLD_MS = 2500

export function elapsedLabel(startedAt: string, endedAt: string | undefined, locale: string): string {
  const span = Interval.fromDateTimes(DateTime.fromISO(startedAt), endedAt ? DateTime.fromISO(endedAt) : DateTime.now())
  const units: DurationUnit[] = span.length("seconds") > 60 ? ["minutes", "seconds"] : ["seconds"]
  const text = span.toDuration(units).normalize().reconfigure({ locale }).toHuman({
    notation: "compact",
    unitDisplay: "narrow",
    compactDisplay: "short",
    showZeros: false,
  })
  return locale.startsWith("zh") ? text.replaceAll("、", "") : text
}

export function createTicker(compute: () => string, running: Accessor<boolean>): Accessor<string> {
  const [value, setValue] = createSignal(compute())
  createEffect(() => {
    setValue(compute())
    if (!running()) return
    const timer = setInterval(() => setValue(compute()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  return value
}

export function createSteadyText(source: Accessor<string | undefined>): Accessor<string | undefined> {
  const [shown, setShown] = createSignal(source())
  let changedAt = Date.now()
  let pending: ReturnType<typeof setTimeout> | undefined
  const commit = (next: string | undefined) => {
    setShown(next)
    changedAt = Date.now()
  }
  createEffect(() => {
    const next = source()
    if (!next || next === shown()) return
    clearTimeout(pending)
    const wait = STATUS_HOLD_MS - (Date.now() - changedAt)
    if (wait <= 0) {
      commit(next)
      return
    }
    pending = setTimeout(() => commit(source()), wait)
  })
  onCleanup(() => clearTimeout(pending))
  return shown
}

export function createCountdown(deadline: Accessor<string | undefined>): Accessor<number> {
  const [seconds, setSeconds] = createSignal(0)
  createEffect(() => {
    const target = deadline()
    if (!target) {
      setSeconds(0)
      return
    }
    const deadlineMs = Date.parse(target)
    const tick = () => setSeconds(Math.max(0, Math.round((deadlineMs - Date.now()) / 1000)))
    tick()
    const timer = setInterval(tick, 1000)
    onCleanup(() => clearInterval(timer))
  })
  return seconds
}
