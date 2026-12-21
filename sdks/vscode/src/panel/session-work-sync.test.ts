import { expect, it } from "bun:test"
import { readStableWork } from "./session-work-sync"

it("re-reads a work snapshot if an in-flight plan or question changed", async () => {
  let revision = 0
  let reads = 0
  let settle: (value: string) => void = () => undefined
  const stale = new Promise<string>((resolve) => { settle = resolve })
  const result = readStableWork(() => true, () => revision, () =>
    ++reads === 1 ? stale : Promise.resolve("current"),
  )
  revision += 1
  settle("superseded")
  expect(await result).toBe("current")
  expect(reads).toBe(2)
})

it("discards an in-flight snapshot when the user switches chats", async () => {
  let current = true
  let settle: (value: string) => void = () => undefined
  const pending = new Promise<string>((resolve) => { settle = resolve })
  const result = readStableWork(() => current, () => 0, () => pending)
  current = false
  settle("previous chat")
  expect(await result).toBeUndefined()
})
