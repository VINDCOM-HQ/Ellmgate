#!/usr/bin/env bun

import { $ } from "bun"
import path from "node:path"
import { loadReleaseContext, readManifestList, REPO_ROOT } from "@ellmgate-ai/script"
import { releasedManifestPaths, rewriteLockfileWorkspaceVersions, rewriteManifestVersion } from "./publish-manifests.ts"

const root = REPO_ROOT
const release = await loadReleaseContext()
const released = releasedManifestPaths(await readManifestList(root))

process.stdout.write(`=== publishing ${release.tag} ===\n\n`)

await $`bun install --frozen-lockfile --ignore-scripts`.cwd(root)

for (const relative of released) {
  const file = path.join(root, relative)
  if (!(await Bun.file(file).exists())) {
    process.stdout.write(`skipped (not in this tree): ${relative}\n`)
    continue
  }
  await Bun.write(file, rewriteManifestVersion(await Bun.file(file).text(), release.version))
  process.stdout.write(`updated: ${relative}\n`)
}

const lockfile = path.join(root, "bun.lock")
await Bun.write(lockfile, rewriteLockfileWorkspaceVersions(await Bun.file(lockfile).text(), release.version, released))
await $`bun install --frozen-lockfile --ignore-scripts`.cwd(root)

if (release.publish) {
  await $`git commit -am ${`release: ${release.tag}`}`.cwd(root)
  await $`git tag ${release.tag}`.cwd(root)
  await $`git fetch origin`.cwd(root)

  const hasDev = await $`git branch -r`
    .cwd(root)
    .text()
    .then((out) => out.includes("origin/dev"))
  if (hasDev) {
    await $`git cherry-pick HEAD..origin/dev`.cwd(root).nothrow()
  }

  await $`git push origin HEAD ${`refs/tags/${release.tag}`}`.cwd(root)
  await Bun.sleep(5_000)
  await $`gh release edit ${release.tag} --draft=false`.cwd(root)
}
