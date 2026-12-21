export type RotationState = { pending: boolean; token: string | null; error: string; closed: boolean }

export function createKeyRotation(request: (overlapSeconds: number) => Promise<Response>, changed: (state: RotationState) => void) {
  let state: RotationState = { pending: false, token: null, error: "", closed: false }
  function update(next: Partial<RotationState>) {
    state = { ...state, ...next }
    changed(state)
  }
  return {
    close() {
      if (state.pending) return false
      update({ token: null, error: "", closed: true })
      return true
    },
    async confirm(overlapSeconds: number) {
      if (state.pending || state.token || state.closed) return false
      update({ pending: true, error: "" })
      try {
        const response = await request(overlapSeconds)
        if (!response.ok) {
          update({ error: "Rotation failed. Check whether a previous overlap is still active, then retry." })
          return false
        }
        const result = await response.json()
        if (typeof result?.data?.plaintextToken !== "string" || !result.data.plaintextToken) {
          update({ error: "The replacement key was not received. Check the key's status before trying again." })
          return false
        }
        update({ token: result.data.plaintextToken })
        return true
      } catch {
        update({ error: "The rotation result could not be confirmed. Check your connection and the key's status before retrying." })
        return false
      } finally {
        update({ pending: false })
      }
    },
  }
}
