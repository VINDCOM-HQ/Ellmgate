import type { ContextItem } from "@/context/composer/draft-model"

export const pickedFileContext = (path: string): ContextItem => ({ type: "file", path })
