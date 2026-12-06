import { describe, expect, it } from "bun:test"
import { containerBuildJobs, containerBuildJobsArgs, DEFAULT_CONTAINER_BUILD_JOBS } from "./build-jobs"

describe("containerBuildJobs", () => {
  it("defaults to two jobs when CARGO_BUILD_JOBS is not set", () => {
    expect(DEFAULT_CONTAINER_BUILD_JOBS).toBe(2)
    expect(containerBuildJobs({})).toBe(2)
    expect(containerBuildJobs({ CARGO_BUILD_JOBS: "  " })).toBe(2)
  })

  it("carries the configured job count into the container", () => {
    expect(containerBuildJobs({ CARGO_BUILD_JOBS: "4" })).toBe(4)
    expect(containerBuildJobs({ CARGO_BUILD_JOBS: " 1 " })).toBe(1)
    expect(containerBuildJobsArgs({ CARGO_BUILD_JOBS: "3" })).toEqual(["-e", "CARGO_BUILD_JOBS=3"])
  })

  it.each(["0", "-2", "two", "2; rm -rf /", "4.5", "65", "1000"])(
    "falls back to the default for the unusable value %p",
    (value) => {
      expect(containerBuildJobs({ CARGO_BUILD_JOBS: value })).toBe(2)
      expect(containerBuildJobsArgs({ CARGO_BUILD_JOBS: value })).toEqual(["-e", "CARGO_BUILD_JOBS=2"])
    },
  )
})
