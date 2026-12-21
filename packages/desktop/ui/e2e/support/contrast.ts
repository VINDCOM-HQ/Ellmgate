export type Rgba = { readonly r: number; readonly g: number; readonly b: number; readonly a: number }

const NUMBER = /-?\d*\.?\d+(?:e-?\d+)?%?/gi

function channel(token: string, scale: number): number {
  return token.endsWith("%") ? (Number.parseFloat(token) / 100) * scale : Number.parseFloat(token)
}

export function parseColour(value: string): Rgba | undefined {
  const text = value.trim().toLowerCase()
  if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 }
  const numbers = text.match(NUMBER)
  if (!numbers) return undefined
  if (text.startsWith("color(srgb")) {
    const [r = "0", g = "0", b = "0", a = "1"] = numbers
    return { r: channel(r, 1) * 255, g: channel(g, 1) * 255, b: channel(b, 1) * 255, a: channel(a, 1) }
  }
  if (text.startsWith("rgb")) {
    const [r = "0", g = "0", b = "0", a = "1"] = numbers
    return { r: channel(r, 255), g: channel(g, 255), b: channel(b, 255), a: channel(a, 1) }
  }
  return undefined
}

export function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a + bottom.a * (1 - top.a)
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 }
  const mix = (front: number, back: number) => (front * top.a + back * bottom.a * (1 - top.a)) / a
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a }
}

function linear(value: number): number {
  const unit = value / 255
  return unit <= 0.04045 ? unit / 12.92 : Math.pow((unit + 0.055) / 1.055, 2.4)
}

export function luminance(colour: Rgba): number {
  return 0.2126 * linear(colour.r) + 0.7152 * linear(colour.g) + 0.0722 * linear(colour.b)
}

export function contrastRatio(front: Rgba, back: Rgba): number {
  const a = luminance(front)
  const b = luminance(back)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
