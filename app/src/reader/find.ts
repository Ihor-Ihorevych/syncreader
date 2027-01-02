/** A stretch of text, as offsets. */
export interface Span { start: number; end: number }

const QUOTES: Record<string, string> = { '’': "'", '‘': "'", 'ʼ': "'", '“': '"', '”': '"', '„': '"', '«': '"', '»': '"' }
/** Letters of their own, although Unicode can write them as another letter with a mark. */
const WHOLE = 'йїґў'

const known = new Map<string, string>()
/** One letter without what a search should overlook: capitals, accents, kinds of quotes. Empty if it is invisible. */
function fold(letter: string) {
  let plain = known.get(letter)
  if (plain === undefined) known.set(letter, plain = work(letter))
  return plain
}
function work(letter: string) {
  if (/\s/.test(letter)) return ' '
  if (letter === '\u00ad' || letter === '\u200b') return ''
  const lower = letter.toLowerCase()
  return QUOTES[lower] ?? (WHOLE.includes(lower) ? lower : lower.normalize('NFD').replace(/\p{M}/gu, ''))
}

/** The text with that left out and every gap as one space, and where each of its letters was. */
function folded(text: string) {
  const out: string[] = [], at: number[] = []
  let gap = false
  for (let i = 0; i < text.length; i++) {
    const plain = fold(text[i])
    if (plain === ' ' && gap) continue
    if (plain) gap = plain === ' '
    for (let k = 0; k < plain.length; k++) { out.push(plain[k]); at.push(i) }
  }
  return { out: out.join(''), at }
}

export function findAll(text: string, query: string): Span[] {
  const needle = folded(query).out.trim()
  if (!needle) return []
  const { out, at } = folded(text)
  const spans: Span[] = []
  for (let i = out.indexOf(needle); i >= 0; i = out.indexOf(needle, i + needle.length))
    spans.push({ start: at[i], end: at[i + needle.length - 1] + 1 })
  return spans
}

const AROUND = 50

export function excerpt(text: string, { start, end }: Span) {
  const tidy = (part: string) => part.replace(/\s+/g, ' ')
  const before = tidy(text.slice(Math.max(0, start - AROUND * 2), start)), after = tidy(text.slice(end, end + AROUND * 2))
  return {
    before: before.length > AROUND ? `…${before.slice(-AROUND).replace(/^\S*\s/, '')}` : before.trimStart(),
    match: tidy(text.slice(start, end)),
    after: after.length > AROUND ? `${after.slice(0, AROUND).replace(/\s\S*$/, '')}…` : after.trimEnd(),
  }
}

const INLINE = /^(a|abbr|b|big|cite|code|del|dfn|em|font|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|tt|u|var)$/i

/** All the text of a page, with a line break wherever a paragraph or the like ends. */
export class PageText {
  text = ''
  #nodes: { node: Text; start: number }[] = []

  constructor(root: Node) { this.#walk(root) }

  #walk(parent: Node) {
    for (const node of parent.childNodes) {
      if (node.nodeType === 3 || node.nodeType === 4) {
        this.#nodes.push({ node: node as Text, start: this.text.length })
        this.text += (node as Text).data
      } else if (node.nodeType === 1 && !/^(script|style|title)$/i.test((node as Element).localName)) {
        const block = !INLINE.test((node as Element).localName)
        if (block) this.#break()
        this.#walk(node)
        if (block) this.#break()
      }
    }
  }
  #break() { if (this.text && !this.text.endsWith('\n')) this.text += '\n' }

  /** Where in `text` this point of the page is. */
  at(node: Node, offset: number) {
    const own = this.#nodes.find(n => n.node === node)
    if (own) return own.start + offset
    const range = node.ownerDocument!.createRange()
    range.setStart(node, offset)
    return this.#nodes.find(n => range.comparePoint(n.node, 0) >= 0)?.start ?? this.text.length
  }

  range({ start, end }: Span) {
    const nodeAt = (offset: number) => this.#nodes.findLast(n => n.start <= offset)!
    const from = nodeAt(start), to = nodeAt(end - 1)
    const range = from.node.ownerDocument.createRange()
    range.setStart(from.node, Math.min(start - from.start, from.node.length))
    range.setEnd(to.node, Math.min(end - to.start, to.node.length))
    return range
  }
}
