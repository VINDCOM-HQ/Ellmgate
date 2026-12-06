export const TEST_BUILD_GATE_GLOBAL = "__ELLMGATE_TEST_CLOCK_BUILD__"

export function testBuildGateOpenedHere(): boolean {
  return Object.getOwnPropertyDescriptor(globalThis, TEST_BUILD_GATE_GLOBAL)?.value === true
}
