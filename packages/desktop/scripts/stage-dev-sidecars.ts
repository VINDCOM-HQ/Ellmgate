import {
  buildEngine,
  buildNetproxy,
  buildSandbox,
  buildTui,
  copyBesideDebugApp,
  ENGINE_SIGNING_ID,
  ensureKeychainHelper,
  signOnMac,
} from "./sidecar/builders"
import { debugAppDir, DEFAULT_TARGET, isAppleTarget, shippedTarget } from "./sidecar/targets"

async function stageAppleDebugCopies(target: string, engine: string, netproxy: string): Promise<void> {
  const helper = await ensureKeychainHelper()
  await copyBesideDebugApp(debugAppDir(Bun.env.CARGO_TARGET_DIR, target), {
    "ellmgate-engine": engine,
    "ellmgate-netproxy": netproxy,
    "ellmgate-keychain-helper": helper,
  })
}

async function stageDevSidecars(target: string): Promise<void> {
  const engine = await buildEngine(target)
  if (isAppleTarget(target)) await signOnMac(engine, ENGINE_SIGNING_ID)
  await buildTui(target)
  const netproxy = await buildNetproxy(target)
  await buildSandbox(target)
  if (isAppleTarget(target)) await stageAppleDebugCopies(target, engine, netproxy)
}

await stageDevSidecars(shippedTarget(Bun.env.TAURI_ENV_TARGET_TRIPLE ?? DEFAULT_TARGET))
