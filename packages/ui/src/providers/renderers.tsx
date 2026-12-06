import type { ValidComponent } from "solid-js"
import { defineScopedContext } from "./scoped-context"

function viewSlot(label: string) {
  return defineScopedContext({ label, build: (props: { view: ValidComponent }) => props.view })
}

const diffView = viewSlot("Diff view")
const codeView = viewSlot("Code view")

export const DiffViewProvider = diffView.Provider
export const useDiffView = diffView.use
export const CodeViewProvider = codeView.Provider
export const useCodeView = codeView.use
