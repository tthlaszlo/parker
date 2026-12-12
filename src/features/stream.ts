import { el, show } from '../core/ui'
import type { Config } from '../types'

export function download(blob: Blob, filename: string) {
  const a = el('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}

async function destination(
  filename: string,
  type: string,
  signal: AbortSignal,
  limitMessage: string,
  open?: Config['openExport'],
): Promise<WritableStream<Uint8Array> | undefined> {
  if (open) return open(filename, signal)
  const browser = window as Window & {
    showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
  }
  if (browser.showSaveFilePicker && window.top === window) {
    const handle = await browser.showSaveFilePicker({ suggestedName: filename }).catch((error) => {
      if (error instanceof DOMException && error.name === 'AbortError') return undefined
      throw error
    })
    if (!handle) return
    signal.throwIfAborted()
    return handle.createWritable()
  }
  const parts: BlobPart[] = []
  let size = 0
  return new WritableStream<Uint8Array<ArrayBuffer>>({
    write(bytes) {
      size += bytes.byteLength
      if (size > 16 * 1024 * 1024) throw Error(limitMessage)
      parts.push(bytes)
    },
    close() {
      signal.throwIfAborted()
      download(new Blob(parts, { type }), filename)
    },
  })
}

export async function streamExport(
  format: string,
  columns: string[],
  batches: AsyncIterable<unknown[][]>,
  signal: AbortSignal,
  limitMessage: string,
  open?: Config['openExport'],
) {
  const csv = format === 'CSV'
  const output = await destination(
    csv ? 'export.csv' : 'export.json',
    csv ? 'text/csv' : 'application/json',
    signal,
    limitMessage,
    open,
  )
  if (!output) return
  const writer = output.getWriter()
  const abort = () => void writer.abort(signal.reason).catch(() => {})
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    const papa = csv ? (await import('papaparse')).default : undefined
    const encoder = new TextEncoder()
    const write = async (text: string) => {
      signal.throwIfAborted()
      await writer.write(encoder.encode(text))
      signal.throwIfAborted()
    }
    const options = { escapeFormulae: true }
    await write(
      papa ? papa.unparse([columns], options) : `{"columns":${JSON.stringify(columns)},"rows":[`,
    )
    let first = true
    for await (const rows of batches) {
      if (!rows.length) continue
      if (papa) {
        const cells = rows.map((row) => row.map((v) => (v == null ? '' : show(v))))
        await write(`\r\n${papa.unparse(cells, options)}`)
      } else {
        await write((first ? '' : ',') + JSON.stringify(rows).slice(1, -1))
        first = false
      }
    }
    if (!csv) await write(']}')
    signal.throwIfAborted()
    await writer.close()
  } catch (error) {
    await writer.abort(error).catch(() => {})
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
    writer.releaseLock()
  }
}
