import { onMount, onCleanup, createMemo } from "solid-js"
import type { LiveVoiceStatus } from "./live-voice-overlay"
import type { AudioAnalysisData } from "@/utils/audio-analyser"

export type VoiceOrbProps = {
  status: LiveVoiceStatus
  analyserData: () => AudioAnalysisData | undefined
  size?: number
}

const DEFAULT_SIZE = 80
const DEFAULT_BASE_RADIUS = 28

const COLORS: Record<LiveVoiceStatus, [number, number, number]> = {
  listening: [96, 165, 250],
  thinking: [232, 184, 150],
  speaking: [134, 239, 172],
  idle: [148, 163, 184],
}

const LERP_SPEED = 0.08
const POINTS = 10
const BREATHING_AMP = 4

function lerpChannel(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function rgbString(r: number, g: number, b: number, a = 1): string {
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a})`
}

export function VoiceOrb(props: VoiceOrbProps) {
  let canvasRef: HTMLCanvasElement | undefined

  let cr = COLORS.idle[0]
  let cg = COLORS.idle[1]
  let cb = COLORS.idle[2]

  let animFrame = 0

  const targetColor = createMemo<[number, number, number]>(() => COLORS[props.status] ?? COLORS.idle)

  onMount(() => {
    const canvas = canvasRef
    if (!canvas) return

    const SIZE = props.size ?? DEFAULT_SIZE
    const HALF = SIZE / 2
    const BASE_RADIUS = props.size ? Math.round(props.size * 0.35) : DEFAULT_BASE_RADIUS

    const dpr = window.devicePixelRatio || 1
    canvas.width = SIZE * dpr
    canvas.height = SIZE * dpr
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    ctx.scale(dpr, dpr)

    const draw = (time: number) => {
      if (document.hidden) {
        animFrame = requestAnimationFrame(draw)
        return
      }

      const [tr, tg, tb] = targetColor()
      cr = lerpChannel(cr, tr, LERP_SPEED)
      cg = lerpChannel(cg, tg, LERP_SPEED)
      cb = lerpChannel(cb, tb, LERP_SPEED)

      const data = props.analyserData()
      const volume = data?.volume ?? 0

      ctx.clearRect(0, 0, SIZE, SIZE)

      const glowRadius = Math.min(HALF, BASE_RADIUS * (1.8 + volume * 0.8))
      const glowGrad = ctx.createRadialGradient(HALF, HALF, BASE_RADIUS * 0.5, HALF, HALF, glowRadius)
      glowGrad.addColorStop(0, rgbString(cr, cg, cb, 0.35 + volume * 0.25))
      glowGrad.addColorStop(0.6, rgbString(cr, cg, cb, 0.12 + volume * 0.1))
      glowGrad.addColorStop(1, rgbString(cr, cg, cb, 0))
      ctx.fillStyle = glowGrad
      ctx.fillRect(0, 0, SIZE, SIZE)

      const freqs = data?.frequencies
      const breathing = Math.sin(time * 0.002) * BREATHING_AMP

      ctx.save()
      ctx.translate(HALF, HALF)
      ctx.beginPath()

      for (let i = 0; i <= POINTS; i++) {
        const angle = (i / POINTS) * Math.PI * 2
        const nextAngle = ((i + 1) / POINTS) * Math.PI * 2

        let freqOffset = 0
        if (freqs && freqs.length > 0) {
          const binIndex = Math.floor((i / POINTS) * Math.min(freqs.length, 32))
          const rawDb = freqs[binIndex] ?? -100
          const normFreq = Math.max(0, Math.min(1, (rawDb + 60) / 60))
          freqOffset = normFreq * 18 * volume
        }

        const r = BASE_RADIUS + breathing + freqOffset
        const x = Math.cos(angle) * r
        const y = Math.sin(angle) * r

        if (i === 0) {
          ctx.moveTo(x, y)
        } else {
          const midAngle = (angle + nextAngle) / 2
          const cpAngle = angle - (nextAngle - angle) * 0.25
          const cpR = BASE_RADIUS + breathing + freqOffset * 0.8
          const cpX = Math.cos(cpAngle) * cpR
          const cpY = Math.sin(cpAngle) * cpR
          ctx.quadraticCurveTo(cpX, cpY, x, y)
        }
      }
      ctx.closePath()

      const innerGrad = ctx.createRadialGradient(-BASE_RADIUS * 0.3, -BASE_RADIUS * 0.3, 0, 0, 0, BASE_RADIUS + 20)
      innerGrad.addColorStop(0, rgbString(Math.min(255, cr + 80), Math.min(255, cg + 80), Math.min(255, cb + 80), 0.95))
      innerGrad.addColorStop(0.4, rgbString(cr, cg, cb, 0.85))
      innerGrad.addColorStop(0.8, rgbString(cr * 0.6, cg * 0.6, cb * 0.6, 0.9))
      innerGrad.addColorStop(1, rgbString(10, 16, 32, 0.95))

      ctx.fillStyle = innerGrad
      ctx.fill()

      ctx.strokeStyle = rgbString(255, 255, 255, 0.08)
      ctx.lineWidth = 1
      ctx.stroke()

      ctx.restore()

      const hlGrad = ctx.createRadialGradient(
        HALF - BASE_RADIUS * 0.3,
        HALF - BASE_RADIUS * 0.3,
        0,
        HALF - BASE_RADIUS * 0.3,
        HALF - BASE_RADIUS * 0.3,
        BASE_RADIUS * 0.6,
      )
      hlGrad.addColorStop(0, rgbString(255, 255, 255, 0.2 + volume * 0.1))
      hlGrad.addColorStop(1, rgbString(255, 255, 255, 0))
      ctx.fillStyle = hlGrad
      ctx.beginPath()
      ctx.arc(HALF, HALF, BASE_RADIUS, 0, Math.PI * 2)
      ctx.fill()

      animFrame = requestAnimationFrame(draw)
    }

    animFrame = requestAnimationFrame(draw)
  })

  onCleanup(() => {
    if (animFrame) cancelAnimationFrame(animFrame)
  })

  const displaySize = () => props.size ?? DEFAULT_SIZE

  return (
    <div
      class="relative flex shrink-0 items-center justify-center overflow-hidden rounded-full"
      style={{ width: `${displaySize()}px`, height: `${displaySize()}px` }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: `${displaySize()}px`, height: `${displaySize()}px`, "will-change": "transform" }}
      />
    </div>
  )
}
