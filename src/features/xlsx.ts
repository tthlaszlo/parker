import { strToU8, zip } from 'fflate'
import { show } from '../core/ui'
import { fileLabels } from '../messages/files'
export async function xlsx(
  columns: string[],
  batches: AsyncIterable<unknown[][]> | Iterable<unknown[][]>,
  signal: AbortSignal,
  l = fileLabels,
) {
  signal.throwIfAborted()
  if (columns.length > 16384) throw Error(l.worksheetSize)
  const ns = 'http://schemas.openxmlformats.org/',
    sheet = ns + 'spreadsheetml/2006/main',
    rel = ns + 'officeDocument/2006/relationships'
  const link = (type: string, target: string) =>
    strToU8(
      `<Relationships xmlns="${ns}package/2006/relationships"><Relationship Id="rId1" Type="${rel}/${type}" Target="${target}"/></Relationships>`,
    )
  const cell = (v: unknown) => {
    const s = v == null ? '' : show(v)
    if (s.length > 32767 || /[^\t\n\r\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(s))
      throw Error(l.excelCell)
    return (
      '<c t="inlineStr"><is><t xml:space="preserve">' +
      s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') +
      '</t></is></c>'
    )
  }
  // Bound the uncompressed worksheet, including XML markup and escaped text.
  const xml = new Uint8Array(8 * 1024 * 1024)
  const encoder = new TextEncoder()
  let offset = 0
  function append(text: string) {
    const { read, written } = encoder.encodeInto(text, xml.subarray(offset))
    if (read !== text.length) throw Error(l.worksheetSize)
    offset += written
  }
  function row(values: unknown[]) {
    append('<row>')
    for (const value of values) append(cell(value))
    append('</row>')
  }
  append(`<worksheet xmlns="${sheet}"><sheetData>`)
  row(columns)
  for await (const batch of batches) {
    signal.throwIfAborted()
    for (const values of batch) row(values)
  }
  append('</sheetData></worksheet>')
  signal.throwIfAborted()
  const files = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    ),
    '_rels/.rels': link('officeDocument', 'xl/workbook.xml'),
    'xl/workbook.xml': strToU8(
      `<workbook xmlns="${sheet}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': link('worksheet', 'worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml': xml.subarray(0, offset),
  }
  return new Promise<Blob>((resolve, reject) => {
    const terminate = zip(files, (err, data) => {
      signal.removeEventListener('abort', abort)
      if (err) reject(err)
      else resolve(new Blob([new Uint8Array(data)]))
    })
    function abort() {
      terminate()
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}
