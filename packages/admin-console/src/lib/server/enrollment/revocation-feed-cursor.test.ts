import { describe, expect, it } from "bun:test"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import {
  decodeFeedCursor,
  encodeFeedCursor,
  FEED_STREAMS,
  streamOfKind,
  type FeedCursor,
} from "./revocation-feed-cursor"

const ID_A = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const ID_B = "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const ID_C = "8b1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const ID_D = "9c1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

const FULL: FeedCursor = {
  floor: "2027-01-14T06:00:00.000Z",
  streams: {
    bot: {
      fresh: { t: "2027-01-15T07:00:00.123Z", k: "user_offboarded", id: ID_A },
      settled: { t: "2027-01-15T06:58:00.000Z", k: "bot_epoch", id: ID_D },
    },
    enrollment: {
      fresh: { t: "2027-01-15T09:00:00.000Z", k: "enrollment", id: ID_B },
      settled: { t: "2027-01-15T08:00:00.000Z", k: "enrollment", id: ID_C },
    },
    user_credentials: {
      fresh: { t: "2027-01-15T05:00:00.999Z", k: "user_credentials", id: ID_C },
      settled: { t: "2027-01-15T05:00:00.999Z", k: "user_credentials", id: ID_A },
    },
    user_key: {
      fresh: { t: "2027-01-15T09:00:00.001Z", k: "user_key", id: ID_D },
      settled: { t: "2027-01-15T08:59:00.001Z", k: "user_key", id: ID_B },
    },
  },
}

function legacyCursor(): string {
  return Buffer.from(JSON.stringify({ t: "2027-01-15T07:00:00.000Z", k: "user_key", id: ID_A }), "utf8").toString(
    "base64url",
  )
}

describe("revocation feed cursor", () => {
  it("round-trips the delivered and settled positions of every stream and the since floor", () => {
    expect(decodeFeedCursor(encodeFeedCursor(FULL))).toEqual(FULL)
  })

  it("keeps each stream's positions on their own, so one stream's clock never moves another's", () => {
    const decoded = decodeFeedCursor(encodeFeedCursor(FULL))
    expect(decoded?.streams.user_credentials?.fresh.t).toBe("2027-01-15T05:00:00.999Z")
    expect(decoded?.streams.enrollment?.fresh.t).toBe("2027-01-15T09:00:00.000Z")
  })

  it("round-trips a cursor with only some streams, a stream with nothing settled yet and no floor", () => {
    const partial: FeedCursor = {
      floor: null,
      streams: { user_key: { fresh: { t: "2027-01-15T09:00:00.001Z", k: "user_key", id: ID_D } } },
    }
    expect(decodeFeedCursor(encodeFeedCursor(partial))).toEqual(partial)
  })

  it("fits the protocol's cursor limit with every stream and position set", () => {
    const encoded = encodeFeedCursor(FULL)
    expect(EnrollmentProtocol.FeedCursor.safeParse(encoded).success).toBe(true)
    expect(encoded.length).toBeLessThanOrEqual(256)
  })

  it("refuses the earlier single-position cursor, so a gateway resynchronises from its since window", () => {
    expect(decodeFeedCursor(legacyCursor())).toBeNull()
  })

  it("refuses truncated, padded, unknown-flag, wrong-format and out-of-range cursors", () => {
    const bytes = Buffer.from(encodeFeedCursor(FULL), "base64url")
    expect(decodeFeedCursor(bytes.subarray(0, bytes.length - 1).toString("base64url"))).toBeNull()
    expect(decodeFeedCursor(Buffer.concat([bytes, Buffer.from([0])]).toString("base64url"))).toBeNull()
    const unknownFlag = Buffer.from(bytes)
    unknownFlag[1] = (unknownFlag[1] ?? 0) | 0x80
    expect(decodeFeedCursor(unknownFlag.toString("base64url"))).toBeNull()
    const settledWithoutFresh = Buffer.from(bytes)
    settledWithoutFresh[2] = (settledWithoutFresh[2] ?? 0) | 0x10
    expect(decodeFeedCursor(settledWithoutFresh.toString("base64url"))).toBeNull()
    const wrongVersion = Buffer.from(bytes)
    wrongVersion[0] = 2
    expect(decodeFeedCursor(wrongVersion.toString("base64url"))).toBeNull()
    const badKind = Buffer.from(bytes)
    badKind[3 + 6 + 6 + 16] = 9
    expect(decodeFeedCursor(badKind.toString("base64url"))).toBeNull()
    expect(decodeFeedCursor("not a cursor!")).toBeNull()
    expect(decodeFeedCursor("")).toBeNull()
  })

  it("refuses a position whose kind belongs to another stream", () => {
    const mismatched = {
      floor: null,
      streams: { enrollment: { fresh: { t: "2027-01-15T09:00:00.000Z", k: "user_key", id: ID_B } } },
    } as const
    expect(() => encodeFeedCursor(mismatched)).toThrow()
  })

  it("refuses a settled position past the delivered one", () => {
    const ahead = {
      floor: null,
      streams: {
        user_key: {
          fresh: { t: "2027-01-15T09:00:00.000Z", k: "user_key", id: ID_A },
          settled: { t: "2027-01-15T09:00:00.000Z", k: "user_key", id: ID_B },
        },
      },
    } as const
    expect(() => encodeFeedCursor(ahead)).toThrow()
  })

  it("maps every feed kind to its stream", () => {
    expect(FEED_STREAMS).toEqual(["bot", "enrollment", "user_credentials", "user_key"])
    expect(streamOfKind("bot_epoch")).toBe("bot")
    expect(streamOfKind("bot_host")).toBe("bot")
    expect(streamOfKind("bot_replica")).toBe("bot")
    expect(streamOfKind("user_offboarded")).toBe("bot")
    expect(streamOfKind("enrollment")).toBe("enrollment")
    expect(streamOfKind("user_key")).toBe("user_key")
    expect(streamOfKind("user_credentials")).toBe("user_credentials")
  })
})
