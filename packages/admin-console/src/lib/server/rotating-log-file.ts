import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises"
import { dirname } from "node:path"

export class RotatingLogFile {
  constructor(
    private readonly path: string,
    private readonly maxBytes = 10 * 1024 * 1024,
    private readonly backups = 3,
  ) {}

  async write(lines: string[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    let bytes = await stat(this.path).then(
      (file) => file.size,
      () => 0,
    )
    for (const line of lines) {
      const size = Buffer.byteLength(line)
      if (size > this.maxBytes) throw new Error("Log entry exceeds file size limit")
      if (bytes + size > this.maxBytes) {
        await rm(`${this.path}.${this.backups}`, { force: true })
        for (let index = this.backups - 1; index >= 1; index--) {
          await rename(`${this.path}.${index}`, `${this.path}.${index + 1}`).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error
          })
        }
        await rename(this.path, `${this.path}.1`)
        bytes = 0
      }
      await appendFile(this.path, line)
      bytes += size
    }
  }
}
