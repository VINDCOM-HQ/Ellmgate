export type TronGridOptions = {
  rgb?: readonly [number, number, number]
  cellSize?: number
  speedSeconds?: number
  horizon?: number
  lineWidth?: number
  maxAlpha?: number
}

type ResolvedOptions = {
  rgb: readonly [number, number, number]
  cellSize: number
  speedSeconds: number
  horizon: number
  lineWidth: number
  maxAlpha: number
}

const DEFAULTS: ResolvedOptions = {
  rgb: [61, 245, 167],
  cellSize: 60,
  speedSeconds: 6,
  horizon: 0.34,
  lineWidth: 1,
  maxAlpha: 0.06,
}

export function mountTronGrid(canvas: HTMLCanvasElement, options: TronGridOptions = {}): () => void {
  const opts: ResolvedOptions = { ...DEFAULTS, ...options }
  const context = canvas.getContext("2d")
  if (!context) return () => {}

  let width = 1
  let height = 1
  let dpr = 1
  let verticals: HTMLCanvasElement | null = null
  let frame = 0
  let startedAt: number | null = null
  let disposed = false

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)")

  const colorFor = (alpha: number): string => {
    const [r, g, b] = opts.rgb
    return `rgba(${r}, ${g}, ${b}, ${alpha})`
  }

  const buildVerticals = (): void => {
    const layer = document.createElement("canvas")
    layer.width = canvas.width
    layer.height = canvas.height
    const layerContext = layer.getContext("2d")
    if (!layerContext) {
      verticals = null
      return
    }
    layerContext.setTransform(dpr, 0, 0, dpr, 0, 0)
    layerContext.lineWidth = opts.lineWidth
    const horizonY = height * opts.horizon
    const vanishX = width / 2
    const columns = Math.ceil((width * 2) / opts.cellSize) + 2
    for (let column = -columns; column <= columns; column++) {
      const bottomX = vanishX + column * opts.cellSize
      const gradient = layerContext.createLinearGradient(vanishX, horizonY, bottomX, height)
      gradient.addColorStop(0, colorFor(0))
      gradient.addColorStop(1, colorFor(opts.maxAlpha))
      layerContext.strokeStyle = gradient
      layerContext.beginPath()
      layerContext.moveTo(vanishX, horizonY)
      layerContext.lineTo(bottomX, height)
      layerContext.stroke()
    }
    verticals = layer
  }

  const resize = (): void => {
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    const rect = canvas.getBoundingClientRect()
    width = Math.max(1, Math.round(rect.width))
    height = Math.max(1, Math.round(rect.height))
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    buildVerticals()
  }

  const render = (phase: number): void => {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, canvas.width, canvas.height)
    if (verticals) context.drawImage(verticals, 0, 0)

    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    context.lineWidth = opts.lineWidth
    const horizonY = height * opts.horizon
    const depth = height - horizonY
    if (depth <= 0) return
    const density = Math.max(3, depth / opts.cellSize)
    const focal = density * depth
    const fade = depth * 0.55
    const bottomFade = height * 0.05
    for (let line = 1; line < 200; line++) {
      const denom = line - phase
      if (denom <= 0) continue
      const y = horizonY + focal / denom
      if (y > height + 1) continue
      const horizonFactor = Math.min((y - horizonY) / fade, 1)
      if (horizonFactor <= 0.006) break
      const bottomFactor = Math.max(0, Math.min((height - y) / bottomFade, 1))
      const alpha = opts.maxAlpha * horizonFactor * bottomFactor
      if (alpha <= 0.002) continue
      const pixelY = Math.round(y) + 0.5
      context.strokeStyle = colorFor(alpha)
      context.beginPath()
      context.moveTo(0, pixelY)
      context.lineTo(width, pixelY)
      context.stroke()
    }
  }

  const loop = (now: number): void => {
    if (disposed) return
    if (startedAt === null) startedAt = now
    const elapsed = now - startedAt
    const phase = (elapsed / (opts.speedSeconds * 1000)) % 1
    render(phase)
    frame = window.requestAnimationFrame(loop)
  }

  const start = (): void => {
    if (motionQuery.matches) {
      render(0)
      return
    }
    startedAt = null
    frame = window.requestAnimationFrame(loop)
  }

  const stop = (): void => {
    if (frame) window.cancelAnimationFrame(frame)
    frame = 0
  }

  const onResize = (): void => {
    resize()
    if (motionQuery.matches) render(0)
  }

  const onMotionChange = (): void => {
    stop()
    start()
  }

  const observer = new ResizeObserver(onResize)

  resize()
  start()
  observer.observe(canvas)
  motionQuery.addEventListener("change", onMotionChange)

  return () => {
    disposed = true
    stop()
    observer.disconnect()
    motionQuery.removeEventListener("change", onMotionChange)
    verticals = null
  }
}
