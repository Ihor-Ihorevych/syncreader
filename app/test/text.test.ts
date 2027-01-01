import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeText, parseText } from '../src/text.ts'

const RU = 'Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему. Всё смешалось в доме Облонских.'
const UK = 'Реве та стогне Дніпр широкий, сердитий вітер завива, додолу верби гне високі, горами хвилю підійма. Її ґанок — "тут".'

/** Encodes by looking each character up in the decoder's own table. */
function encode(text: string, encoding: string) {
  const decoder = new TextDecoder(encoding)
  const table = new Map(Array.from({ length: 256 }, (_, i) => [decoder.decode(Uint8Array.of(i)), i]))
  return Uint8Array.from(text, c => table.get(c) ?? assert.fail(`${c} is not in ${encoding}`))
}

test('old Cyrillic encodings are recognised', () => {
  for (const encoding of ['windows-1251', 'koi8-u', 'ibm866'])
    assert.equal(decodeText(encode(RU, encoding)), RU, encoding)
  assert.equal(decodeText(encode(UK, 'windows-1251')), UK)
})

test('short Cyrillic text is recognised too', () => {
  assert.equal(decodeText(encode('Привет, мир!', 'windows-1251')), 'Привет, мир!')
})

test('UTF-8 and UTF-16 are read, with or without a mark', () => {
  const utf8 = new TextEncoder().encode(UK)
  assert.equal(decodeText(utf8), UK)
  assert.equal(decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, ...utf8)), UK)
  assert.equal(decodeText(Uint8Array.of(0xff, 0xfe, ...new Uint8Array(Buffer.from(UK, 'utf16le')))), UK)
})

test('one damaged byte does not turn a UTF-8 book into gibberish', () => {
  const bytes = new TextEncoder().encode(RU.repeat(20))
  bytes[100] = 0xff
  assert.ok(decodeText(bytes).endsWith(RU))
})

test('western text keeps its accents', () => {
  const text = 'The café served crème brûlée to naïve guests all evening long, and everyone was happy about it.'
  assert.equal(decodeText(encode(text, 'windows-1252')), text)
})

test('each line is a paragraph when lines are long', () => {
  const [section] = parseText(`${RU}\r\n${UK}\r\n\r\n${RU}`)
  assert.deepEqual(section, { title: null, paragraphs: [RU, UK, RU] })
})

test('hard-wrapped lines are joined back into paragraphs', () => {
  const text = `  Все счастливые семьи похожи друг на друга, каждая несчаст-
ливая семья несчастлива по-своему. Всё смешалось в доме Облонских.
Жена узнала, что муж был в связи с бывшею в их доме француженкою.
  Положение это продолжалось уже третий день и мучительно чувство-
валось и самими супругами, и всеми членами семьи, и домочадцами.`
  const [{ paragraphs }] = parseText(text)
  assert.equal(paragraphs.length, 2)
  assert.match(paragraphs[0], /каждая несчастливая семья .* Облонских\. Жена узнала/)
  assert.match(paragraphs[1], /^Положение .* чувствовалось и самими/)
})

test('chapter headings start sections; ordinary sentences do not', () => {
  const sections = parseText(`Вступ\n\nГлава 1\n${RU}\nГлава семьи вошёл.\nЧасть людей ушла\nРОЗДІЛ ІІ. Дорога\n${UK}\nЭпилог\nКонец.`)
  assert.deepEqual(sections.map(s => s.title), [null, 'Глава 1', 'РОЗДІЛ ІІ. Дорога', 'Эпилог'])
  assert.deepEqual(sections[1].paragraphs, [RU, 'Глава семьи вошёл.', 'Часть людей ушла'])
})

test('a long text without chapters is split, losing nothing', () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `${i} ${RU}`)
  const sections = parseText(lines.join('\n'))
  assert.ok(sections.length > 2)
  assert.deepEqual(sections.flatMap(s => s.paragraphs), lines)
})

test('an empty file still gives one section', () => {
  assert.deepEqual(parseText(' \n\n'), [{ title: null, paragraphs: [] }])
})
