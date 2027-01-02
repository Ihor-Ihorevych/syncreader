import test from 'node:test'
import assert from 'node:assert/strict'
import { Pace, timeLeft, type Spot } from '../src/pace.ts'

const PAGE = 1000
const spot = (page: number, section = 0, length = 20_000): Spot => ({ section, start: page * PAGE, end: (page + 1) * PAGE, length, left: length - page * PAGE })
/** Reads pages one after another, each for so many seconds. */
function read(pace: Pace, seconds: number[], from = 0) {
  let at = 1_000_000
  pace.at(spot(from), at)
  for (const [i, s] of seconds.entries()) pace.at(spot(from + i + 1), at += s * 1000)
  return at
}
const ten = Array(10).fill(60)

test('knows the speed after ten pages, not before', () => {
  const pace = new Pace()
  read(pace, ten.slice(1))
  assert.equal(pace.minutes(5000), null)
  const other = new Pace()
  read(other, ten)
  assert.equal(other.minutes(5000), 5)
})

test('leafing and long pauses do not count', () => {
  const pace = new Pace()
  let at = read(pace, ten)
  for (let i = 11; i < 19; i++) pace.at(spot(i), at += 400) // leafing
  pace.at(spot(19), at += 3_600_000) // fell asleep
  assert.equal(pace.minutes(5000), 5)
})

test('jumps and turning back do not count', () => {
  const pace = new Pace()
  let at = read(pace, ten)
  pace.at(spot(2), at += 60_000)
  pace.at(spot(1), at += 60_000)
  pace.at(spot(15), at += 60_000)
  pace.at(spot(3, 4), at += 60_000)
  assert.equal(pace.minutes(5000), 5)
})

test('going on to the next chapter counts, and time away does not', () => {
  const pace = new Pace()
  let at = 0
  // Chapters of two and a half pages.
  for (let section = 0; section < 4; section++) for (let page = 0; page < 3; page++) {
    pace.at({ ...spot(page, section, 2500), end: Math.min(2500, (page + 1) * PAGE) }, at)
    at += page === 2 ? 30_000 : 60_000
  }
  assert.equal(Math.round(pace.minutes(5000)!), 5)
  pace.pause()
  pace.at(spot(3, 9), at += 100_000)
  assert.equal(Math.round(pace.minutes(5000)!), 5)
})

test('follows a change of speed, and survives a restart', () => {
  const pace = new Pace()
  read(pace, ten)
  const later = new Pace(JSON.parse(JSON.stringify(pace)))
  assert.equal(later.minutes(5000), 5)
  read(later, Array(150).fill(30).slice(0, 19))
  for (let i = 0; i < 8; i++) read(later, Array(19).fill(30))
  assert.ok(later.minutes(5000)! < 2.8, String(later.minutes(5000)))
  for (const broken of [null, 5, {}, { letters: 'x', ms: 1, pages: 50 }, { letters: 5, ms: 0, pages: 50 }])
    assert.equal(new Pace(broken).minutes(5000), null)
})

test('says it in words', () => {
  assert.equal(timeLeft(0.3), '1 min left in this chapter')
  assert.equal(timeLeft(1.2), '1 min left in this chapter')
  assert.equal(timeLeft(11.6), '12 min left in this chapter')
  assert.equal(timeLeft(59.8), '1 h left in this chapter')
  assert.equal(timeLeft(95), '1 h 35 min left in this chapter')
})
