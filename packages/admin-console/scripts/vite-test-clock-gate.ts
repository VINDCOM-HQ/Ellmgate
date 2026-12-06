import type { Plugin } from "vite"

export const TEST_CLOCK_BUILD_DEFINE = "__ELLMGATE_TEST_CLOCK_BUILD__"

export function testClockGatePlugin(): Plugin {
  return {
    name: "ellmgate-test-clock-gate",
    config(_config, env) {
      const devServer = env.command === "serve" && env.isPreview !== true
      if (devServer) Reflect.set(globalThis, TEST_CLOCK_BUILD_DEFINE, true)
      return { define: { [TEST_CLOCK_BUILD_DEFINE]: JSON.stringify(devServer) } }
    },
  }
}
