import { expect, test } from "bun:test"
import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { createScratchDir, removeScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { RotatingLogFile } from "./rotating-log-file"

test("rotates bounded files and retains only the configured number", async () => {
  const scratch = await createScratchDir("ellmgate-log-test")
  const directory = join(scratch.path, "logs")
  try {
    const file = new RotatingLogFile(join(directory, "test.log"), 12, 2)
    await file.write(["first-line\n", "second-one\n", "third-line\n", "fourth-one\n"])
    expect((await readdir(directory)).sort()).toEqual(["test.log", "test.log.1", "test.log.2"])
    expect(await readFile(join(directory, "test.log"), "utf8")).toBe("fourth-one\n")
    expect(await readFile(join(directory, "test.log.2"), "utf8")).toBe("second-one\n")
  } finally {
    await removeScratchDir(scratch)
  }
})
