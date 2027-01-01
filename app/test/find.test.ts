import test from 'node:test'
import assert from 'node:assert/strict'
import { excerpt, findAll } from '../src/reader/find.ts'

const found = (text: string, query: string) => findAll(text, query).map(({ start, end }) => text.slice(start, end))

test('finds words whatever their capitals, accents, ё, quotes and line breaks', () => {
  assert.deepEqual(found('Ёлка и елка, ЁЛКА.', 'елка'), ['Ёлка', 'елка', 'ЁЛКА'])
  assert.deepEqual(found('Café cafe', 'CAFÉ'), ['Café', 'cafe'])
  assert.deepEqual(found('первая\n   строка', 'первая строка'), ['первая\n   строка'])
  assert.deepEqual(found('It’s it\'s', "it's"), ['It’s', "it's"])
  assert.deepEqual(found('ко\u00adрова', 'корова'), ['ко\u00adрова'])
})
test('keeps letters apart that are not the same', () => {
  assert.deepEqual(found('мой мои', 'мой'), ['мой'])
  assert.deepEqual(found('її іі', 'її'), ['її'])
})
test('finds matches at the very end, and none for an empty search', () => {
  assert.deepEqual(found('the end', 'end'), ['end'])
  assert.deepEqual(found('the end', '  '), [])
  assert.deepEqual(found('aaaa', 'aa'), ['aa', 'aa'])
})
test('shows a match with some of the text around it', () => {
  const text = `${'слово '.repeat(30)}ВОТ${' дальше'.repeat(30)}`
  const at = text.indexOf('ВОТ')
  const { before, match, after } = excerpt(text, { start: at, end: at + 3 })
  assert.equal(match, 'ВОТ')
  assert.match(before, /^…\S.* $/); assert.match(after, /^ .*\S…$/)
  assert.deepEqual(excerpt('one\n two three', { start: 5, end: 8 }), { before: 'one ', match: 'two', after: ' three' })
})
