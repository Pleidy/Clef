import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
type ImageInfo = { width: number; height: number; jpeg?: Buffer }
// Keep the working set bounded across resubscriptions. Never send a local path
// or ask the decoder to follow a user-supplied path.
const recent = new Map<string, ImageInfo>()
const maxPreview = 192 * 1024
export async function thumbnail(revision: string, read: () => Promise<Buffer>, widthLimit?: number): Promise<ImageInfo | undefined> {
  if (process.platform !== 'darwin') return
  const cached = recent.get(revision)
  if (cached) return cached
  const data = await read()
  if (!data.length) return
  const dir = await mkdtemp(join(tmpdir(), 'clef-preview-'))
  try {
    const source = join(dir, 'image')
    const dest = join(dir, 'small.jpg')
    await writeFile(source, data, { mode: 0o600 })
    const { stdout } = await run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'orientation', source], { timeout: 3000 })
    const width = Number(/pixelWidth: (\d+)/.exec(stdout)?.[1])
    const height = Number(/pixelHeight: (\d+)/.exec(stdout)?.[1])
    if (!width || !height || width * height > 80_000_000) return
    const result: ImageInfo = /orientation: [5-8]/.test(stdout) ? { width: height, height: width } : { width, height }
    if (widthLimit || data.length > 192 * 1024) {
      await run('/usr/bin/sips', ['-Z', String(widthLimit ?? 720), '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', source, '--out', dest], { timeout: 5000 })
      const jpeg = await readFile(dest)
      if (jpeg.length && jpeg.length <= maxPreview) result.jpeg = jpeg
    }
    if (recent.size >= 48) recent.delete(recent.keys().next().value!)
    recent.set(revision, result)
    return result
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
