import { crc32, deflateSync } from 'node:zlib'
import { zipSync, strToU8 } from 'fflate'

let seed = 7
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
const SYLLABLES = 'ка ро ли на ве то мы ша пу де жи хо ря зе бу щи ста гра вно лю'.split(' ')
const word = () => Array.from({ length: 1 + Math.floor(random() * 4) }, () => SYLLABLES[Math.floor(random() * SYLLABLES.length)]).join('')
export const words = (n: number) => Array.from({ length: n }, word).join(' ')

export function toBytes(text: string, encoding: string) {
  const decoder = new TextDecoder(encoding)
  const table = new Map(Array.from({ length: 256 }, (_, i) => [decoder.decode(Uint8Array.of(i)), i]))
  return Buffer.from(Uint8Array.from(text, c => table.get(c)!))
}

const fb2Body = (chapters: number, paragraphs: number) => Array.from({ length: chapters }, (_, c) =>
  `<section><title><p>Глава ${c + 1}</p></title>${Array.from({ length: paragraphs }, (_, p) =>
    `<p>${words(p % 7 === 6 ? 500 : 60)}.</p>`).join('')}</section>`).join('')

export const fb2 = ({ title = 'Проверка', body = fb2Body(6, 14), extra = '', encoding = 'windows-1251', author = 'Леся', series = '' } = {}) =>
  `<?xml version="1.0" encoding="${encoding}"?><FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink"><description><title-info><author><first-name>${author}</first-name><last-name>Тестова</last-name></author><book-title>${title}</book-title><lang>ru</lang>${series}</title-info><document-info><id>1</id></document-info><publish-info><sequence name="Большой роман" number="7"/></publish-info></description><body>${body}</body>${extra}</FictionBook>`

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGNQSDgARAwoFABLFQeBh2bdFAAAAABJRU5ErkJggg==', 'base64')

export const epub = ({ title = 'Тестовий EPUB', about = '' } = {}) => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="b.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'b.opf': strToU8(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">x</dc:identifier><dc:title>${title}</dc:title><dc:creator>Автор Один</dc:creator><dc:language>uk</dc:language>${about}</metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml" properties="scripted"/><item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c" href="c.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="a"/></spine></package>`),
  'c.png': PNG,
  'n.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="a.xhtml">Розділ</a></li></ol></nav></body></html>'),
  'a.xhtml': strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>a</title><style>body{color:#00f;background:#ff0;font-family:monospace}</style><script>top.hacked = 1</script></head><body><img src="http://tracker.example/pixel.png" onerror="top.hacked = 2"/>${Array.from({ length: 40 }, () => `<p>${words(60)}</p>`).join('')}</body></html>`),
}))

/** A PDF where every page shows its number, with an outline entry for page 20. */
export function pdf(pages: number) {
  const objects = ['<</Type/Catalog/Pages 2 0 R/Outlines 4 0 R>>', '', '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    '<</Type/Outlines/First 5 0 R/Last 5 0 R/Count 1>>', '']
  const kids: string[] = []
  for (let n = 1; n <= pages; n++) {
    const text = `BT /F 90 Tf 60 400 Td (Page ${n}) Tj ET`
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 420 595]/Resources<</Font<</F 3 0 R>>>>/Contents ${objects.length + 2} 0 R>>`,
      `<</Length ${text.length}>>stream\n${text}\nendstream`)
    kids.push(`${objects.length - 1} 0 R`)
  }
  objects[1] = `<</Type/Pages/Count ${pages}/Kids[${kids.join(' ')}]>>`
  objects[4] = `<</Title(Twentieth)/Parent 4 0 R/Dest[${kids[Math.min(19, pages - 1)]}/Fit]>>`
  let out = '%PDF-1.7\n'
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj${body}endobj\n`; return at })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  return Buffer.from(`${out}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`)
}

/** A Kindle book in the old format, with one chapter for each text. */
export function mobi({ title = 'Киндл', chapters = [words(2500), words(2500)], locked = false } = {}) {
  const text = Buffer.from(`<html><head><guide></guide></head><body>${chapters.map((c, i) => `<h2>Глава ${i + 1}</h2><p>${c}</p>`).join('<mbp:pagebreak/>')}</body></html>`)
  const parts: Buffer[] = []
  for (let i = 0; i < text.length; i += 4096) parts.push(text.subarray(i, i + 4096))
  const field = (type: number, value: string) => {
    const data = Buffer.from(value), head = Buffer.alloc(8)
    head.writeUInt32BE(type, 0); head.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([head, data])
  }
  const fields = [field(100, 'Автор Два'), field(503, title)]
  const extra = Buffer.alloc(12)
  extra.write('EXTH', 0); extra.writeUInt32BE(12 + fields.reduce((n, f) => n + f.length, 0), 4); extra.writeUInt32BE(fields.length, 8)
  const name = Buffer.from(title), head = Buffer.alloc(248)
  head.writeUInt16BE(1, 0); head.writeUInt32BE(text.length, 4); head.writeUInt16BE(parts.length, 8); head.writeUInt16BE(4096, 10); head.writeUInt16BE(locked ? 2 : 0, 12)
  head.write('MOBI', 16); head.writeUInt32BE(232, 20); head.writeUInt32BE(2, 24); head.writeUInt32BE(65001, 28); head.writeUInt32BE(6, 36)
  const first = Buffer.concat([head, extra, ...fields, name])
  first.writeUInt32BE(first.length - name.length, 84); first.writeUInt32BE(name.length, 88); first[95] = 25
  first.writeUInt32BE(parts.length + 1, 108); first.writeUInt32BE(0x40, 128); first.writeUInt32BE(0xffffffff, 244)
  const records = [first, ...parts, Buffer.from([0xe9, 0x8e, 0x0d, 0x0a])], start = Buffer.alloc(78 + records.length * 8 + 2)
  start.write('book', 0); start.write('BOOKMOBI', 60); start.writeUInt16BE(records.length, 76)
  let at = start.length
  records.forEach((record, i) => { start.writeUInt32BE(at, 78 + i * 8); at += record.length })
  return Buffer.concat([start, ...records])
}

/** A picture in one colour. */
export function png(width: number, height: number, rgb: number[]) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2
  const row = Buffer.from([0, ...Array.from({ length: width }, () => rgb).flat()])
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}

/** Three pages, red, green and blue, whose names only sort right as numbers, with files that are no pages. */
export const comic = () => Buffer.from(zipSync({
  'Vol 1/10.PNG': png(300, 450, [0, 0, 255]), 'Vol 1/2.png': png(600, 450, [0, 255, 0]), 'Vol 1/1.png': png(300, 450, [255, 0, 0]),
  '__MACOSX/Vol 1/._1.png': strToU8('junk'), 'ComicInfo.xml': strToU8('<ComicInfo><Title>x</Title></ComicInfo>'),
}))
