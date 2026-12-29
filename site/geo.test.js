import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ageOf, before, byLevel, cellAt, circle, clock, coresOf, countByLevel, degrees, describe, destination, direction, factsOf, figuresOf, flashesOf, heightOf, heightText, isQuiet, isShrunk, openingOf, placeOf, positionsAt, reach, routeOf, scaleAt, stepOf, strayCoresOf, thenOf } from './geo.js'

const cell = {
  id: 'c0001', level: 'intense', lat: -31, lon: -64, area_km2: 5000, top_c: -72.4,
  trend: 'cooling', bearing_deg: 90, speed_kmh: 45, flashes: 532, flash_trend: 'rising',
  track: [['2026-12-22T22:40:00Z', -31, -64.08, -70, -31.1, -64.2, 0, true, 12.4], ['2026-12-22T22:50:00Z', -31, -64, -72.4, -31.1, -64.1, 532]],
}

test('destination travels the distance in the given direction', () => {
  const [lon, lat] = destination(-31, -64, 90, 45)
  assert.ok(Math.abs(lat + 31) < 0.01)
  assert.ok(Math.abs(lon + 64 - 45 / 95.31) < 0.005)
  assert.ok(Math.abs(destination(-31, -64, 180, 111.2)[1] + 32) < 0.01)
})

test('a circle is a closed ring at the given radius', () => {
  const ring = circle(-31, -64, 23)
  assert.deepEqual(ring[0], ring.at(-1))
  assert.ok(Math.abs(Math.max(...ring.map((p) => p[1])) + 31 - 23 / 111.2) < 0.01)
})

test('directions in words', () => {
  const words = [0, 45, 90, 135, 180, 225, 270, 315, 350].map(direction)
  assert.deepEqual(words, [
    'norte', 'noreste', 'este', 'sureste', 'sur', 'suroeste', 'oeste', 'noroeste', 'norte',
  ])
})

test('the text of a cell with an arrow', () => {
  assert.deepEqual(describe(cell), ['Celda intensa', 'Va al este a 45 km/h', 'Está creciendo: la nube se hace más alta'])
})

test('an hour later the movement is told in the past', () => {
  assert.deepEqual(describe(cell, true), ['Celda intensa', 'Iba al este a 45 km/h'])
  assert.deepEqual(describe({ ...cell, speed_kmh: 4 }, true), ['Celda intensa', 'Estaba casi quieta'])
})

test('the temperature keeps its decimal, so that it never contradicts the level', () => {
  assert.equal(degrees(-59.6), '−59,6 °C')
  assert.equal(degrees(-70), '−70,0 °C')
})

test('the text of a cell seen only once', () => {
  assert.deepEqual(describe({ ...cell, level: 'moderate', speed_kmh: null, bearing_deg: null, trend: null }), [
    'Celda moderada', 'Recién detectada: todavía sin rumbo',
  ])
})

test('the text of an almost still cell and of the other trends', () => {
  assert.deepEqual(describe({ ...cell, level: 'strong', speed_kmh: 4, trend: 'warming' }), [
    'Celda fuerte', 'Casi quieta', 'Puede estar debilitándose: la nube pierde altura',
  ])
  assert.equal(describe({ ...cell, trend: 'steady' })[2], 'Por ahora se mantiene igual de alta')
})

test('the age of the image warns after 30 minutes', () => {
  const at = (minutes) => ageOf('2026-12-22T22:50:00Z', Date.parse('2026-12-22T22:50:00Z') + minutes * 60000)
  assert.deepEqual(at(18), { text: 'hace 18 min', stale: false, expired: false })
  assert.deepEqual(at(30), { text: 'hace 30 min', stale: false, expired: false })
  assert.deepEqual(at(31), { text: 'hace 31 min', stale: true, expired: false })
  assert.deepEqual(at(68), { text: 'hace 1 h 8 min', stale: true, expired: true })
  assert.deepEqual(at(120), { text: 'hace 2 h', stale: true, expired: true })
  assert.deepEqual(at(3000), { text: 'hace 2 días', stale: true, expired: true })
  assert.deepEqual(at(-2), { text: 'hace 0 min', stale: false, expired: false })
})

test('clock shows Argentine time', () => {
  assert.equal(clock('2026-12-22T22:50:00Z'), '19:50')
  assert.equal(clock('2026-12-22T22:50:00Z', 30), '20:20')
})

test('cells per level', () => {
  assert.deepEqual(countByLevel([cell, cell, { ...cell, level: 'strong' }]), { intense: 2, strong: 1, moderate: 0 })
})

test('a height is told to half a kilometre, and only when there is one', () => {
  assert.deepEqual([12.4, 14, 15.8, null, undefined].map(heightText), ['12,5 km', '14 km', '16 km', '', ''])
})

test('a cell has the colour that its cloud has on the map', () => {
  assert.deepEqual([-51, -52, -59.9, -60, -67.9, -68, -90].map((top_c) => stepOf({ top_c })), [0, 1, 1, 2, 2, 3, 3])
})

test('the scale of heights is the one of the latitude of the storms in view', () => {
  const scale = [[-46, 9.9, 11, 12.1], [-34, 12.3, 13.5, 14.6], [-30, 12.4, 13.5, 14.6]]
  assert.deepEqual(scaleAt(scale, [-26, -31, -29], -50), [12.4, 13.5, 14.6])
  assert.deepEqual(scaleAt(scale, [], -47), [9.9, 11, 12.1]) // without storms, the middle of the map
  assert.equal(scaleAt(scale, [], -22), null) // too far to say
  assert.equal(scaleAt([], [-30], -30), null)
  assert.equal(scaleAt(undefined, [-30], -30), null) // data of an earlier version
})

test('positions of an earlier image come from the track', () => {
  assert.deepEqual(positionsAt([cell], '2026-12-22T22:40:00Z'), [{ cell, lat: -31, lon: -64.08, flashes: 0, height: 12.4 }])
  assert.deepEqual(positionsAt([cell], '2026-12-22T22:30:00Z'), [])
})

test('how long before the latest image a frame was taken', () => {
  assert.equal(before('2026-12-22T22:20:00Z', '2026-12-22T22:50:00Z'), '30 min antes')
  assert.equal(before('2026-12-22T21:00:00Z', '2026-12-22T22:50:00Z'), '1 h 50 min antes')
  assert.equal(before('2026-12-22T20:50:00Z', '2026-12-22T22:50:00Z'), '2 h antes')
  assert.equal(before('2026-12-22T22:50:00Z', '2026-12-22T22:50:00Z'), 'la última')
})

test('the reach of a cell ends at 30 and 60 minutes with the measured margins', () => {
  const [half, hour] = reach(cell, { 30: 23, 60: 40 })
  assert.deepEqual([half.min, half.km, hour.min, hour.km], [30, 23, 60, 40])
  assert.deepEqual(hour.point, destination(-31, -64, 90, 45))
})

test('while the arrow grows, its length and its margin grow together', () => {
  const [, hour] = reach(cell, { 30: 23, 60: 40 }, 0.5)
  assert.equal(hour.km, 20)
  assert.deepEqual(hour.point, destination(-31, -64, 90, 22.5))
})

test('the list groups the cells by level, the most intense first, and keeps the order by size', () => {
  const cells = [['a', 'strong'], ['b', 'intense'], ['c', 'moderate'], ['d', 'intense']].map(([id, level]) => ({ id, level }))
  assert.deepEqual(byLevel(cells).map(([level, some]) => [level, some.map((c) => c.id)]), [['intense', ['b', 'd']], ['strong', ['a']], ['moderate', ['c']]])
  assert.deepEqual(byLevel(cells.slice(0, 1)).map(([level]) => level), ['strong'])
})

test('after an hour the estimated positions are already in the past', () => {
  const at = (minutes) => ageOf('2026-12-22T22:50:00Z', Date.parse('2026-12-22T22:50:00Z') + minutes * 60000).expired
  assert.deepEqual([at(18), at(59), at(60), at(246)], [false, false, true, true])
})

test('the flashes of a cell in words', () => {
  const words = (flashes, flash_trend = null, expired = false) => flashesOf({ ...cell, flashes, flash_trend }, expired)
  assert.equal(words(4597, 'rising'), '4.597 rayos en 10 min, en aumento')
  assert.equal(words(532, 'steady'), '532 rayos en 10 min, estable')
  assert.equal(words(532, 'falling'), '532 rayos en 10 min, en baja')
  assert.equal(words(1), '1 rayo en 10 min')
  assert.equal(words(532, 'rising', true), 'Tenía 532 rayos en 10 min')
})

test('no flashes detected is not the same as no data', () => {
  assert.equal(flashesOf({ ...cell, flashes: 0, flash_trend: 'falling' }), 'Sin rayos detectados')
  assert.equal(flashesOf({ ...cell, flashes: null, flash_trend: null }), 'Sin datos de rayos')
  assert.deepEqual([0, null, undefined, 1].map(isQuiet), [true, false, false, false])
})

const wide = { ...cell, id: 'wide', lat: -31, lon: -64, area: [[-31, -64], [-31, -63.6], [-31, -63.2]] }
const other = { ...cell, id: 'other', lat: -31, lon: -62.6, area: [[-31, -62.9], [-31, -62.5]] }

test('a tap anywhere on the cloud belongs to its cell', () => {
  assert.equal(cellAt([wide, other], -31.1, -63.6)?.id, 'wide')
  assert.equal(cellAt([wide, other], -33, -63.6), null)
})

test('between two clouds the nearest one wins', () => {
  assert.equal(cellAt([wide, other], -31, -63.1)?.id, 'wide')
  assert.equal(cellAt([wide, other], -31, -62.95)?.id, 'other')
})

test('cells published without their area are not hit, and nothing breaks', () => {
  assert.equal(cellAt([cell], -31, -64), null)
  assert.equal(cellAt([{ ...cell, area: null }], -31, -64), null)
})

test('in an earlier image the cloud is where its centre was', () => {
  const moved = { ...wide, track: [['2026-12-22T22:40:00Z', -31, -66, -70, -31, -66, 0], ['2026-12-22T22:50:00Z', -31, -64, -72, -31, -64, 5]] }
  assert.equal(cellAt([moved], -31, -65.6, '2026-12-22T22:40:00Z')?.id, 'wide')
  assert.equal(cellAt([moved], -31, -63.2, '2026-12-22T22:40:00Z'), null)
  assert.equal(cellAt([moved], -31, -65.6, '2026-12-22T22:30:00Z'), null)
})

test('the route goes from the first image of the cell to the one on screen', () => {
  assert.deepEqual(routeOf(cell, '2026-12-22T22:50:00Z'), [[-64.08, -31], [-64, -31]])
  assert.deepEqual(routeOf(cell, '2026-12-22T22:40:00Z'), [[-64.08, -31]])
  assert.deepEqual(routeOf(cell, '2026-12-22T22:30:00Z'), [])
})

test('what a cell was like in an earlier image', () => {
  assert.equal(thenOf(cell, '2026-12-22T22:50:00Z'), 'A las 19:50: 532 rayos en 10 min')
  assert.equal(thenOf(cell, '2026-12-22T22:40:00Z'), 'A las 19:40: sin rayos detectados')
  assert.equal(thenOf({ ...cell, track: [['2026-12-22T22:40:00Z', -31, -64, -70, -31, -64]] }, '2026-12-22T22:40:00Z'), 'A las 19:40: sin datos de rayos')
  assert.equal(thenOf(cell, '2026-12-22T22:30:00Z'), 'A las 19:30: todavía no se había detectado')
})

const town = (name, lon, lat, people = 0, country = 'AR') => ({ geometry: { coordinates: [lon, lat] }, properties: { name, people, country } })

test('a cell is told by the nearest town that people know', () => {
  const towns = [town('Caserío', -64.05, -31, 300), town('Oncativo', -64.2, -31, 13000), town('Lejos', -66, -31, 90000)]
  assert.equal(placeOf(towns, -31, -64), 'a 19 km de Oncativo')
})

test('far from the known towns, the nearest one of any size', () => {
  const towns = [town('Caserío', -64.2, -31), town('Lejos', -66, -31, 90000)]
  assert.equal(placeOf(towns, -31, -64), 'a 19 km de Caserío')
})

test('over a town, and in another country', () => {
  assert.equal(placeOf([town('Salto', -57.96, -31.39, 104000, 'UY')], -31.39, -57.96), 'sobre Salto, Uruguay')
})

test('without a town within 150 km, or without the list, there is no place to tell', () => {
  assert.equal(placeOf([town('Lejos', -66, -31, 90000)], -31, -64), null)
  assert.equal(placeOf(null, -31, -64), null)
})

test('the page opens on the strong and intense cells, with the place where their arrows end', () => {
  const margins = { 30: 33, 60: 53 }
  const weak = { ...cell, level: 'moderate', lat: -45 }
  const still = { ...cell, level: 'strong', lat: -35, speed_kmh: 1 }
  const points = openingOf([cell, weak, still], margins)
  assert.ok(points.every(([, lat]) => lat > -40))
  assert.ok(points.some(([lon, lat]) => lon === -64 && lat === -35))
  assert.ok(points.some(([lon]) => lon > -63.6)) // 45 km to the east
})

test('without strong cells there is nothing to open on', () => {
  assert.deepEqual(openingOf([{ ...cell, level: 'moderate' }], { 30: 33, 60: 53 }), [])
})

test('a phone that shows the page as on a computer, where every button is tiny', () => {
  const phone = { width: 448, height: 998 }
  assert.equal(isShrunk({ width: 980, height: 1940 }, phone), true)
  assert.equal(isShrunk({ width: 448, height: 860 }, phone), false)
  assert.equal(isShrunk({ width: 998, height: 380 }, phone), false) // on its side, in browsers that turn the screen or not
  assert.equal(isShrunk({ width: 998, height: 380 }, { width: 998, height: 448 }), false)
  assert.equal(isShrunk({ width: 800, height: 1200 }, { width: 800, height: 1280 }), false) // a tablet
  assert.equal(isShrunk({ width: 2732, height: 1300 }, { width: 1366, height: 768 }), false) // a laptop with the page at 50 %
})

test('how high the cloud reaches, to half a kilometre', () => {
  assert.equal(heightOf({ height_km: 16.3 }), 'La nube llega a unos 16,5 km de altura')
  assert.equal(heightOf({ height_km: 12 }), 'La nube llega a unos 12 km de altura')
  assert.equal(heightOf({ height_km: 16.3 }, true), 'La nube llegaba a unos 16,5 km de altura')
  assert.equal(heightOf({ height_km: null }), null)
  assert.equal(heightOf({}), null) // data of an earlier version
})

test('a cloud past the tropopause says so in plain words, and only with a clear difference in a storm', () => {
  const past = { level: 'intense', height_km: 17, top_c: -80, tropopause_c: -75, flashes: 40 }
  const words = 'supera el techo habitual de las tormentas'
  assert.equal(heightOf(past), `La nube llega a unos 17 km de altura: ${words}`)
  assert.equal(heightOf({ ...past, flashes: null }), `La nube llega a unos 17 km de altura: ${words}`)
  assert.equal(heightOf({ ...past, height_km: null }), `La nube ${words}`)
  assert.equal(heightOf(past, true), 'La nube llegaba a unos 17 km de altura: superaba el techo habitual de las tormentas')
  for (const usual of [{ top_c: -79.9 }, { level: 'moderate', flashes: null }, { tropopause_c: null }, { tropopause_c: undefined }]) {
    assert.equal(heightOf({ ...past, ...usual }), 'La nube llega a unos 17 km de altura')
  }
})

const storm = { ...cell, level: 'intense', speed_kmh: 49, bearing_deg: 90, trend: 'warming', flashes: 12, flash_trend: 'steady', height_km: 16.8 }
const figures = (changes, expired) => figuresOf({ ...storm, ...changes }, expired).map(({ figure, words }) => `${figure} / ${words}`)

test('the card opens with three figures: the course, the height and the flashes', () => {
  assert.deepEqual(figures(), ['49 km/h / al este', '17 km / de altura', '12 rayos / en 10 min, estable'])
  assert.deepEqual(figuresOf(storm).map(({ icon, turn, step }) => [icon, turn, step]), [['arrow', 90, undefined], [undefined, undefined, 3], ['bolt', undefined, undefined]])
  assert.deepEqual(figures({ flashes: 1, flash_trend: null }).at(-1), '1 rayo / en 10 min')
  assert.deepEqual(figures({}, true), ['49 km/h / iba al este', '17 km / de altura', '12 rayos / en 10 min'])
})

test('the figures of a card say so when something is not known', () => {
  assert.deepEqual(figures({ speed_kmh: null, bearing_deg: null, height_km: null, flashes: null }), ['Sin rumbo / recién detectada', 'Sin datos / de rayos'])
  assert.deepEqual(figures({ speed_kmh: 3 })[0], 'Casi quieta / menos de 5 km/h')
  assert.deepEqual(figures({ speed_kmh: 138, flashes: 0 }), ['Rumbo / poco confiable', '17 km / de altura', 'Sin rayos / detectados'])
  assert.equal(figuresOf({ ...storm, speed_kmh: 3 })[0].icon, 'dot')
})

test('a card tells the rest in plain words', () => {
  const facts = factsOf(storm)
  assert.deepEqual(facts.map(({ icon, text }) => [icon, text]), [['cloud', 'Cumulonimbus: nube de tormenta'], ['down', 'Puede estar debilitándose: la nube pierde altura']])
  for (const { text } of facts) assert.doesNotMatch(text, /NOAA|GOES|°C|tropopausa/)
  assert.deepEqual(factsOf({ ...storm, top_c: -80, tropopause_c: -75 })[1], { icon: 'height', tone: 'level', text: 'La nube llega a unos 17 km de altura: supera el techo habitual de las tormentas' })
  assert.deepEqual(factsOf({ ...storm, trend: null, flashes: null }), [])
})

test('that a cloud may not be a storm stays in view, without unfolding the card', () => {
  assert.deepEqual(factsOf({ ...storm, flashes: 0, trend: null }), [{ icon: 'cloud', tone: 'plain', text: 'Nube alta sin rayos: puede no ser tormenta', first: true }])
  assert.equal(factsOf(storm)[0].first, false)
})

test('a cloud without flashes that seems to go over 100 km/h gets no course', () => {
  const fast = { ...cell, speed_kmh: 138, flashes: 0 }
  assert.equal(describe(fast)[1], 'Rumbo poco confiable')
  assert.equal(describe(fast, true)[1], 'Rumbo poco confiable')
  assert.equal(figuresOf(fast)[0].icon, 'dot')
  assert.deepEqual(openingOf([fast], { 30: 40, 60: 62 }), [[fast.lon, fast.lat]])
  // With flashes, without data of them, or up to 100 km/h, the course stays.
  for (const kept of [{ flashes: 3 }, { flashes: null }, { speed_kmh: 100 }]) {
    assert.match(describe({ ...fast, ...kept })[1], /^Va al este a 1[03]/)
  }
})

test('how many active cores the image has, and nothing without lightning data', () => {
  assert.equal(coresOf([[], []]), '2 núcleos activos')
  assert.equal(coresOf([[]]), '1 núcleo activo')
  assert.equal(coresOf([]), '0 núcleos activos')
  assert.equal(coresOf(null), null)
  assert.equal(coresOf(undefined), null) // an image of an earlier version
})

test('the active cores of a cloud that are not the one of its point have no arrow of their own', () => {
  const wide = { ...cell, area: [[-31, -64], [-30.7, -64.2], [-30.4, -64.4], [-30.1, -64.6], [-29.8, -64.8]] }
  const other = { ...cell, id: 'c0002', lat: -35, lon: -60, area: [[-35, -60]], track: cell.track.map(([utc]) => [utc, -35, -60, -70, -35, -60, 9]) }
  const [own, near, far, farther, theirs] = [circle(-31, -64, 12), circle(-31.3, -64, 8), circle(-29.8, -64.8, 12), circle(-30.4, -64.4, 8), circle(-35.6, -60, 12)]
  const said = (cores, chosen = wide) => strayCoresOf(chosen, [wide, other], cores)?.text ?? null
  assert.equal(said([own, near, theirs]), null)
  assert.equal(said([own, far, theirs]), 'Hay otra zona de rayos sin flecha propia: su rumbo puede ser distinto.')
  assert.equal(said([own, far, farther]), 'Hay otras 2 zonas de rayos sin flecha propia: su rumbo puede ser distinto.')
  assert.equal(said([far], { ...wide, speed_kmh: null }), null) // it has no arrow yet: there is nothing to compare
  assert.equal(said(null), null) // no lightning data
})
