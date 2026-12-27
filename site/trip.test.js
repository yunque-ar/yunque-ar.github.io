import assert from 'node:assert/strict'
import { test } from 'node:test'

import { destination } from './geo.js'
import { alertsOnWay, alertsToTell, atPace, canFollow, departureOf, freeOf, hasArrived, hoursOf, lengthOf, offOf, paceAt, paceOf, placeOn, pointsOf, roadBetween, signsOf, stayOf, stormsOnWay, tripAlarmsOf, tripOddsOf, wordsOfTrip } from './trip.js'

const IMAGE = '2026-12-23T20:00:00Z'
const NOW = Date.parse('2026-12-23T20:15:00Z') // 17:15 in Argentina
const MIN = 60000
const at = (min) => Date.parse(IMAGE) + min * MIN
// East along the parallel of 32° S, 100 km in each hour, from 64° W.
const place = (km) => { const [lon, lat] = destination(-32, -64, 90, km); return { lat, lon } }
const road = Array.from({ length: 41 }, (_, i) => place(i * 10)).map(({ lat, lon }) => [lon, lat])
const route = { geometry: { coordinates: road }, duration: 4 * 3600, distance: 400000, legs: [{ annotation: { duration: Array(40).fill(360) } }] }
const ring = ({ lat, lon }, km = 4) => [0, 60, 120, 180, 240, 300, 360].map((b) => destination(lat, lon, b, km))
const cell = (where, more = {}) => ({ id: 'c1', ...where, area: [[where.lat, where.lon]], speed_kmh: null, bearing_deg: null, level: 'strong', flashes: 90, track: [[IMAGE, where.lat, where.lon, -65, where.lat, where.lon, 90]], ...more })
/** Lightning at a place, with its course: longitude, latitude, flashes, and km/h to the east and north. */
const flashesAt = ({ lat, lon }, count, { speed_kmh: speed, bearing_deg: bearing } = {}) => [lon, lat, count, speed ? speed * Math.sin((bearing * Math.PI) / 180) : 0, speed ? speed * Math.cos((bearing * Math.PI) / 180) : 0]
const BOUNDS = { west: -76, south: -56, east: -47, north: -20 }
const sky = (cells, cores = cells.map((c) => ring(c)), motions = cells) => ({ image_utc: IMAGE, bounds: BOUNDS, cells, cores: motions, lightning: cells.map((c, i) => flashesAt(c, c.flashes, motions[i])), frames: [{ utc: IMAGE, cores }] })
const points = pointsOf(route, NOW)

test('the car is where the road and the time say', () => {
  assert.equal(points[0].at, NOW)
  assert.deepEqual([points[0].lon, points[0].lat], road[0])
  assert.equal(points.at(-1).at, NOW + 4 * 3600 * 1000)
  assert.equal(Math.round(points.at(-1).km), 400)
  const hour = points.find((p) => p.at === NOW + 60 * MIN)
  assert.equal(Math.round(hour.km), 100)
  assert.ok(Math.abs(hour.lon - place(100).lon) < 0.01)
})

test('a slow way out of a city counts as slow', () => {
  const slow = { ...route, legs: [{ annotation: { duration: [3600, ...Array(39).fill(3 * 3600 / 39)] } }] }
  const hour = pointsOf(slow, NOW).find((p) => p.at === NOW + 60 * MIN)
  assert.equal(Math.round(hour.km), 10)
})

test('a storm that waits on the road is met when the car gets there', () => {
  const found = stormsOnWay(sky([cell(place(50))]), points, NOW)
  assert.equal(found.kind, 'meet')
  const [{ from, to, cell: met }] = found.stretches
  assert.equal(met.id, 'c1')
  assert.ok(from.km > 5 && from.km < 45 && to.km > 50 && from.at < to.at)
})

test('a storm that will have left the road is not met, and one that is on its way there is', () => {
  const [lon, lat] = destination(place(50).lat, place(50).lon, 0, 45) // 45 km north of the kilometre 50
  assert.equal(stormsOnWay(sky([cell({ lat, lon }, { speed_kmh: 60, bearing_deg: 180 })]), points, NOW).kind, 'meet')
  assert.equal(stormsOnWay(sky([cell({ lat, lon }, { speed_kmh: 60, bearing_deg: 0 })]), points, NOW).kind, 'clear')
  // It is the course of the core that counts, and not that of its cell.
  const away = cell({ lat, lon }, { speed_kmh: 60, bearing_deg: 0 })
  assert.equal(stormsOnWay(sky([away], [ring(away)], [{ speed_kmh: 60, bearing_deg: 180 }]), points, NOW).kind, 'meet')
})

test('lightning too scattered for a core is met too, and little of it only may be', () => {
  const loose = (...lightning) => stormsOnWay({ ...sky([]), lightning }, points, NOW)
  // The car is closer than 20 km to it for some 24 minutes, and each flash counts once every ten.
  assert.deepEqual([loose(flashesAt(place(50), 3)).kind, loose(flashesAt(place(50), 2)).kind], ['meet', 'may'])
  const { stretches, maybe: [{ from, to }] } = loose(flashesAt(place(50), 1))
  assert.deepEqual(stretches, [])
  assert.ok(from.km > 28 && from.km < 34 && to.km > 66 && to.km < 71)
  assert.equal(loose(flashesAt(place(50), 90, { speed_kmh: 100, bearing_deg: 0 })).kind, 'clear') // gone by then
})

test('one flash is enough close to where the car is now, as in "Mi ciudad"', () => {
  const near = (km, from = points) => stormsOnWay({ ...sky([]), lightning: [flashesAt(place(km), 1)] }, from, NOW)
  assert.deepEqual([near(12).kind, near(18).kind], ['meet', 'may'])
  assert.equal(near(12).stretches[0].from.at, NOW)
  assert.equal(near(12, pointsOf(route, NOW + 20 * MIN)).kind, 'may') // the car is not there yet
})

test('a storm does not lend its lightning to a stretch farther on', () => {
  const { kind, stretches, maybe } = stormsOnWay({ ...sky([]), lightning: [flashesAt(place(5), 90), flashesAt(place(66), 1)] }, points, NOW)
  assert.deepEqual([kind, stretches.length, maybe.length], ['meet', 1, 1])
  assert.ok(stretches[0].to.km < 30 && maybe[0].from.km > 40)
})

test('it looks only until an hour after the image, and never behind the car', () => {
  assert.equal(stormsOnWay(sky([cell(place(200))]), points, NOW).kind, 'clear')
  assert.equal(stormsOnWay(sky([]), points, NOW).until, at(60))
  const left = pointsOf(route, NOW - 120 * MIN) // two hours ago: the storm of the kilometre 50 was left behind
  assert.equal(stormsOnWay(sky([cell(place(50))]), left, NOW).kind, 'clear')
})

test('without data of now it says so instead of an answer', () => {
  assert.equal(stormsOnWay(sky([]), pointsOf(route, NOW + 5 * 3600 * 1000), NOW + 5 * 3600 * 1000).kind, 'late')
  assert.equal(stormsOnWay(sky([], null), points, NOW).kind, 'blind')
  assert.equal(stormsOnWay({ ...sky([]), lightning: undefined }, points, NOW).kind, 'blind') // data of an earlier version
  assert.equal(stormsOnWay(sky([]), pointsOf(route, NOW + 3 * 3600 * 1000), NOW).kind, 'later')
  assert.equal(stormsOnWay(sky([]), pointsOf(route, NOW - 9 * 3600 * 1000), NOW).kind, 'over')
})

/** What is written over the road of a trip: { kind, text } and, rounded, its kilometre. */
const signsAt = (departs, now, cells = [], { followed = false, few = [] } = {}) => {
  const trip = pointsOf(route, departs)
  const seen = sky(cells)
  const storms = stormsOnWay({ ...seen, lightning: [...seen.lightning, ...few] }, trip, now)
  return signsOf(storms, trip, now, followed).map(({ kind, text, lon }) => [kind, text, Math.round((lon + 64) * 94.3)])
}

test('over the road go the hours of the trip, of its storms and of what can be seen', () => {
  const [storm, limit, ...ends] = signsAt(NOW, NOW, [cell(place(40))])
  assert.equal(storm[0], 'storm')
  assert.match(storm[1], /^17:\d\d$/)
  assert.ok(storm[2] > 10 && storm[2] < 40, `${storm[2]}`)
  assert.deepEqual([limit[0], limit[1]], ['limit', '18:00\nno se sabe'])
  assert.ok(Math.abs(limit[2] - 75) < 5, `${limit[2]}`) // 45 minutes of road
  assert.deepEqual(ends.map(([kind, text]) => [kind, text]), [['end', '17:15'], ['end', '21:15']])
  // Little lightning is told apart from a storm.
  const few = [flashesAt(place(50), 1)]
  assert.deepEqual(signsAt(NOW, NOW, [], { few }).map(([kind]) => kind), ['may', 'limit', 'end', 'end'])
  // With a storm too it stays in the list, as in the title.
  assert.deepEqual(signsAt(NOW, NOW, [cell(place(-10))], { few }).map(([kind]) => kind), ['storm', 'limit', 'end'])
})

test('no hour is written over another one of the same place, nor over the car', () => {
  const kinds = (...asked) => signsAt(...asked).map(([kind]) => kind)
  // A storm that lasts until the end of what can be seen tells by itself that nobody knows more.
  assert.deepEqual(kinds(NOW, NOW, [cell(place(75))]), ['storm', 'end', 'end'])
  // In the town to leave from there is one already, and the hour is the same.
  assert.deepEqual(kinds(NOW, NOW, [cell(place(5))]), ['storm', 'limit', 'end'])
  // The car is where it is, and what it already meets is in the panel.
  assert.deepEqual(kinds(NOW, NOW, [cell(place(5))], { followed: true }), ['limit', 'end'])
  assert.deepEqual(kinds(NOW, NOW, [cell(place(40))], { followed: true }), ['storm', 'limit', 'end'])
  assert.deepEqual(kinds(NOW, NOW, [], { followed: true }), ['limit', 'end'])
  // All of it can be seen, or nothing.
  assert.deepEqual(kinds(NOW - 220 * MIN, NOW), ['end', 'end'])
  assert.deepEqual(kinds(NOW + 3 * 60 * MIN, NOW), ['end', 'end'])
})

test('each hour knows how the road goes there, to be written beside it', () => {
  const leanOf = (bearing) => {
    const line = Array.from({ length: 41 }, (_, i) => destination(-32, -64, bearing, i * 10))
    const trip = pointsOf({ ...route, geometry: { coordinates: line } }, NOW)
    return new Set(signsOf(stormsOnWay(sky([]), trip, NOW), trip, NOW, false).map(({ lean }) => lean))
  }
  for (const [bearing, lean] of [[90, 0], [270, 0], [45, 1], [225, 1], [0, 2], [180, 2], [135, 3], [315, 3]]) assert.deepEqual([...leanOf(bearing)], [lean], `${bearing}`)
})

test('an alert counts only if it is in force when the car goes through', () => {
  const [w, e] = [place(180).lon, place(260).lon]
  const areas = [[[w, -33], [e, -33], [e, -31], [w, -31], [w, -33]]]
  const alert = (from, to) => ({ alerts: [{ short: false, level: 'orange', from_utc: from, to_utc: to, text: '', areas, sources: ['x'] }] })
  const [found] = alertsOnWay(alert('2026-12-23T21:00:00Z', '2026-12-24T03:00:00Z'), points, NOW)
  assert.ok(Math.abs(found.from.km - 180) < 5 && Math.abs(found.to.km - 260) < 5)
  assert.deepEqual(alertsOnWay(alert('2026-12-24T01:00:00Z', '2026-12-24T03:00:00Z'), points, NOW), [])
  assert.deepEqual(alertsOnWay(null, points, NOW), [])
})

test('the same alert of two neighbouring areas is told once, and another one apart', () => {
  const area = (a, b) => { const [w, e] = [place(a).lon, place(b).lon]; return [[[w, -33], [e, -33], [e, -31], [w, -31], [w, -33]]] }
  const alert = (a, b, level = 'yellow', text = 'Habrá granizo.') => ({ short: false, level, from_utc: '2026-12-23T20:00:00Z', to_utc: '2026-12-24T03:00:00Z', text, areas: area(a, b), sources: [`${a}`] })
  const found = alertsOnWay({ alerts: [alert(200, 300), alert(100, 199), alert(301, 350, 'orange'), alert(20, 60)] }, points, NOW)
  assert.deepEqual(found.map(({ alert: { level }, areas, from, to }) => [level, areas.length, Math.round(from.km / 10), Math.round(to.km / 10)]), [['yellow', 1, 2, 6], ['yellow', 2, 10, 30], ['orange', 1, 30, 35]])
  // Of two areas with other hours, those that cover both.
  const [both] = alertsOnWay({ alerts: [{ ...alert(100, 199), to_utc: '2026-12-23T23:00:00Z' }, { ...alert(200, 300), from_utc: '2026-12-23T21:00:00Z' }] }, points, NOW)
  assert.deepEqual([both.alert.from_utc, both.alert.to_utc], ['2026-12-23T20:00:00Z', '2026-12-24T03:00:00Z'])
})

test('the alerts of one colour are told in one line, from where the first one begins', () => {
  const area = (a, b) => { const [w, e] = [place(a).lon, place(b).lon]; return [[[w, -33], [e, -33], [e, -31], [w, -31], [w, -33]]] }
  const alert = (a, b, more) => ({ short: false, level: 'orange', from_utc: '2026-12-23T20:00:00Z', to_utc: '2026-12-24T03:00:00Z', text: 'Habrá granizo.', areas: area(a, b), sources: [`${a}`], ...more })
  const told = (...alerts) => alertsToTell(alertsOnWay({ alerts }, points, NOW)).map(({ alert: { short, level, to_utc: to, text }, from }) => [short ? 'notice' : level, Math.round(from.km / 10), to.slice(11, 13), text])
  const both = 'Habrá granizo. Habrá ráfagas.'
  assert.deepEqual(told(alert(200, 300, { text: 'Habrá ráfagas.' }), alert(20, 60), alert(100, 199, { level: 'yellow' })), [['orange', 2, '03', both], ['yellow', 10, '03', 'Habrá granizo.']])
  // Until the last of them ends, and apart if there is a time between them without any.
  assert.equal(told(alert(20, 60, { to_utc: '2026-12-23T22:00:00Z' }), alert(200, 300, { from_utc: '2026-12-23T22:00:00Z', text: 'Habrá ráfagas.' }))[0][2], '03')
  assert.equal(told(alert(20, 60, { to_utc: '2026-12-23T21:00:00Z' }), alert(200, 300, { from_utc: '2026-12-23T22:00:00Z' })).length, 2)
  // A notice for the next hours is not an alert of its colour.
  assert.equal(told(alert(20, 60), alert(20, 60, { short: true })).length, 2)
})

test('the time of departure is the nearest one, so a trip that already started counts', () => {
  const hour = (h) => Date.parse(`2026-12-23T${h}:00-03:00`)
  assert.equal(departureOf('17:30', NOW), hour('17:30'))
  assert.equal(departureOf('13:00', NOW), hour('13:00'))
  assert.equal(departureOf('08:00', NOW), hour('08:00') + 24 * 3600 * 1000)
  assert.equal(departureOf('', NOW), NOW)
})

/** A storm this far to the south of the kilometre 200. */
const southOf = (km, more) => { const [lon, lat] = destination(place(200).lat, place(200).lon, 180, km); return cell({ lat, lon }, more) }
const freeBy = (cells, { trip = points, calm = true, data = {} } = {}) => freeOf(stormsOnWay({ ...sky(cells), ...data }, trip, NOW), calm)

test('the way is free of storms only when the closest one is far from all of it', () => {
  const free = freeBy([southOf(600)])
  assert.equal(free.kind, 'free')
  assert.deepEqual(wordsOfTrip(free, points, NOW), ['Sin tormentas en el camino', 'La tormenta más cercana está a unos 600 km. Sin alertas del SMN.'])
  assert.equal(freeBy([southOf(320)]).kind, 'free')
  assert.equal(freeBy([southOf(280)]).kind, 'clear')
  // The cloud counts as much as its lightning, and each of them alone.
  assert.equal(freeBy([southOf(600, { area: [[place(200).lat - 1, place(200).lon]] })]).kind, 'clear')
  assert.equal(freeBy([southOf(280, { flashes: 0 })], { data: { lightning: [] } }).kind, 'clear')
  assert.equal(freeBy([], { data: { lightning: [flashesAt(southOf(280), 2)] } }).kind, 'clear')
  assert.deepEqual(wordsOfTrip(freeBy([]), points, NOW), ['Sin tormentas en el camino', 'No se ve ninguna en el mapa. Sin alertas del SMN.'])
})

test('one flash alone, far from any cloud of a storm, is not a storm', () => {
  const lone = flashesAt(southOf(200), 1)
  assert.match(wordsOfTrip(freeBy([southOf(600)], { data: { lightning: [lone, flashesAt(southOf(600), 90)] } }), points, NOW)[1], /^La tormenta más cercana está a unos 600 km/)
  assert.match(wordsOfTrip(freeBy([], { data: { lightning: [lone] } }), points, NOW)[1], /^No se ve ninguna en el mapa/)
  assert.equal(freeBy([], { data: { lightning: [lone, flashesAt(southOf(215), 1)] } }).kind, 'clear') // two, 15 km apart
  assert.equal(freeBy([], { data: { lightning: [lone, flashesAt(southOf(225), 1)] } }).kind, 'free') // 25 km
})

test('nothing else may warn, and the image has to see around the whole way', () => {
  assert.equal(freeBy([], { calm: false }).kind, 'clear')
  assert.equal(freeBy([cell(place(50))]).kind, 'meet')
  assert.equal(freeBy([], { data: { bounds: { ...BOUNDS, north: -30 } } }).kind, 'clear')
  assert.equal(freeBy([], { data: { bounds: { ...BOUNDS, west: -66 } } }).kind, 'clear')
  const down = pointsOf({ ...route, geometry: { coordinates: road.map(([lon], i) => [lon, -50 - i / 15]) } }, NOW) // it ends where the satellite sees no lightning
  assert.equal(freeBy([], { trip: down }).kind, 'clear')
})

test('a free way has no hour in between, up to where it was measured', () => {
  assert.deepEqual(signsOf(freeBy([]), points, NOW).map(({ text }) => text), ['17:15', '21:15'])
  const long = pointsOf({ ...route, duration: 8 * 3600, legs: [{ annotation: { duration: Array(40).fill(720) } }] }, NOW)
  assert.equal(wordsOfTrip(freeBy([], { trip: long }), long, NOW)[0], 'Sin tormentas en el camino hasta las 22:00')
  assert.deepEqual(signsOf(freeBy([], { trip: long }), long, NOW).map(({ text }) => text), ['22:00\nno se sabe', '17:15', '01:15'])
})

test('with a storm that is not so far, the words tell how far it is', () => {
  const words = (km) => wordsOfTrip(freeBy([southOf(km)]), points, NOW)
  assert.deepEqual(words(43), ['No se ven tormentas con rayos hasta las 18:00', 'Hay una tormenta a unos 40 km: conviene volver a mirar.'])
  assert.match(words(170)[1], /^Hay una tormenta a unos 150 km:/)
  assert.match(tripOddsOf(freeBy([southOf(170)]), NOW), /4 de cada 100/)
  assert.match(tripOddsOf(freeBy([]), NOW), /2 de cada 100/)
})

test('without the SMN, the words do not say that the way is free', () => {
  const [title, text] = wordsOfTrip(stormsOnWay(sky([]), points, NOW), points, NOW)
  assert.equal(title, 'No se ven tormentas con rayos hasta las 18:00')
  assert.match(text, /Puede nacer una.*volver a mirar/)
  assert.match(wordsOfTrip(stormsOnWay(sky([cell(place(50))]), points, NOW), points, NOW)[0], /^Riesgo de tormenta con rayos$/)
  const left = pointsOf(route, NOW - 10 * MIN)
  assert.match(wordsOfTrip(stormsOnWay(sky([cell(place(50))]), points, NOW), points, NOW)[1], /^Conviene esperar\.$/)
  assert.match(wordsOfTrip(stormsOnWay(sky([cell(place(50))]), left, NOW), left, NOW)[1], /esperar bajo techo/)
  assert.deepEqual(wordsOfTrip({ kind: 'may' }, points, NOW), ['Podrían llegar rayos al camino', 'Por ahora son pocos.'])
  for (const kind of ['late', 'blind', 'later', 'over', 'south']) assert.match(wordsOfTrip({ kind, utc: IMAGE, until: at(60) }, points, NOW)[0], /no se sabe|terminó/i)
})

test('a trip that is too early to tell does not sound like a storm', () => {
  const later = pointsOf(route, NOW + 6 * 60 * MIN)
  const [title] = wordsOfTrip(stormsOnWay(sky([]), later, NOW), later, NOW)
  assert.equal(title, 'Todavía no se sabe si habrá tormentas')
})

test('a danger that reaches the end of what can be seen has no last hour', () => {
  // The car is at km 75 at 18:00, when the estimate ends, still close to this storm.
  const [stretch] = stormsOnWay(sky([cell(place(75))]), points, NOW).stretches
  assert.match(hoursOf(stretch, NOW), /^Desde las 17:\d\d$/)
  assert.equal(hoursOf({ ...stretch, from: points[0] }, NOW), 'Desde ahora')
  assert.match(hoursOf(stretch, NOW, true), /^En unos \d+ min$/)
  const { text } = tripAlarmsOf(stormsOnWay(sky([cell(place(75))]), points, NOW), [], NOW, 0)[0]
  assert.match(text, /^No se sabe cuándo se saldría de ese tramo\./)
  assert.doesNotMatch(text, /\d\d:\d\d/)
  // One that is left behind before has it, and so has the trip that ends inside.
  assert.match(tripAlarmsOf(stormsOnWay(sky([cell(place(30))]), points, NOW), [], NOW, 0)[0].text, /^Se saldría de ese tramo cerca de las 17:\d\d\./)
  const short = pointsOf({ ...route, geometry: { coordinates: road.slice(0, 5) }, duration: 4 * 360, legs: [{ annotation: { duration: Array(4).fill(360) } }] }, NOW)
  const [last] = stormsOnWay(sky([cell(place(40))]), short, NOW).stretches
  assert.match(hoursOf(last, NOW), /^17:\d\d a 17:39$/)
})

test('a car is followed from shortly before it leaves until the trip ends', () => {
  const may = (minutes) => { const leaves = pointsOf(route, NOW + minutes * MIN); return canFollow(stormsOnWay(sky([]), leaves, NOW), leaves, NOW) }
  assert.deepEqual([-300, -60, 0, 5, 6, 40, 360].map(may), [false, true, true, true, false, false, false])
})

test('the part of the road between two places follows every bend', () => {
  const bends = { ...route, geometry: { coordinates: road.map(([lon, lat], i) => [lon, lat + (i % 2) * 0.05]) } }
  const all = pointsOf(bends, NOW)
  const part = roadBetween(bends, all[1], all.at(-2))
  assert.equal(part.length, 41) // the 39 bends of the middle and the two ends
  assert.deepEqual(part[1], bends.geometry.coordinates[1])
})

test('the chosen speed is the average of the whole trip, cities included', () => {
  // 10 km of streets at 30 km/h, 390 of road at 100, and a minute of lights and turns, which is only in the total.
  const seconds = [1200, ...Array(39).fill(360)]
  const mixed = { ...route, duration: 1200 + 39 * 360 + 60, legs: [{ annotation: { duration: seconds } }] }
  for (const kmh of [80, 90, 100]) {
    const chosen = atPace(mixed, paceAt(mixed, kmh))
    near(chosen.duration, (400 / kmh) * 3600, 1)
    // The streets go on being slower than the road, in the same share.
    near(pointsOf(chosen, NOW).find(({ at }) => at >= NOW + 1200 * 1000 * (chosen.duration / mixed.duration)).km, 10, 4)
  }
  assert.equal(atPace(mixed, paceAt(mixed, 0)).duration, mixed.duration) // none is chosen
})

test('a followed car begins with the chosen average, and its own pace takes over', () => {
  const chosen = paceAt(route, 80)
  const next = { ...place(51), at: NOW, error: 0.02, off: 0, elapsed: 30 * MIN }
  assert.equal(paceOf(null, next, chosen), chosen)
  const { pace } = driven(100, 60, { chosen })
  near(pace, 1, 0.06)
})

test('a danger tells its hours, and the trip its length and its average', () => {
  const [stretch] = stormsOnWay(sky([cell(place(30))]), points, NOW).stretches
  assert.match(hoursOf(stretch, NOW), /^17:\d\d a 17:\d\d$/)
  assert.match(hoursOf({ ...stretch, from: points[0] }, NOW), /^Desde ahora hasta las/)
  // One place alone: never "17:15 a 17:15".
  for (const one of [points[0], points[9]]) assert.match(hoursOf({ from: one, to: one }, NOW), /^Cerca de las 17:\d\d$/)
  assert.equal(lengthOf({ duration: 15130, distance: 404642 }), '405 km, unas 4\u00a0h\u00a010\u00a0min')
  assert.equal(lengthOf({ duration: 1500, distance: 1204642, kmh: 79 }), '1.205 km a 79 km/h de promedio, unos 25\u00a0min')
})

test('how often the answer was right goes only with the answers that look ahead', () => {
  assert.match(tripOddsOf(stormsOnWay(sky([cell(place(50))]), points, NOW), NOW), /8 de cada 10/)
  assert.match(tripOddsOf(stormsOnWay(sky([cell(place(5))]), points, NOW), NOW), /9 de cada 10/)
  assert.match(tripOddsOf(stormsOnWay(sky([]), points, NOW), NOW), /4 de cada 100/)
  assert.match(tripOddsOf({ kind: 'may', stretches: [] }, NOW), /5 de cada 10 /)
  assert.equal(tripOddsOf({ kind: 'late', stretches: [] }, NOW), null)
})

test('a car that is followed is in the closest place of the road, with the time that it takes until there', () => {
  const [lon, lat] = destination(place(103).lat, place(103).lon, 0, 0.8) // 800 m to the side of the kilometre 103
  const { off, elapsed } = placeOn(route, { lat, lon })
  assert.ok(Math.abs(off - 0.8) < 0.05)
  assert.ok(Math.abs(elapsed - 103 * 0.6 * MIN) < MIN)
  const now = pointsOf(route, NOW - elapsed).findLast((point) => point.at <= NOW)
  assert.ok(Math.abs(now.km - 103) < 4) // two minutes of road
  assert.equal(placeOn(route, place(-30)).elapsed, 0) // it has not reached the road yet
  assert.equal(placeOn(route, place(900)).elapsed, 4 * 3600 * 1000)
})

test('the place counts with the slow way out of a city', () => {
  const slow = { ...route, legs: [{ annotation: { duration: [3600, ...Array(39).fill(3 * 3600 / 39)] } }] }
  assert.ok(Math.abs(placeOn(slow, place(10)).elapsed - 60 * MIN) < MIN)
})

test('a car far from the road is told, and from too far nothing is said of the road', () => {
  assert.equal(offOf(1.4), null)
  assert.match(offOf(12.3), /^El auto está a 12 km de esta ruta: horarios aproximados\.$/)
  const lost = stormsOnWay(sky([cell(place(5))]), points, NOW, 45)
  assert.deepEqual([lost.kind, lost.stretches], ['lost', []])
  assert.match(wordsOfTrip(lost, points, NOW).join(' '), /45 km de esta ruta.*calcular otra/)
  assert.equal(tripOddsOf(lost, NOW), null)
  assert.equal(stormsOnWay(sky([cell(place(5))]), points, NOW, 12).kind, 'meet')
})

test('on the way, a danger tells how long it takes, and does not pretend to be exact', () => {
  const [stretch] = stormsOnWay(sky([cell(place(40))]), points, NOW).stretches
  assert.match(hoursOf(stretch, NOW, true), /^En unos (10|15) min$/)
  assert.match(hoursOf({ ...stretch, from: points[0] }, NOW, true), /^Desde ahora hasta las 17:\d\d$/)
  assert.equal(hoursOf({ from: points[90], to: points[105] }, NOW, true), '20:15 a 20:45') // hours, not 180 minutes
})

test('the alarm of a trip gets louder as the storm gets closer', () => {
  const alarm = (km, onWay = []) => tripAlarmsOf(stormsOnWay(sky([cell(place(km))]), points, NOW), onWay, NOW, 0)[0]
  const [here, near, far] = [alarm(5), alarm(40), alarm(85)]
  assert.deepEqual([here, near, far].map(({ rank, level }) => [rank, level]), [[3, 'red'], [2, 'red'], [1, 'orange']])
  assert.equal(here.title, 'Tormenta con rayos en este tramo')
  assert.match(near.title, /^Tormenta con rayos en unos 1[05] min, a unos \d+ km$/)
  assert.match(near.text, /techado/)
  assert.ok(far.stretch.from.km > 40)
  assert.deepEqual(tripAlarmsOf(stormsOnWay(sky([]), points, NOW), [], NOW, 0), [])
  assert.deepEqual(tripAlarmsOf(stormsOnWay(sky([], null), points, NOW), [], NOW, 0), [])
  assert.deepEqual(tripAlarmsOf(stormsOnWay({ ...sky([]), lightning: [flashesAt(place(40), 1)] }, points, NOW), [], NOW, 0), []) // it only may
})

const wide = (a, b) => { const [w, e] = [place(a).lon, place(b).lon]; return [[[w, -33], [e, -33], [e, -31], [w, -31], [w, -33]]] }
const alert = (a, b, more) => ({ short: false, level: 'yellow', from_utc: '2026-12-23T20:00:00Z', to_utc: '2026-12-24T03:00:00Z', text: 'Habrá granizo.', areas: wide(a, b), ...more })

test('a very short term notice of the SMN on the way is an alarm too, and a usual alert only adds its dangers', () => {
  const alarm = (cells, ...alerts) => tripAlarmsOf(stormsOnWay(sky(cells), points, NOW), alertsOnWay({ alerts }, points, NOW), NOW, 0)[0] ?? null
  assert.equal(alarm([], alert(0, 300)), null)
  assert.match(alarm([cell(place(40))], alert(0, 300)).text, /El SMN nombra granizo/)
  assert.doesNotMatch(alarm([cell(place(40))], alert(200, 300)).text, /granizo/)
  assert.equal(alarm([], alert(0, 60, { short: true })).title, 'Aviso del SMN por tormenta en este tramo')
  assert.deepEqual([alarm([], alert(50, 90, { short: true })).rank, alarm([], alert(300, 350, { short: true }))], [2, null])
})

test('each storm and each notice on the way has its alarm, the most urgent first', () => {
  const cells = [cell(place(5)), cell(place(70), { id: 'c2' })]
  const alarms = tripAlarmsOf(stormsOnWay(sky(cells), points, NOW), alertsOnWay({ alerts: [alert(0, 60, { short: true })] }, points, NOW), NOW, 0)
  assert.deepEqual(alarms.map(({ rank, what }) => [rank, what.split(' ')[0]]), [[3, 'Tormenta'], [3, 'Aviso'], [1, 'Tormenta']])
  const [here, , later] = alarms
  assert.deepEqual(here.road, [here.stretch.from.km, here.stretch.to.km])
  assert.ok(later.road[0] > here.road[1])
})

test('a trip ends when the car is close to its end, and only if its place is known well', () => {
  const end = 4 * 3600 * 1000
  assert.equal(hasArrived(route, { elapsed: end - MIN, off: 0.1 }, 0.02), true)
  assert.equal(hasArrived(route, { elapsed: end - 10 * MIN, off: 0 }, 0.02), false)
  assert.equal(hasArrived(route, { elapsed: end, off: 3 }, 0.02), false)
  assert.equal(hasArrived(route, { elapsed: end, off: 0 }, 4), false)
})

test('a car stands until it leaves its circle, which an imprecise place widens', () => {
  const stay = stayOf(null, { ...place(50), error: 0.02 }, NOW)
  assert.equal(stay.since, NOW)
  assert.equal(stayOf(stay, { ...place(50.4), error: 0.02 }, NOW + MIN), stay)
  assert.equal(stayOf(stay, { ...place(50.6), error: 0.02 }, NOW + MIN).since, NOW + MIN)
  assert.equal(stayOf(stay, { ...place(52), error: 3 }, NOW + MIN), stay)
})

/** A car on the road of 100 km/h, told each km from km 50: { car, pace }, how long it takes against the road. `more` changes each place. */
function driven(kmh, kms, { more = () => ({}), chosen } = {}) {
  const car = Array.from({ length: kms + 1 }, (_, i) => i).reduce((before, i) => {
    const where = place(50 + i)
    const next = { ...where, at: NOW + (i / kmh) * 60 * MIN, error: 0.02, off: 0, elapsed: placeOn(route, where).elapsed, ...more(i) }
    return { ...next, pace: paceOf(before, next, chosen) }
  }, null)
  return { car, pace: car.pace.own / car.pace.road }
}
const near = (value, expected, by = 0.03) => assert.ok(Math.abs(value - expected) < by, `${value} is not ${expected}`)

test('what is left of the road is told at the pace that the car shows', () => {
  near(driven(100, 60).pace, 1, 0.001)
  near(driven(125, 60).pace, 0.8)
  near(driven(80, 60).pace, 1.25)
  // At 125 km/h, 40 minutes are 83 km and not 67.
  const { car } = driven(125, 60)
  const ahead = pointsOf(atPace(route, car.pace), car.at).find(({ at }) => at === car.at + 40 * MIN)
  near(ahead.km, 83, 3)
  assert.equal(route.duration, 4 * 3600)
})

test('the first kilometres change the pace little, and an old pace is left behind', () => {
  assert.ok(driven(125, 1).pace > 0.97)
  // At 160 km/h for 30 km and then at 80.
  const calmer = driven(80, 90, { more: (i) => ({ at: NOW + (i < 30 ? i / 160 : 30 / 160 + (i - 30) / 80) * 60 * MIN }) })
  assert.ok(calmer.pace > 1.05, `${calmer.pace}`)
})

test('what says nothing about the road ahead does not change the pace', () => {
  const start = { ...place(50), at: NOW, error: 0.02, off: 0, elapsed: 30 * MIN, pace: { own: 8 * MIN, road: 10 * MIN } }
  const next = { ...place(51), at: NOW + 0.7 * MIN, error: 0.02, off: 0, elapsed: 30.6 * MIN }
  assert.notDeepEqual(paceOf(start, next), start.pace)
  const same = (from, to) => assert.deepEqual(paceOf({ ...start, ...from }, { ...next, ...to }), start.pace)
  same({}, { ...place(50), elapsed: 30 * MIN, at: NOW + MIN }) // it stands
  same({}, { at: NOW + 3 * MIN }) // it stood for a while
  same({}, { ...place(60), elapsed: 36 * MIN, at: NOW + 10 * MIN }) // nobody knows if it stopped
  same({}, { elapsed: 32 * MIN, at: NOW + 3 * MIN }) // a street, with traffic
  same({}, { elapsed: 29 * MIN }) // it goes back
  same({}, { ...place(140), elapsed: 84 * MIN }) // no car does that
  same({}, { error: 0.5 })
  same({ error: 0.5 }, {})
  same({}, { off: 3 })
  assert.equal(paceOf(null, next).own, paceOf(null, next).road)
})
