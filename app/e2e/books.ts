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

export const fb2 = ({ title = 'Проверка', body = fb2Body(6, 14), extra = '', encoding = 'windows-1251' } = {}) =>
  `<?xml version="1.0" encoding="${encoding}"?><FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink"><description><title-info><author><first-name>Леся</first-name><last-name>Тестова</last-name></author><book-title>${title}</book-title><lang>ru</lang></title-info><document-info><id>1</id></document-info></description><body>${body}</body>${extra}</FictionBook>`

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGNQSDgARAwoFABLFQeBh2bdFAAAAABJRU5ErkJggg==', 'base64')

export const epub = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="b.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'b.opf': strToU8(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">x</dc:identifier><dc:title>Тестовий EPUB</dc:title><dc:creator>Автор Один</dc:creator><dc:language>uk</dc:language></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml" properties="scripted"/><item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c" href="c.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="a"/></spine></package>`),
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
