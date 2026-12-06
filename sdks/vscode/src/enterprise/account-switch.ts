export namespace AccountSwitch {
  export function isSwitch(previous: string | null, next: string): boolean {
    if (previous === null) return false
    return next === "" || next !== previous
  }
}
