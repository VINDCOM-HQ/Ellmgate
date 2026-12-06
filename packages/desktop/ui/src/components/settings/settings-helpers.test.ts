import { describe, expect, test } from "bun:test"
import { createToneAudition } from "./tone-audition"
import { COLOR_SCHEMES, MONO_FONTS, colorSchemeLabelKey, findBy } from "./general-options"
import { compareProviderGroups } from "./provider-order"
import { installAndRestart, runUpdateCheck, updateToast } from "./update-check"

describe("createToneAudition", () => {
  const recorder = () => {
    const events: string[] = []
    const play = (toneId: string) => {
      events.push(`play ${toneId}`)
      return () => events.push(`stop ${toneId}`)
    }
    return { events, play }
  }

  test("plays a tone as soon as it is auditioned", () => {
    const tones = recorder()
    createToneAudition(tones.play).audition("chime")
    expect(tones.events).toEqual(["play chime"])
  })

  test("cuts off the tone still sounding before the next one starts", () => {
    const tones = recorder()
    const audition = createToneAudition(tones.play)
    audition.audition("chime")
    audition.audition("pluck")
    audition.audition("ripple")
    expect(tones.events).toEqual(["play chime", "stop chime", "play pluck", "stop pluck", "play ripple"])
  })

  test("silence stops the current tone once and leaves nothing to stop later", () => {
    const tones = recorder()
    const audition = createToneAudition(tones.play)
    audition.audition("glass")
    audition.silence()
    audition.silence()
    audition.audition("knock")
    expect(tones.events).toEqual(["play glass", "stop glass", "play knock"])
  })

  test("an unknown tone that plays nothing leaves the next audition unaffected", () => {
    const tones = recorder()
    const audition = createToneAudition((toneId) => (toneId === "missing" ? undefined : tones.play(toneId)))
    audition.audition("missing")
    audition.audition("beacon")
    expect(tones.events).toEqual(["play beacon"])
  })
})

describe("general options", () => {
  test("font labels follow the font.option key scheme", () => {
    expect(MONO_FONTS[0]).toEqual({ value: "ibm-plex-mono", label: "appearance.font.ibmPlexMono" })
    expect(MONO_FONTS.map((font) => font.value)).toContain("ubuntu-mono")
    expect(MONO_FONTS).toHaveLength(12)
  })

  test("colour schemes map to theme keys", () => {
    expect(COLOR_SCHEMES.map(colorSchemeLabelKey)).toEqual([
      "appearance.schemes.system",
      "appearance.schemes.light",
      "appearance.schemes.dark",
    ])
  })

  test("findBy matches on a projected field", () => {
    expect(findBy([{ id: 1 }, { id: 2 }], (entry) => entry.id, 2)).toEqual({ id: 2 })
    expect(findBy([{ id: 1 }], (entry) => entry.id, 3)).toBeUndefined()
  })
})

describe("compareProviderGroups", () => {
  const group = (heading: string, name: string) => ({ heading, entries: [{ provider: { name } }] })

  test("featured providers lead in their listed order and the rest sort by name", () => {
    const sorted = [
      group("zeta", "Zeta"),
      group("openai", "OpenAI"),
      group("acme", "Acme"),
      group("anthropic", "Anthropic"),
    ]
      .toSorted(compareProviderGroups(["anthropic", "openai"]))
      .map((entry) => entry.heading)
    expect(sorted).toEqual(["anthropic", "openai", "acme", "zeta"])
  })
})

describe("runUpdateCheck", () => {
  const restart = async () => undefined

  test("reports unsupported platforms", async () => {
    expect(await runUpdateCheck({ restart })).toEqual({ kind: "unsupported" })
  })

  test("reports the running version when current", async () => {
    const outcome = await runUpdateCheck({
      restart,
      version: "1.2.3",
      checkUpdate: async () => ({ updateAvailable: false }),
    })
    expect(outcome).toEqual({ kind: "current", version: "1.2.3" })
  })

  test("says updates are managed instead of claiming the app is current", async () => {
    const outcome = await runUpdateCheck({
      restart,
      version: "1.2.3",
      checkUpdate: async () => ({ updateAvailable: false, managed: true }),
    })
    expect(outcome).toEqual({ kind: "managed" })
  })

  test("reports an available update and whether it can be installed", async () => {
    const outcome = await runUpdateCheck({
      restart,
      checkUpdate: async () => ({ updateAvailable: true, version: "2.0.0" }),
    })
    expect(outcome).toEqual({ kind: "available", version: "2.0.0", installable: false })
  })

  test("turns failures into a message", async () => {
    const outcome = await runUpdateCheck({
      restart,
      checkUpdate: async () => {
        throw new Error("offline")
      },
    })
    expect(outcome).toEqual({ kind: "failed", message: "offline" })
  })

  test("installs before restarting", async () => {
    const calls: string[] = []
    await installAndRestart({
      update: async () => {
        calls.push("update")
      },
      restart: async () => {
        calls.push("restart")
      },
    })
    expect(calls).toEqual(["update", "restart"])
  })
})

describe("updateToast", () => {
  const t = (key: string, params?: { version: string }) => (params ? `${key}:${params.version}` : key)
  const install = async () => undefined

  test("stays silent when updates are unsupported", () => {
    expect(updateToast({ kind: "unsupported" }, t, install)).toBeUndefined()
  })

  test("reports a failure with its message", () => {
    expect(updateToast({ kind: "failed", message: "offline" }, t, install)).toEqual({
      title: "shared.state.requestFailed",
      description: "offline",
    })
  })

  test("explains that updates are managed by the organisation", () => {
    expect(updateToast({ kind: "managed" }, t, install)).toEqual({
      glyph: "circle-info",
      title: "preferences.updates.managed.title",
      description: "preferences.updates.managed.body",
    })
  })

  test("confirms the current version", () => {
    const toast = updateToast({ kind: "current", version: "1.2.3" }, t, install)
    expect(toast?.tone).toBe("success")
    expect(toast?.description).toBe("preferences.updates.current.body:1.2.3")
  })

  test("offers install only when the update is installable", () => {
    const installable = updateToast({ kind: "available", version: "2.0.0", installable: true }, t, install)
    const manual = updateToast({ kind: "available", version: "2.0.0", installable: false }, t, install)
    expect(installable?.sticky).toBe(true)
    expect(installable?.actions?.map((action) => action.label)).toEqual([
      "updates.ready.install",
      "updates.ready.later",
    ])
    expect(manual?.actions?.map((action) => action.label)).toEqual(["updates.ready.later"])
  })
})
