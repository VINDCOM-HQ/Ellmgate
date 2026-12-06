import { getContext, setContext } from "svelte"

const FORM_FIELD_KEY = Symbol("ellmgate-form-field")

export interface FormFieldContext {
  id: string
}

let fieldCounter = 0

export function nextFieldId(label: string): string {
  fieldCounter += 1
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return `field-${slug || "control"}-${fieldCounter}`
}

export function setFormFieldContext(context: FormFieldContext): void {
  setContext(FORM_FIELD_KEY, context)
}

export function getFormFieldContext(): FormFieldContext | undefined {
  return getContext(FORM_FIELD_KEY)
}
