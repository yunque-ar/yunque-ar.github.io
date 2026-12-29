import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isInside } from './geo.js'
import { alarmOf, alertFactOf, alertsAt, briefOf, callsOf, hazardsOf, middleOf, titleOf, toCome, wasTold, whenOf } from './risk.js'

const NOW = Date.parse('2026-12-23T19:45:00Z') // 16:45 in Argentina
const utc = '2026-12-23T19:30:00Z'
const HOME = { lat: -31.4, lon: -64.2 }
const square = (west, south, side = 2) => [[west, south], [west + side, south], [west + side, south + side], [west, south + side], [west, south]]
const MODERATE = 'El área será afectada por tormentas de variada intensidad. Estas podrían estar acompañadas por abundantes precipitaciones en cortos períodos, granizo, ráfagas intensas de hasta 90 km/h y actividad eléctrica frecuente.'
const alert = (more = {}) => ({ short: false, level: 'yellow', from_utc: '2026-12-24T00:00:00Z', to_utc: '2026-12-24T11:59:59Z', text: MODERATE, areas: [square(-65, -32)], ...more })
const found = (...alerts) => ({ checked_utc: utc, pending: 0, alerts })
const now = { from_utc: '2026-12-23T19:00:00Z', to_utc: '2026-12-23T21:00:00Z' }

test('the alerts of a place are those whose area has it, in the next 24 hours', () => {
  const far = alert({ areas: [square(-60, -40)] })
  const late = alert({ from_utc: '2026-12-25T00:00:00Z', to_utc: '2026-12-25T06:00:00Z' })
  const over = alert({ from_utc: '2026-12-23T12:00:00Z', to_utc: '2026-12-23T18:00:00Z' })
  const mine = alert()
  assert.deepEqual(alertsAt(found(far, late, over, mine), HOME, NOW), [mine])
  assert.deepEqual(toCome(found(far, late, over, mine), NOW), [far, mine])
  assert.deepEqual(alertsAt(null, HOME, NOW), [])
})

test('first what is about to happen, then what is worse, then what comes sooner', () => {
  const tomorrow = alert({ from_utc: '2026-12-24T15:00:00Z', to_utc: '2026-12-24T18:00:00Z' })
  const orange = alert({ level: 'orange' })
  const active = alert(now)
  const notice = alert({ ...now, short: true, level: 'orange' })
  assert.deepEqual(alertsAt(found(tomorrow, alert(), orange, active, notice), HOME, NOW), [notice, active, orange, alert(), tomorrow])
})

test('in one line, an alert keeps who gives it, its colour and its hours, and says that there are more', () => {
  assert.equal(briefOf([alert(now)], NOW), 'Alerta amarilla del SMN, hasta las 18:00')
  assert.equal(briefOf([alert({ ...now, short: true })], NOW), 'Aviso del SMN a muy corto plazo, hasta las 18:00')
  assert.equal(briefOf([alert()], NOW), 'Alerta amarilla del SMN, desde las 21:00 hasta las 09:00 de mañana')
  const tomorrow = alert({ level: 'orange', from_utc: '2026-12-24T09:00:00Z', to_utc: '2026-12-24T14:59:59Z' })
  assert.equal(briefOf([tomorrow], NOW), 'Alerta naranja del SMN, mañana de 06:00 a 12:00')
  assert.equal(briefOf([alert(now), tomorrow], NOW), 'Alerta amarilla del SMN, hasta las 18:00. Después, otra')
  assert.equal(briefOf([alert(now), tomorrow, tomorrow], NOW), 'Alerta amarilla del SMN, hasta las 18:00. Después, otras 2')
})

test('an alert says who gives it, its colour and its hours', () => {
  assert.equal(titleOf(alert()), 'Alerta amarilla del SMN por tormentas')
  assert.equal(titleOf(alert({ level: 'orange', short: true })), 'Aviso del SMN a muy corto plazo')
  assert.equal(whenOf(alert(), NOW), 'Desde las 21:00 hasta las 09:00 de mañana')
  assert.equal(whenOf(alert(now), NOW), 'Vigente hasta las 18:00')
  const next = alert({ from_utc: '2026-12-24T18:00:00Z', to_utc: '2026-12-25T05:59:59Z' })
  assert.equal(whenOf(next, NOW), 'Desde las 15:00 de mañana hasta las 03:00 de pasado mañana')
  assert.equal(whenOf({ from_utc: '2026-12-24T09:00:00Z', to_utc: '2026-12-24T14:59:59Z' }, NOW), 'Mañana, de 06:00 a 12:00')
  assert.equal(whenOf({ from_utc: '2026-12-24T18:00:00Z', to_utc: '2026-12-25T02:59:59Z' }, NOW), 'Desde las 15:00 de mañana hasta las 00:00 de pasado mañana')
  const tonight = '2026-12-24T02:59:59Z' // the midnight that comes, not that of tomorrow
  assert.equal(whenOf({ ...now, to_utc: tonight }, NOW), 'Vigente hasta la medianoche')
  assert.equal(whenOf({ from_utc: '2026-12-24T00:00:00Z', to_utc: tonight }, NOW), 'Desde las 21:00 hasta la medianoche')
})

test('the small hours that come are of this night, not of a whole day later', () => {
  const small = { from_utc: '2026-12-24T03:00:00Z', to_utc: '2026-12-24T08:59:59Z' }
  assert.equal(whenOf({ ...now, to_utc: '2026-12-24T03:55:00Z' }, NOW), 'Vigente hasta las 00:55')
  assert.equal(whenOf(small, NOW), 'Esta noche, de 00:00 a 06:00')
  assert.equal(whenOf({ ...small, to_utc: '2026-12-24T14:59:59Z' }, NOW), 'Mañana, de 00:00 a 12:00')
  assert.equal(whenOf({ from_utc: '2026-12-24T00:00:00Z', to_utc: '2026-12-24T05:59:59Z' }, NOW), 'Desde las 21:00 hasta las 03:00')
  const morning = Date.parse('2026-12-23T04:00:00Z') // at 01:00 "this night" is another one
  assert.equal(whenOf(small, morning), 'Mañana, de 00:00 a 06:00')
  assert.equal(whenOf({ from_utc: '2026-12-23T03:00:00Z', to_utc: '2026-12-24T05:59:59Z' }, morning), 'Vigente hasta las 03:00 de mañana')
})

test('only the dangers that the SMN names, in few words', () => {
  assert.equal(hazardsOf(MODERATE), 'granizo, ráfagas de hasta 90 km/h y mucha lluvia en poco tiempo')
  assert.equal(hazardsOf('granizo de diversos tamaños, ráfagas que pueden superar los 100 km/h'), 'granizo y ráfagas de más de 100 km/h')
  assert.equal(hazardsOf('TORMENTAS FUERTES CON RAFAGAS Y CAIDA DE GRANIZO - AVISO NARANJA'), 'granizo y ráfagas')
  assert.equal(hazardsOf('Tormentas aisladas.'), '')
  // Of several texts, the strongest wind.
  assert.equal(hazardsOf('ráfagas de hasta 90 km/h. ráfagas que pueden superar los 100 km/h. ráfagas de hasta 100 km/h'), 'ráfagas de más de 100 km/h')
})

test('the mark of an area is inside it, even when its centre is not', () => {
  const horseshoe = [[0, 0], [9, 0], [9, 9], [8, 9], [8, 1], [1, 1], [1, 9], [0, 9], [0, 0]]
  for (const ring of [square(-65, -32), horseshoe]) {
    const [lon, lat] = middleOf(ring)
    assert.ok(isInside(ring, lat, lon))
  }
})

const coming = (minutes) => ({ kind: 'coming', minutes, cell: { id: 'c1' }, km: 50, from: 270 })
const alarm = (outlook, alerts = []) => alarmOf({ outlook, alerts, name: 'tu ubicación', utc, now: NOW })

test('red when a storm is here or about to come, orange when it is less sure', () => {
  assert.equal(alarm({ kind: 'here', cell: { id: 'c1' } }).level, 'red')
  assert.equal(alarm(coming(40)).level, 'red')
  assert.equal(alarm(coming(50)).level, 'orange')
  assert.match(alarm(coming(40)).title, /va hacia tu ubicación/)
  assert.match(alarm(coming(40)).text, /Buscar refugio/)
  assert.doesNotMatch(alarm(coming(50)).text, /Buscar refugio/)
  for (const kind of ['near', 'under', 'clear', 'late', 'blind', 'south']) assert.equal(alarm({ kind }), null)
})

test('hail only in the words of the SMN, and only while its alert is in force', () => {
  assert.doesNotMatch(alarm(coming(20)).text, /granizo/)
  assert.doesNotMatch(alarm(coming(20), [alert()]).text, /granizo/) // it starts tonight
  assert.match(alarm(coming(20), [alert(now)]).text, /El SMN nombra granizo, ráfagas/)
})

test('a very short term notice of the SMN is an alarm by itself, and a usual alert is not', () => {
  const notice = alert({ ...now, short: true, level: 'orange' })
  const { level, title, text } = alarm({ kind: 'clear' }, [notice])
  assert.equal(level, 'red')
  assert.match(title, /El SMN avisa/)
  assert.match(text, /Vigente hasta las 18:00/)
  assert.equal(alarm({ kind: 'clear' }, [alert(now)]), null)
})

test('a closed alarm comes back only if it gets worse, or after an hour', () => {
  const closed = [{ ...alarm(coming(30)), at: NOW }]
  const since = (minutes) => NOW + (minutes - 60) * 60000
  assert.equal(wasTold(alarm(coming(20)), closed, since(0)), true)
  assert.equal(wasTold(alarm({ kind: 'here' }), closed, since(0)), false)
  assert.equal(wasTold(alarm(coming(20)), closed, since(61)), false)
  assert.equal(wasTold(alarm(coming(30)), [{ ...alarm(coming(50)), at: NOW }], since(0)), false)
  assert.equal(wasTold(alarm(coming(30)), [], since(0)), false)
})

test('closing the alarm of a storm says nothing of another one farther on, nor of what the SMN says', () => {
  const told = (one, other) => wasTold({ rank: 2, ...other }, [{ rank: 3, at: NOW, ...one }], NOW - 1)
  const storm = { what: 'Tormenta con rayos', road: [40, 60] }
  assert.equal(told(storm, { ...storm, road: [50, 58] }), true) // the car moves on, and the storm too
  assert.equal(told(storm, { ...storm, road: [70, 75] }), true)
  assert.equal(told(storm, { ...storm, road: [90, 110] }), false)
  assert.equal(told({ ...storm, road: [90, 110] }, storm), false)
  assert.equal(told({ what: 'Aviso del SMN por tormenta', road: [0, 200] }, storm), false)
  assert.equal(told({}, storm), false) // the one of the place of the device
  assert.equal(told(storm, {}), false)
})
test('the alarm of a storm stays closed while it moves, and says nothing of one far away on the same stretch', () => {
  const alarm = (id, lon) => ({ rank: 2, what: 'Tormenta con rayos', road: [40, 60], storm: { id, lat: -32, lon } })
  const told = (one) => wasTold(one, [{ ...alarm('a', -64), at: NOW }], NOW - 1)
  assert.equal(told({ ...alarm('a', -63), road: [50, 70] }), true) // the same cell, which moved
  assert.equal(told({ ...alarm('a', -64), road: [120, 130] }), false) // another stretch of the road, as before
  assert.equal(told(alarm('b', -63.8)), true) // another one, 19 km away
  assert.equal(told(alarm('b', -63.5)), false) // 47 km away
})

test('the card of a storm says which alert its cloud touches, and that none does not mean no danger', () => {
  // The points of an area are not its outline: they cover the cloud, about 35 km apart.
  const steps = [-0.9, -0.6, -0.3, 0, 0.3, 0.6, 0.9]
  const storm = (lat, lon, area = steps.flatMap((y) => steps.map((x) => [lat + y, lon + x]))) => ({ lat, lon, area, track: [[utc, lat, lon, -70, lat, lon, 0]] })
  const told = (alerts, cell, unread) => alertFactOf(alerts, cell, NOW, { unread })
  const active = { icon: 'warning', risk: 'yellow', text: 'Alerta amarilla del SMN por tormentas. Vigente hasta las 18:00.' }
  assert.deepEqual(told(found(alert(now)), storm(-31, -64)), active)
  assert.deepEqual(told(found(alert(now)), storm(-29.2, -62.2)), active) // only the last point of a corner
  assert.deepEqual(told(found(alert({ ...now, areas: [square(-64.2, -31.2, 0.1)] })), storm(-31.5, -64.5)), active) // a small area under the cloud, between its points
  assert.deepEqual(told(found(alert(now)), storm(-31.9, -64, [[-32.4, -64]])), active) // a small cloud has one point, which is not its middle
  assert.deepEqual(told(found(alert({ ...now, areas: [square(-64.05, -31.85, 0.1)] })), storm(-32, -64, [[-32, -64]])), active) // 17 km from its only point, still under the cloud
  // The long side of a big area over the cloud: none of its corners is there, and it holds no point of the cloud.
  const beside = (lon) => alert({ ...now, areas: [square(lon, -41, 20)] })
  assert.deepEqual(told(found(beside(-63.8)), storm(-31, -64, [[-31, -64]])), active) // 19 km away, under the cloud
  assert.equal(told(found(beside(-63.6)), storm(-31, -64, [[-31, -64]])).risk, undefined) // 38 km away
  const bay = steps.flatMap((y) => steps.filter((x) => Math.abs(y) > 0.5 || x < 0).map((x) => [-31 + y, -64 + x])) // a cloud with a hollow in the east
  assert.equal(told(found(alert({ ...now, areas: [square(-63.2, -31.05, 0.1)] })), storm(-31, -64.5, bay)).risk, undefined) // in the hollow, not under the cloud
  assert.equal(told(found(alert(now)), { ...storm(-27, -65.5), area: undefined }).risk, undefined) // data of an earlier version
  const none = told(found(alert(now)), storm(-27, -65.5))
  assert.equal(none.risk, undefined)
  assert.equal(none.text, 'Sin alertas del SMN por tormentas en esta zona en las próximas 24 horas. Eso no descarta el peligro.')
  // Without all of them, it does not say that there is none.
  assert.equal(told(null, storm(-27, -65.5), 'No se pudieron leer.').text, 'No se pudieron leer.')
  assert.equal(told(found(alert(now)), storm(-31, -64), 'No se pudieron leer todas.').text, `${active.text} No se pudieron leer todas.`)
  // The SMN is the service of Argentina, but its areas may reach a cloud with its middle across the border.
  // The nearest town may be across the border and the storm not: what it says is true on both sides.
  const abroad = (cell, unread) => alertFactOf(found(alert(now)), cell, NOW, { unread, abroad: true }).text
  assert.equal(abroad(storm(-27, -65.5)), 'El SMN solo emite alertas para Argentina. Eso no descarta el peligro.')
  assert.equal(abroad(storm(-27, -65.5), 'No se pudieron leer.'), 'No se pudieron leer.')
  assert.equal(abroad(storm(-31, -64)), active.text)
})

test('an area without height does not break the map', () => {
  assert.deepEqual(middleOf([[-64, -31], [-63, -31], [-62, -31], [-64, -31]])[0], -64)
})

test('a car that stands and the place of the device call once, and the rest by rank', () => {
  const here = { rank: 2, title: 'here' }
  const wait = { rank: 2, title: 'wait', waits: true }
  const road = { rank: 1, title: 'road' }
  assert.deepEqual(callsOf(here, [wait, road]), [here, road])
  assert.deepEqual(callsOf(null, [road, wait]), [wait, road])
  assert.deepEqual(callsOf(here, [{ ...wait, rank: 3 }]), [{ ...wait, rank: 3 }, here])
})
