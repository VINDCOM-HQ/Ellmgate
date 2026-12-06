import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import {
  FIXTURE_SAFETY_NET_TEXT,
  fixtureExpectationsJson,
  fixturePackBytes,
  fixtureThreatFeedBytes,
} from "../test/fixture-spec"

const FIXTURE_DIR = resolve(import.meta.dir, "..", "..", "web-category-pack", "tests", "fixtures")

await mkdir(FIXTURE_DIR, { recursive: true })
await writeFile(join(FIXTURE_DIR, "tiny.pack"), fixturePackBytes())
await writeFile(join(FIXTURE_DIR, "threat-feed.pack"), fixtureThreatFeedBytes())
await writeFile(join(FIXTURE_DIR, "safety-net.txt"), FIXTURE_SAFETY_NET_TEXT)
await writeFile(join(FIXTURE_DIR, "expected.json"), fixtureExpectationsJson())
process.stdout.write(`wrote fixtures to ${FIXTURE_DIR}\n`)
