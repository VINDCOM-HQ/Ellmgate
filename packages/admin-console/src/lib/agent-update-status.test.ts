import { describe, expect, it } from "bun:test"
import {
  AGENT_UPDATE_FILTER_OPTIONS,
  AgentUpdateStatus,
  agentUpdateStatusView,
  configStatusLabel,
  filterByUpdateStatus,
  parseUpdateFilter,
  signalReasonLabel,
  summarizeAgentUpdates,
  updatesNeedingAttention,
} from "./agent-update-status"

const EMPTY = {
  update_required: 0,
  console_update_required: 0,
  update_available: 0,
  up_to_date: 0,
  unknown: 0,
  total: 0,
}

describe("AgentUpdateStatus", () => {
  it("accepts only the five fleet statuses", () => {
    expect(AgentUpdateStatus.options).toEqual([
      "update_required",
      "console_update_required",
      "update_available",
      "up_to_date",
      "unknown",
    ])
    expect(AgentUpdateStatus.safeParse("outdated").success).toBe(false)
    expect(AgentUpdateStatus.safeParse("").success).toBe(false)
  })
})

describe("agentUpdateStatusView", () => {
  it("labels each status with a badge variant from the design guide", () => {
    expect(agentUpdateStatusView("update_required")).toMatchObject({ label: "Update required", variant: "red" })
    expect(agentUpdateStatusView("console_update_required")).toMatchObject({
      label: "Console update required",
      variant: "amber",
    })
    expect(agentUpdateStatusView("update_available")).toMatchObject({ label: "Update available", variant: "blue" })
    expect(agentUpdateStatusView("up_to_date")).toMatchObject({ label: "Up to date", variant: "green" })
    expect(agentUpdateStatusView("unknown")).toMatchObject({ label: "Unknown", variant: "gray" })
  })

  it("says plainly what each status means for the person using the client", () => {
    expect(agentUpdateStatusView("update_required").description).toContain("will not run until it is updated")
    expect(agentUpdateStatusView("update_available").description).toContain("Some newer features may not work")
    expect(agentUpdateStatusView("console_update_required").description).toContain("keeps working")
  })
})

describe("configStatusLabel", () => {
  it("names the reported refusal in plain words", () => {
    expect(configStatusLabel("engine_update_required")).toBe("Engine too old for the current policy")
    expect(configStatusLabel("config_format_unsupported")).toBe("Policy format not supported")
  })

  it("shows nothing when the client reported no refusal", () => {
    expect(configStatusLabel(null)).toBeNull()
  })

  it("never echoes an unrecognised stored value", () => {
    expect(configStatusLabel("<script>")).toBe("Policy refused")
  })
})

describe("signalReasonLabel", () => {
  it("names each recorded reason and never echoes an unknown one", () => {
    expect(signalReasonLabel("audit_content_unknown")).toBe("Sent audit records this console does not recognise")
    expect(signalReasonLabel("config_contract_newer")).toContain("newer policy contract")
    expect(signalReasonLabel("<b>")).toBe("Sent something this console does not recognise")
  })
})

describe("summarizeAgentUpdates", () => {
  it("counts each status and skips rows without one", () => {
    const summary = summarizeAgentUpdates([
      { updateStatus: "update_required" },
      { updateStatus: "update_required" },
      { updateStatus: "console_update_required" },
      { updateStatus: "update_available" },
      { updateStatus: "up_to_date" },
      { updateStatus: "unknown" },
      { updateStatus: null },
    ])
    expect(summary).toEqual({
      update_required: 2,
      console_update_required: 1,
      update_available: 1,
      up_to_date: 1,
      unknown: 1,
      total: 6,
    })
  })

  it("returns zeros for an empty fleet", () => {
    expect(summarizeAgentUpdates([])).toEqual(EMPTY)
  })
})

describe("filterByUpdateStatus", () => {
  const rows = [
    { id: "a", updateStatus: "update_required" as const },
    { id: "b", updateStatus: "up_to_date" as const },
    { id: "c", updateStatus: "unknown" as const },
    { id: "d", updateStatus: null },
    { id: "e", updateStatus: "console_update_required" as const },
  ]

  it("keeps every row without a filter", () => {
    expect(filterByUpdateStatus(rows, "").map((row) => row.id)).toEqual(["a", "b", "c", "d", "e"])
  })

  it("keeps only the rows with the chosen status", () => {
    expect(filterByUpdateStatus(rows, "update_required").map((row) => row.id)).toEqual(["a"])
    expect(filterByUpdateStatus(rows, "console_update_required").map((row) => row.id)).toEqual(["e"])
  })

  it("does not change the input list", () => {
    const before = rows.map((row) => row.id)
    filterByUpdateStatus(rows, "up_to_date")
    expect(rows.map((row) => row.id)).toEqual(before)
  })

  it("offers a filter option for every status", () => {
    expect(AGENT_UPDATE_FILTER_OPTIONS.map((option) => option.value)).toEqual(AgentUpdateStatus.options)
  })
})

describe("updatesNeedingAttention", () => {
  it("counts the clients that are out of step with this console", () => {
    expect(
      updatesNeedingAttention({
        ...EMPTY,
        update_required: 1,
        console_update_required: 2,
        update_available: 3,
        up_to_date: 4,
        unknown: 5,
        total: 15,
      }),
    ).toBe(6)
    expect(updatesNeedingAttention(EMPTY)).toBe(0)
  })
})

describe("parseUpdateFilter", () => {
  it("accepts only a known status from the address bar", () => {
    expect(parseUpdateFilter("update_required")).toBe("update_required")
    expect(parseUpdateFilter("outdated")).toBe("")
    expect(parseUpdateFilter(null)).toBe("")
  })
})
