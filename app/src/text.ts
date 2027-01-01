/**
 * Turns plain text files into chapters and paragraphs.
 *
 * Saved places point into this structure, so changing how text is split
 * moves the places already saved in TXT books.
 */
export interface TextSection { title: string | null; paragraphs: string[] }

const CYRILLIC = ['windows-1251', 'koi8-u', 'ibm866']
const SECTION_LENGTH = 60_000

export function decodeText(bytes: Uint8Array): string {
  const starts = (...mark: number[]) => mark.every((b, i) => bytes[i] === b)
  if (starts(0xff, 0xfe)) return new TextDecoder('utf-16le').decode(bytes)
  if (starts(0xfe, 0xff)) return new TextDecoder('utf-16be').decode(bytes)

  const utf8 = new TextDecoder().decode(bytes)
  const broken = count(utf8, /\ufffd/g)
  // A few damaged characters in an otherwise valid file still mean UTF-8.
  if (!broken || broken < count(utf8, /[^\x00-\x7f]/g) * 0.02) return utf8

  const high = bytes.reduce((n, b) => n + (b >= 0x80 ? 1 : 0), 0)
  const latin = bytes.reduce((n, b) => n + ((b | 0x20) >= 0x61 && (b | 0x20) <= 0x7a ? 1 : 0), 0)
  if (high < latin * 0.15) return new TextDecoder('windows-1252').decode(bytes)

  const sample = bytes.subarray(0, 100_000)
  const best = CYRILLIC
    .map(encoding => ({ encoding, score: score(new TextDecoder(encoding).decode(sample)) }))
    .reduce((a, b) => b.score > a.score ? b : a)
  return new TextDecoder(best.encoding).decode(bytes)
}

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

/** How much the text looks like Russian or Ukrainian. Wrong encodings give odd letters and CAPITALS mid-word. */
function score(text: string) {
  return count(text, /[оеаиінтсрвлкмдпу]/g) * 2
    + count(text, /[а-яёіїєґ]/g)
    - count(text, /[а-яёіїєґ][А-ЯЁІЇЄҐ]/g) * 4
    - count(text, /[^\x00-\x7fа-яёіїєґА-ЯЁІЇЄҐ«»„“”‘’—–…№\u00a0]/g) * 3
}

const NUMBER = String.raw`(?:\d+|[IVXLCDMХІ]+)`
const HEADING = new RegExp(
  String.raw`^(?:(?:глава|розділ|часть|частина|раздел|книга|chapter|part|book)\s+${NUMBER}(?:[.:)\s].*)?`
  + String.raw`|(?:глава|розділ|chapter)\s[^.,;!?]*`
  + String.raw`|(?:пролог|эпилог|епілог|prologue|epilogue)\.?)$`, 'i')

export function parseText(text: string): TextSection[] {
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|[\n\r\f]/)
  const sections: TextSection[] = [{ title: null, paragraphs: [] }]
  let length = 0
  for (const paragraph of isHardWrapped(lines) ? joinLines(lines) : lines.map(l => l.trim()).filter(Boolean)) {
    const heading = paragraph.length <= 80 && HEADING.test(paragraph)
    if (heading || length > SECTION_LENGTH) {
      sections.push({ title: heading ? paragraph : null, paragraphs: [] })
      length = 0
    }
    if (!heading) sections.at(-1)!.paragraphs.push(paragraph)
    length += paragraph.length
  }
  const filled = sections.filter(s => s.title || s.paragraphs.length)
  return filled.length ? filled : sections.slice(0, 1)
}

/** True if the file was wrapped at a fixed width, as old text files often are. */
function isHardWrapped(lines: string[]) {
  const lengths = lines.map(l => l.trimEnd().length).filter(Boolean).sort((a, b) => a - b)
  if (lengths.length < 3) return false
  const at = (share: number) => lengths[Math.floor((lengths.length - 1) * share)]
  return at(0.95) <= 100 && at(0.5) >= 45
}

function joinLines(lines: string[]) {
  const paragraphs: string[] = []
  let open = false
  for (const line of lines) {
    const text = line.trim()
    if (!text) { open = false; continue }
    if (!open || /^(?: {2,}|\t)/.test(line) || HEADING.test(text)) paragraphs.push(text)
    else {
      const previous = paragraphs.pop()!
      paragraphs.push(/\p{L}-$/u.test(previous) ? previous.slice(0, -1) + text : `${previous} ${text}`)
    }
    open = !HEADING.test(text)
  }
  return paragraphs
}
