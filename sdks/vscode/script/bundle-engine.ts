#!/usr/bin/env bun
import { $ } from "bun"
import {
  buildEngine,
  buildNetproxy,
  buildTui,
  developmentBuild,
  ENGINE_DIR,
  ENGINE_SIGNING_ID,
  executable,
  hostTarget,
  place,
  signOnMac,
} from "../../../scripts/dev-sidecars"

const CARGO_TRIPLE: Record<string, string> = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
}

export function vscodeTargetTriple(vscodeTarget: string | undefined): string {
  const requested = vscodeTarget?.trim()
  if (!requested) return hostTarget()
  const triple = CARGO_TRIPLE[requested]
  if (!triple) throw new Error(`Unsupported VS Code target for engine bundling: '${requested}'`)
  return triple
}

async function checkEdition(engine: string, triple: string): Promise<void> {
  const expected = (await $`sh ${ENGINE_DIR}/scripts/engine-edition.sh edition`.text()).trim()
  if (triple !== hostTarget()) {
    process.stdout.write(`Not running the ${triple} engine on this host; expected edition ${expected}\n`)
    return
  }
  const bundled = (await $`${engine} edition`.text()).trim()
  if (bundled !== expected) throw new Error(`The bundled engine reports edition '${bundled}', expected '${expected}'`)
  process.stdout.write(`Bundled engine edition: ${bundled}\n`)
}

async function bundle(triple: string): Promise<void> {
  const build = developmentBuild(triple)
  const engine = place(await buildEngine(build), executable("bin/ellmgate-engine", triple))
  await checkEdition(engine, triple)
  place(await buildNetproxy(build), executable("bin/ellmgate-netproxy", triple))
  place(await buildTui(build), executable("bin/ellmgate-tui", triple))
  if (!triple.endsWith("apple-darwin")) return
  await signOnMac(engine, ENGINE_SIGNING_ID)
  process.stdout.write(
    "Not bundling ellmgate-keychain-helper: a release engine only accepts the root-owned helper that the Ellmgate package installs in /Library/Application Support/ellmgate/bin\n",
  )
}

if (import.meta.main) await bundle(vscodeTargetTriple(process.env.VSCE_TARGET))
