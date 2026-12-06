type StopTone = () => void
type PlayTone = (toneId: string) => StopTone | undefined

export function createToneAudition(playTone: PlayTone) {
  let sounding: StopTone | undefined

  const silence = () => {
    const stop = sounding
    sounding = undefined
    stop?.()
  }

  const audition = (toneId: string) => {
    silence()
    sounding = playTone(toneId)
  }

  return { audition, silence }
}
