export type ScrollBox = {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export type ScrollFlags = {
  overflow: boolean
  bottom: boolean
}

export const GESTURE_WINDOW_MS = 250
const OVERFLOW_SLACK = 1
const BOTTOM_SLACK = 2
const STICKY_SLACK = 10

export const readScrollFlags = (box: ScrollBox): ScrollFlags => {
  const travel = box.scrollHeight - box.clientHeight
  const overflow = travel > OVERFLOW_SLACK
  return { overflow, bottom: !overflow || box.scrollTop >= travel - BOTTOM_SLACK }
}

export const sameFlags = (a: ScrollFlags, b: ScrollFlags) => a.overflow === b.overflow && a.bottom === b.bottom

export const pinnedToEnd = (box: ScrollBox) => box.scrollHeight - box.clientHeight - box.scrollTop < STICKY_SLACK

export const gestureIsFresh = (markedAt: number, now: number) => now - markedAt < GESTURE_WINDOW_MS
