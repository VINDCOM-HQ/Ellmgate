import { describe, expect, test } from "bun:test"
import { createToneAudition } from "./tone-audition"
import { MONO_FONTS, findBy } from "./general-options"
import { compareProviderGroups } from "./provider-order"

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
