import { countLabel, type KitStrings } from "@ellmgate-ai/ui/providers/kit-strings"

export const questionSubtitle = (count: number, strings: KitStrings) =>
  count < 1 ? "" : countLabel(strings, "question", count)
