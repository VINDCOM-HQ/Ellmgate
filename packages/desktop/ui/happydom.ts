import { GlobalRegistrator } from "@happy-dom/global-registrator"

GlobalRegistrator.register()

const ignore = () => undefined
const refuse = () => false
const blankImage = () => ({ data: new Uint8ClampedArray(0), width: 0, height: 0 })
const blankGradient = () => ({ addColorStop: ignore })
const GLYPH_WIDTH = 8

const CANNED_RESULTS: Record<string, (...args: never[]) => unknown> = {
  measureText: (text: string) => ({ width: GLYPH_WIDTH * text.length }),
  getImageData: blankImage,
  createImageData: blankImage,
  createLinearGradient: blankGradient,
  createRadialGradient: blankGradient,
  createConicGradient: blankGradient,
  isPointInPath: refuse,
  isPointInStroke: refuse,
  createPattern: () => null,
  getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
}

const lookup = (assigned: Map<PropertyKey, unknown>, key: PropertyKey) => {
  if (assigned.has(key)) return assigned.get(key)
  if (typeof key !== "string" || key === "then") return undefined
  return CANNED_RESULTS[key] ?? ignore
}

function stubContext2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const assigned = new Map<PropertyKey, unknown>([["canvas", canvas]])
  const stub = new Proxy(
    {},
    {
      get: (_target, key) => lookup(assigned, key),
      set: (_target, key, value) => {
        assigned.set(key, value)
        return true
      },
    },
  )
  return stub as CanvasRenderingContext2D
}

const happyGetContext = HTMLCanvasElement.prototype.getContext

function getContext(this: HTMLCanvasElement, kind: string, options?: unknown): RenderingContext | null {
  return kind === "2d" ? stubContext2d(this) : Reflect.apply(happyGetContext, this, [kind, options])
}

Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
  configurable: true,
  writable: true,
  value: getContext,
})
