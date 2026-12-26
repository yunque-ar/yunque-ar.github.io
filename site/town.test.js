import assert from 'node:assert/strict'
import { test } from 'node:test'

import { circle, destination } from './geo.js'
import { findTowns, labelOf, oddsOf, outlookOf, wordsOf } from './town.js'

const town = (name, province, people, lon = -64, lat = -31) => ({
  geometry: { coordinates: [lon, lat] }, properties: { name, people, capital: 0, country: 'AR', province },
})
const towns = [
  town('Buenos Aires', 'Ciudad de Buenos Aires', 13e6), town('Córdoba', 'Córdoba', 1.5e6), town('Río Cuarto', 'Córdoba', 150000),
  town('San Martín', 'Mendoza', 100000), town('Nueve de Julio', 'Buenos Aires', 40000), town('San Vicente', 'Misiones', 38247),
  town('San Martín', 'San Juan', 30000), town('San Vicente', 'Misiones', 29231), town('General Roca', 'Río Negro', 90000),
  { geometry: { coordinates: [-57.9, -31.4] }, properties: { name: 'Salto', people: 1e5, capital: 0, country: 'UY' } },
]
const found = (text) => findTowns(towns, text).map((t) => labelOf(t, towns))

test('a town is found without accents, capitals or its whole name', () => {
  assert.equal(found('cordo')[0], 'Córdoba, Córdoba')
  assert.deepEqual(found('RIO CU'), ['Río Cuarto, Córdoba'])
})

test('the province tells apart the towns that share a name, and can be typed too', () => {
  assert.deepEqual(found('san martin'), ['San Martín, Mendoza', 'San Martín, San Juan'])
  assert.deepEqual(found('san martin, mendoza'), ['San Martín, Mendoza'])
})

test('two towns with the same name in the same province show their people', () => {
  assert.deepEqual(found('san vicente'), ['San Vicente, Misiones (38.247 habitantes)', 'San Vicente, Misiones (29.231 habitantes)'])
})

test('numbers and usual short forms find the town', () => {
  assert.deepEqual(found('9 de julio'), ['Nueve de Julio, Buenos Aires'])
  assert.deepEqual(found('gral roca'), ['General Roca, Río Negro'])
  assert.deepEqual(found('caba'), ['Buenos Aires, Ciudad de Buenos Aires'])
})

const near = (name, province, country, people) => ({ geometry: { coordinates: [-55, -30] }, properties: { name, people, capital: 0, country, province } })
const abroad = [...towns, near('Torres', 'Rio Grande do Sul', 'BR', 38000), near('Santa Rosa', 'Misiones', 'PY', 20000), near('Santa Rosa', 'La Pampa', 'AR', 100), near('Santa Rosa', 'Rio Grande do Sul', 'BR', 70000)]
const foundAbroad = (text) => findTowns(abroad, text).map((t) => labelOf(t, abroad))

test('a town of a neighbour with its region is found, with its country, which can be typed too', () => {
  assert.deepEqual(foundAbroad('torres'), ['Torres, Rio Grande do Sul, Brasil'])
  assert.deepEqual(foundAbroad('santa rosa paraguay'), ['Santa Rosa, Misiones, Paraguay'])
})

test('among equal matches the Argentine towns come first', () => {
  assert.deepEqual(foundAbroad('santa rosa'), ['Santa Rosa, La Pampa', 'Santa Rosa, Rio Grande do Sul, Brasil', 'Santa Rosa, Misiones, Paraguay'])
})

test('nothing is searched with one letter, and towns without a region stay out', () => {
  assert.deepEqual(found('c'), [])
  assert.deepEqual(found('  '), [])
  assert.deepEqual(found('salto'), [])
})

const utc = '2026-12-22T22:50:00Z' // 19:50 in Argentina
const now = Date.parse(utc) + 15 * 60000
const home = { lat: -31, lon: -64 }
const kmWest = (km) => { const [lon, lat] = destination(home.lat, home.lon, 270, km); return { lat, lon } }
/** Some flashes that go together, as the page gets them. */
const flashesAt = ({ lat, lon }, count, bearing, speed) => [lon, lat, count, ...[Math.sin, Math.cos].map((part) => Math.round((speed ?? 0) * part(((bearing ?? 0) * Math.PI) / 180)))]
/** A storm with its top, a small active core and 40 flashes in it, at some km to the west of home. */
function storm(km, bearing, speed) {
  const { lat, lon } = kmWest(km)
  const cell = { id: `c${km}`, level: 'strong', lat, lon, bearing_deg: bearing, speed_kmh: speed, flashes: 90, area: [[lat, lon]], track: [[utc, lat, lon, -65, lat, lon, 90]] }
  return { cell, core: circle(lat, lon, 5), motion: { speed_kmh: speed, bearing_deg: bearing }, lightning: [flashesAt({ lat, lon }, 40, bearing, speed)] }
}
const dataOf = (...storms) => ({ image_utc: utc, cells: storms.map((s) => s.cell), cores: storms.map((s) => s.motion), lightning: storms.flatMap((s) => s.lightning), frames: [{ utc, cores: storms.map((s) => s.core) }] })
const outlook = (data, at = now) => outlookOf(data, home, at)
const say = (data, at = now) => wordsOf(outlook(data, at), 'Achiras', data.image_utc, at).join(' ')

test('a storm that heads for the town is coming, with its times counted from the image', () => {
  const data = dataOf(storm(58, 90, 60))
  const { kind, cell, minutes } = outlook(data)
  assert.deepEqual([kind, cell.id, minutes], ['coming', 'c58', 40]) // it is 18 km away by then
  assert.match(say(data), /va hacia Achiras/)
  assert.match(say(data), /entre las 20:10 y las 21:00/) // from 20 minutes before 20:30 to 30 after it
})

test('the first arrival counts, and a time that is still ahead is told as a window', () => {
  const data = dataOf(storm(75, 90, 60), storm(65, 90, 60))
  assert.deepEqual([outlook(data).cell.id, outlook(data).minutes], ['c65', 50])
  assert.match(say(dataOf(storm(75, 90, 60))), /entre las 20:30 y las 21:20/)
})

test('a storm that should be there by now is told so, not with a time that has passed', () => {
  const data = dataOf(storm(28, 90, 60))
  assert.equal(outlook(data).minutes, 10)
  assert.match(say(data, Date.parse(utc) + 45 * 60000), /Ya podría haber llegado/)
})

test('a storm over the town or next to it is not coming: it is here', () => {
  assert.equal(outlook(dataOf(storm(15, 90, 60))).kind, 'here')
  const large = storm(0, 90, 60)
  assert.equal(outlook(dataOf({ ...large, core: circle(home.lat, home.lon, 40) })).kind, 'here') // inside a large core, far from its edge
})

test('a storm that goes elsewhere, is still or has no course yet is only near', () => {
  for (const [bearing, speed] of [[270, 60], [0, 60], [90, 2], [null, null]]) {
    const data = dataOf(storm(50, bearing, speed))
    const { kind, km } = outlook(data)
    assert.deepEqual([kind, Math.round(km)], ['near', 45])
    assert.match(say(data), /a 45 km al oeste de Achiras/)
  }
  assert.match(say(dataOf(storm(50, 0, 60))), /Su rumbo no pasa por ahí/)
  assert.match(say(dataOf(storm(50, 90, 2))), /Casi no se mueve/)
  assert.match(say(dataOf(storm(50, null, null))), /Todavía no se sabe hacia dónde va/)
})

test('the lightning goes its own way, not that of the arrow of its cell', () => {
  const own = (one, bearing) => dataOf({ ...one, lightning: [flashesAt(kmWest(60), 40, bearing, 60)] })
  assert.deepEqual([outlook(own(storm(60, 0, 60), 90)).kind, outlook(own(storm(60, 0, 60), 90)).cell.id], ['coming', 'c60'])
  assert.equal(outlook(own(storm(60, 90, 60), 0)).kind, 'near')
})

test('lightning too scattered for a core comes too, and little of it only may', () => {
  const loose = (...counts) => ({ ...dataOf(), lightning: counts.map((count) => flashesAt(kmWest(58), count, 90, 60)) })
  // It is closer than 20 km from the minute 40 to the 60, so each flash counts three times.
  assert.deepEqual([outlook(loose(1, 2)).kind, outlook(loose(1, 2)).flashes, outlook(loose(1, 2)).minutes], ['coming', 9, 40])
  assert.deepEqual([outlook(loose(1)).kind, outlook(loose(1)).flashes], ['may', 3])
  assert.match(say(loose(1)), /Podrían llegar rayos a Achiras/)
})

test('six flashes are coming and five only may, and one that stays close counts at every step', () => {
  const answer = (km, count, speed) => {
    const { kind, flashes } = outlook({ ...dataOf(), lightning: [flashesAt(kmWest(km), count, 90, speed)] })
    return [kind, flashes]
  }
  // From 78 km it is closer than 20 km only at the minute 60.
  assert.deepEqual([answer(78, 5, 60), answer(78, 6, 60)], [['may', 5], ['coming', 6]])
  assert.deepEqual(answer(17, 1, 0), ['coming', 6])
})

test('lightning next to the town is here, with a core or without it', () => {
  const data = { ...dataOf(), lightning: [flashesAt(kmWest(10), 1, 270, 60)] }
  assert.equal(outlook(data).kind, 'here')
  assert.match(say(data), /Hay rayos en Achiras o a menos de 15 km/)
  assert.equal(outlook({ ...data, lightning: [flashesAt(kmWest(17), 1, 90, 60)] }).kind, 'may')
})

test('where the lightning is goes with the answer, for the map and the alarms', () => {
  for (const [km, kind] of [[60, 'coming'], [10, 'here']]) {
    const found = outlook({ ...dataOf(), lightning: [flashesAt(kmWest(km), 20, 90, 60), flashesAt(kmWest(400), 20, 90, 60)] })
    const { lat, lon } = kmWest(km)
    assert.deepEqual([found.kind, found.line], [kind, [[lon, lat]]])
  }
})

test('under the cloud of a storm whose lightning is elsewhere, it says so', () => {
  const far = storm(90, 0, 60)
  const wide = { ...far, cell: { ...far.cell, area: [[home.lat, home.lon], ...far.cell.area] } }
  assert.equal(outlook(dataOf(wide)).kind, 'under')
  assert.equal(outlook(dataOf(wide)).cell.id, 'c90')
  assert.equal(outlook(dataOf({ ...wide, cell: { ...wide.cell, flashes: 0 } })).kind, 'clear')
})

test('where the satellite hardly sees lightning, it does not guess', () => {
  const kind = (lat) => outlookOf(dataOf(), { lat, lon: -68 }, now).kind
  assert.deepEqual([kind(-54.8), kind(-51.6)], ['south', 'clear'])
})

test('how often each answer was followed by lightning, only for those that look ahead', () => {
  const times = [6, 29, 30, 99, 100, 900].map((flashes) => oddsOf({ kind: 'coming', flashes }).match(/(\d) de cada 10 veces/)[1])
  assert.deepEqual(times, ['6', '6', '7', '7', '9', '9'])
  assert.match(oddsOf({ kind: 'may', flashes: 3 }), /^En ocho noches de prueba, 4 de cada 10 veces/)
  assert.match(oddsOf({ kind: 'under' }), /1 de cada 10 veces/)
  assert.match(oddsOf({ kind: 'near' }), /2 de cada 10 veces/)
  assert.deepEqual(['here', 'late', 'blind'].map((kind) => oddsOf({ kind })), [null, null, null])
})

test('far from every storm it says until when, and never that there is no risk', () => {
  for (const data of [dataOf(), dataOf(storm(300, 90, 60))]) {
    assert.equal(outlook(data).kind, 'clear')
    assert.match(say(data), /antes de las 20:50/)
    assert.match(say(data), /puede nacer/)
  }
})

test('without lightning data or with a late image it does not guess', () => {
  const data = dataOf(storm(60, 90, 60))
  assert.equal(outlook({ ...data, frames: [{ utc, cores: null }] }).kind, 'blind')
  assert.equal(outlook({ ...data, frames: [{ utc }] }).kind, 'blind')
  assert.equal(outlook({ ...data, lightning: undefined }).kind, 'blind') // data of before it was published
  assert.equal(outlook(data, Date.parse(utc) + 61 * 60000).kind, 'late')
})
