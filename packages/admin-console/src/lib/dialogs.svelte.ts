export interface ConfirmDialogOptions {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: "danger" | "neutral"
}

export interface PromptDialogOptions {
  title?: string
  message: string
  placeholder?: string
  initialValue?: string
  confirmLabel?: string
  cancelLabel?: string
}

interface ConfirmActive {
  kind: "confirm"
  title: string
  message: string
  confirmLabel: string
  cancelLabel: string
  variant: "danger" | "neutral"
  resolve: (value: boolean) => void
}

interface PromptActive {
  kind: "prompt"
  title: string
  message: string
  placeholder: string
  initialValue: string
  confirmLabel: string
  cancelLabel: string
  resolve: (value: string | null) => void
}

type ActiveDialog = ConfirmActive | PromptActive

let active = $state<ActiveDialog | null>(null)

export function getActiveDialog(): ActiveDialog | null {
  return active
}

export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    active = {
      kind: "confirm",
      title: options.title ?? "Confirm action",
      message: options.message,
      confirmLabel: options.confirmLabel ?? "Confirm",
      cancelLabel: options.cancelLabel ?? "Cancel",
      variant: options.variant ?? "danger",
      resolve,
    }
  })
}

export function promptDialog(options: PromptDialogOptions): Promise<string | null> {
  return new Promise((resolve) => {
    active = {
      kind: "prompt",
      title: options.title ?? "Enter a value",
      message: options.message,
      placeholder: options.placeholder ?? "",
      initialValue: options.initialValue ?? "",
      confirmLabel: options.confirmLabel ?? "Save",
      cancelLabel: options.cancelLabel ?? "Cancel",
      resolve,
    }
  })
}

export function settleConfirm(value: boolean): void {
  if (active?.kind !== "confirm") return
  const resolve = active.resolve
  active = null
  resolve(value)
}

export function settlePrompt(value: string | null): void {
  if (active?.kind !== "prompt") return
  const resolve = active.resolve
  active = null
  resolve(value)
}
