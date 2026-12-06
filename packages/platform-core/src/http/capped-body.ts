export async function readCappedText(response: Response, maxBytes: number): Promise<string | null> {
  const reader = response.body?.getReader()
  if (!reader) return ""
  const collected = await collect(reader, maxBytes, [], 0)
  if (collected === null) return null
  const joined = new Uint8Array(collected.size)
  collected.chunks.reduce((offset, chunk) => {
    joined.set(chunk, offset)
    return offset + chunk.byteLength
  }, 0)
  return new TextDecoder().decode(joined)
}

type Collected = { readonly chunks: readonly Uint8Array[]; readonly size: number }

type ChunkReader = {
  read(): Promise<{ done: true; value?: Uint8Array } | { done: false; value: Uint8Array }>
  cancel(): Promise<void>
}

async function collect(
  reader: ChunkReader,
  maxBytes: number,
  chunks: readonly Uint8Array[],
  size: number,
): Promise<Collected | null> {
  const { done, value } = await reader.read()
  if (done) return { chunks, size }
  const grown = size + value.byteLength
  if (grown > maxBytes) {
    await reader.cancel().catch(() => undefined)
    return null
  }
  return collect(reader, maxBytes, [...chunks, value], grown)
}
