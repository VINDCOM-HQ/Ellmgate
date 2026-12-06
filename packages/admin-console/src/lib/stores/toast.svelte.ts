let nextId = 0

export interface Toast {
  id: number
  message: string
  type: "success" | "error" | "warning" | "info"
  dismissAt: number
}

let toasts = $state<Toast[]>([])

export function getToasts(): Toast[] {
  return toasts
}

export function addToast(message: string, type: Toast["type"] = "success", durationMs = 3000): void {
  const id = nextId++
  const normalizedMessage = message.replace(/intellegence/gi, "intelligence")
  const toast: Toast = { id, message: normalizedMessage, type, dismissAt: Date.now() + durationMs }
  toasts = [...toasts, toast]
  setTimeout(() => {
    removeToast(id)
  }, durationMs)
}

export function removeToast(id: number): void {
  toasts = toasts.filter((t) => t.id !== id)
}
