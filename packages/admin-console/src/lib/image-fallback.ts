export type FallbackImage = Pick<HTMLImageElement, "complete" | "decode" | "addEventListener" | "removeEventListener">

export function imageFallback(onFailure: () => void): (image: FallbackImage) => () => void {
  return (image) => {
    let attached = true
    const fail = (): void => {
      if (attached) onFailure()
    }
    image.addEventListener("error", fail)
    if (image.complete) image.decode().catch(fail)
    return () => {
      attached = false
      image.removeEventListener("error", fail)
    }
  }
}
