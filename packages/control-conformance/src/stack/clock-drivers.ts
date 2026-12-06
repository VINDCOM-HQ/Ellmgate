import { engineClockFile, writeClockOffset } from "../engine/launch"
import { consoleClockFile, gatewayClockFile, gatewayHasTestClock } from "./launch"
import { type ClockDriver, type ClockStore, pendingDriver } from "./clock"
import { conformanceFeatures, TEST_CLOCK_FEATURE } from "./features"
import { saveState } from "./state"
import type { Cell, Stack } from "./stack"

export function engineHasTestClock(cell: Cell): boolean {
  return conformanceFeatures(cell.engineManifestPath, cell.engine.features, cell.engine.package).includes(
    TEST_CLOCK_FEATURE,
  )
}

export function engineClockDriver(stack: Pick<Stack, "dir" | "engines">, cell: Cell): ClockDriver {
  if (!engineHasTestClock(cell))
    return pendingDriver("engine", `the ${cell.id} engine crate declares no ${TEST_CLOCK_FEATURE} feature`)
  return {
    part: "engine",
    missing: null,
    apply: async (offsetMs) => {
      for (const cellId of stack.engines.keys()) writeClockOffset(engineClockFile(stack.dir, cellId), offsetMs)
    },
  }
}

export function gatewayClockDriver(stack: Pick<Stack, "dir">, cell: Cell): ClockDriver {
  if (!gatewayHasTestClock(cell))
    return pendingDriver("gateway", `the ${cell.id} gateway crate declares no ${TEST_CLOCK_FEATURE} feature`)
  return {
    part: "gateway",
    missing: null,
    apply: async (offsetMs) => writeClockOffset(gatewayClockFile(stack.dir), offsetMs),
  }
}

export function consoleClockDriver(stack: Pick<Stack, "dir">): ClockDriver {
  return {
    part: "console",
    missing: null,
    apply: async (offsetMs) => writeClockOffset(consoleClockFile(stack.dir), offsetMs),
  }
}

export function clockDrivers(stack: Pick<Stack, "dir" | "engines">, cell: Cell): ClockDriver[] {
  return [consoleClockDriver(stack), gatewayClockDriver(stack, cell), engineClockDriver(stack, cell)]
}

export function clockStore(stack: Stack): ClockStore {
  return {
    offsetMs: () => stack.state.clockOffsetMs,
    save: (offsetMs: number) => {
      stack.state = { ...stack.state, clockOffsetMs: offsetMs }
      saveState(stack.dir, stack.state)
    },
  }
}
