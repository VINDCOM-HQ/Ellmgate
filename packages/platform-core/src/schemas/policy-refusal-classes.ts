import z from "zod"
import data from "./policy-refusal-classes.json"

export namespace PolicyRefusalClasses {
  const Entry = z.strictObject({
    id: z.string().regex(/^[a-z_]+$/),
    label: z.string().min(1),
    sentence: z.string().min(1),
    directive: z.boolean(),
    personText: z.string().min(1).optional(),
  })
  export type Entry = z.infer<typeof Entry>

  const Contract = z.strictObject({
    version: z.number().int().min(1),
    personText: z.string().min(1),
    directive: z.string().min(1),
    classes: z.array(Entry).min(1),
  })

  const contract = Contract.parse(data)

  export const PERSON_TEXT = contract.personText
  export const DIRECTIVE = contract.directive
  export const CLASSES: readonly Entry[] = contract.classes
  export const FALLBACK_CLASS = "tool"

  export function entryOf(id: string): Entry {
    const found = CLASSES.find((entry) => entry.id === id) ?? CLASSES.find((entry) => entry.id === FALLBACK_CLASS)
    if (!found) throw new Error("The refusal class contract has no tool class")
    return found
  }

  export function modelText(id: string): string {
    const entry = entryOf(id)
    return entry.directive ? `${entry.sentence} ${DIRECTIVE}` : entry.sentence
  }

  export function label(id: string): string {
    return entryOf(id).label
  }

  export function personText(id: string): string {
    return entryOf(id).personText ?? PERSON_TEXT
  }
}
