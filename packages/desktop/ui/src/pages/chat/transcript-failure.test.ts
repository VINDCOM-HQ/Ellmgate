import { describe, expect, test } from "bun:test"
import { transcriptFailure } from "./transcript-failure"

const FALLBACK = "Unexpected error"

describe("transcriptFailure", () => {
  test("a session id the engine refuses can never load, so it is permanent", () => {
    const failure = transcriptFailure(
      "ses_257b262ffffenEc6M2HBdRwGnC",
      { error: { code: "invalid_id", message: "The id is not valid", status: 400 } },
      FALLBACK,
    )
    expect(failure).toEqual({ id: "ses_257b262ffffenEc6M2HBdRwGnC", reason: "The id is not valid", permanent: true })
  })

  test("a session that no longer exists is permanent", () => {
    expect(transcriptFailure("ses_x", { error: { code: "not_found", message: "Not found" } }, FALLBACK).permanent).toBe(
      true,
    )
  })

  test("network trouble or an expired sign-in is worth retrying", () => {
    expect(transcriptFailure("ses_x", new Error("Network down"), FALLBACK)).toEqual({
      id: "ses_x",
      reason: "Network down",
      permanent: false,
    })
    expect(transcriptFailure("ses_x", { error: { code: "session_expired", message: "x" } }, FALLBACK).permanent).toBe(
      false,
    )
  })

  test("falls back to fixed text when the failure carries no message", () => {
    expect(transcriptFailure("ses_x", { status: 500 }, FALLBACK).reason).toBe(FALLBACK)
  })
})
