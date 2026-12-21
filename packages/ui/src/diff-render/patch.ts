import { contentHash } from "@ellmgate-ai/util/content-hash"
import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs"

export function parsedFilePatch(name: string, patch: string): FileDiffMetadata | undefined {
  const firstHunk = patch.search(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m)
  if (firstHunk < 0) return undefined
  const text = "diff --git a/file b/file\n--- a/file\n+++ b/file\n" + patch.slice(firstHunk)
  const file = parsePatchFiles(text, contentHash(name + "\n" + text))[0]?.files[0]
  if (!file?.hunks.length) return undefined
  return { ...file, name }
}
