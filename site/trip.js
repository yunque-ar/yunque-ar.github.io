/** A trip by road: where the car is at each time and what it could meet there. No DOM here. */

import { ageOf, clock, distance, isInside } from './geo.js'
import { alarmOf, alertsAt, hazardsOf, isOneStorm, SURE, toCome } from './risk.js'
import { ENOUGH, HERE_KM, lightningBy, middle, oddsOf, outlookOf, PASS_KM, SOUTH, stormOf } from './town.js'

const MIN = 60 * 1000
const DAY = 24 * 60 * MIN
const EVERY = 2 * MIN // between two places of the car: some 3 km
const STEP = 10 * MIN // each flash counts once in this time, as in "Mi ciudad"
const HORIZON = 60 // minutes after the image: later, half of the storms cannot be followed
const FAR_KM = 300 // of the trips with no storm closer than this, nearly none met one later, see "A way free of storms" in the README
const FAR_VIEW = 5 * 60 // minutes after the image: that was measured until here
const LEAVING = 5 * MIN // the person may still be at home
const JOIN = 10 * MIN // two dangers this close are one
const DEGREE_KM = 111.2
const OFF_KM = 2 // from here on the car is not on the road
const LOST_KM = 20 // and from here on what happens on the road says nothing about it
const STILL_KM = 0.5 // a car that does not leave a circle of this size
const STILL_MS = 3 * MIN // for this long is standing; neither of the two is measured
const PACE_MS = 30 * MIN // how much of the road the pace of a car remembers, see "Following it" in the README
const TRUST_MS = 5 * MIN // and how much the pace of the road weighs when it begins to be followed; this and the next three are not measured
const OPEN_KMH = 60 // slower roads are those of a city: their traffic says nothing about the road that follows
export const SILENT_MS = 5 * MIN // after this long without a place nobody knows if the car stopped
const SHARP_KM = 0.1 // the error of a place that can measure a kilometre

/** The next or the last time that the clock of Argentina shows this hour, whichever makes sense: up to 6 hours ago. */
export function departureOf(hour, now) {
  if (!hour) return now
  const [h, m] = hour.split(':').map(Number)
  const today = Math.floor((now - 3 * 60 * MIN) / DAY) * DAY + (h * 60 + m + 3 * 60) * MIN // Argentina is always UTC-3
  return [today - DAY, today, today + DAY].find((time) => time >= now - 6 * 60 * MIN)
}

/** The km of each piece of a line of [lon, lat]. */
const piecesOf = (line) => line.slice(1).map(([lon, lat], i) => distance(line[i][1], line[i][0], lat, lon))

/** The pace, as paceOf tells it, of a car that does the whole route of OSRM with this average, or as OSRM without one. */
export const paceAt = ({ duration, distance: metres }, kmh) => ({ own: kmh ? (TRUST_MS * metres * 3.6) / kmh / duration : TRUST_MS, road: TRUST_MS })

/** Where the car is every two minutes, from a route of OSRM: { lat, lon, km, at }, and `i`, the point of the road behind it. */
export function pointsOf({ geometry: { coordinates: line }, duration, distance: metres, legs: [{ annotation }] }, departs) {
  const seconds = totals(annotation.duration)
  const kms = totals(piecesOf(line))
  const pace = (duration * 1000) / (seconds.at(-1) || 1) // the turns and the lights are only in the total
  const scale = metres / 1000 / (kms.at(-1) || 1)
  const points = []
  let i = 0
  for (let time = 0; time < duration * 1000 + EVERY; time += EVERY) {
    const now = Math.min(time, duration * 1000)
    while (i < seconds.length - 2 && seconds[i + 1] * pace < now) i++
    const part = Math.min(1, Math.max(0, (now / pace - seconds[i]) / (seconds[i + 1] - seconds[i] || 1)))
    const [lon, lat] = [0, 1].map((k) => line[i][k] + (line[i + 1][k] - line[i][k]) * part)
    points.push({ lat, lon, km: (kms[i] + (kms[i + 1] - kms[i]) * part) * scale, at: departs + now, i })
  }
  return points
}

/** The place of the road closest to the car: how many km away, and the ms that the road takes until there. */
export function placeOn({ geometry: { coordinates: line }, duration, legs: [{ annotation }] }, { lat, lon }) {
  // ponytail: a road that passes twice by the same place counts as its first pass; use the last place too if it ever matters.
  const flat = Math.cos((lat * Math.PI) / 180)
  const flatten = ([x, y]) => [(x - lon) * flat, y - lat]
  const best = line.slice(1).reduce((found, next, i) => {
    const [[ax, ay], [bx, by]] = [flatten(line[i]), flatten(next)]
    const [dx, dy] = [bx - ax, by - ay]
    const part = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)))
    const off = Math.hypot(ax + dx * part, ay + dy * part)
    return off < found.off ? { off, i, part } : found
  }, { off: Infinity })
  const seconds = totals(annotation.duration)
  const at = seconds[best.i] + (seconds[best.i + 1] - seconds[best.i]) * best.part
  return { off: best.off * DEGREE_KM, elapsed: (at / (seconds.at(-1) || 1)) * duration * 1000 }
}

/**
 * How a followed car drives against the road: { own, road }, the ms that each takes for the same last kilometres. `before`
 * and `now` are two places of it, with what placeOn says of them, and `first` is the pace to begin with. A stop, a city, a
 * silence or an unclear place change nothing.
 */
export function paceOf(before, now, first = { own: TRUST_MS, road: TRUST_MS }) {
  const pace = before?.pace ?? first
  if (!before || Math.max(before.error, now.error) > SHARP_KM || Math.max(before.off, now.off) > OFF_KM) return pace
  const [own, road] = [now.at - before.at, now.elapsed - before.elapsed]
  const isOpen = distance(before.lat, before.lon, now.lat, now.lon) >= (OPEN_KMH * road) / (60 * MIN)
  if (!isOpen || own > SILENT_MS || own > road * 2 || own < road / 3) return pace
  const kept = Math.min(1, (PACE_MS - road) / pace.road)
  return { own: pace.own * kept + own, road: pace.road * kept + road }
}

/** The road at this pace. */
// ponytail: the cities ahead get the pace of the open road too; tell them apart if the hours of arrival ever matter more.
export const atPace = (route, { own, road }) => ({ ...route, duration: (route.duration * own) / road })

/** What has been added up before each value of a list, and at the end. */
function totals(values) {
  let sum = 0
  return [0, ...values.map((value) => (sum += value))]
}

/** The road between two of those places, as [lon, lat]. */
export const roadBetween = ({ geometry: { coordinates: line } }, from, to) => [[from.lon, from.lat], ...line.slice(from.i + 1, to.i + 1), [to.lon, to.lat]]

/** What tells a storm apart in an alarm: where its lightning is, which every image has, and its cell if it has one. */
const whoOf = (cell, [lon, lat]) => ({ id: cell?.id, lat, lon })

/**
 * Runs of consecutive points, as { from, to, flashes, storms }, joined when they are close in time. `flashes` are those
 * of all its points, and `storms` the first point of the run with each storm that calls by itself.
 */
function stretchesOf(points) {
  return points.reduce((found, point) => {
    const last = found.at(-1)
    if (!last || point.at - last.to.at > JOIN) return [...found, { from: point, to: point, flashes: point.flashes, storms: [point] }]
    const known = last.storms.some(({ storm }) => isOneStorm(storm, point.storm))
    return [...found.slice(0, -1), { ...last, to: point, flashes: last.flashes + point.flashes, storms: known ? last.storms : [...last.storms, point] }]
  }, [])
}

/** The km from a road to the closest storm of the image, its cloud or its lightning. Infinity if there is none. One flash alone is not a storm. */
function closestTo(points, { cells, lightning }) {
  const some = points.filter((_, i) => i % 4 === 0 || i === points.length - 1)
  const kmTo = (lat, lon) => Math.min(...some.map((point) => distance(lat, lon, point.lat, point.lon)))
  const clouds = cells.flatMap(({ lat, lon, area }) => [[lat, lon], ...area]).map(([lat, lon]) => kmTo(lat, lon))
  const isStorm = ([lon, lat]) => lightningBy(lightning, { lat, lon }, 0, PASS_KM).reduce((sum, [, , count]) => sum + count, 0) > 1
  const flashes = lightning.map((place) => ({ place, km: kmTo(place[1], place[0]) })).sort((x, y) => x.km - y.km)
  return clouds.reduce((least, km) => Math.min(least, km), flashes.find(({ place }) => isStorm(place))?.km ?? Infinity)
}

/** If the image shows all that is around a place: past its edges, or too far south, a storm would not be seen. */
function isSeenAround({ lat, lon }, { west, south, east, north }) {
  const across = Math.cos((lat * Math.PI) / 180)
  return lat >= SOUTH && Math.min(north - lat, lat - south, (lon - west) * across, (east - lon) * across) * DEGREE_KM >= FAR_KM
}

/**
 * The storms with lightning that the car could meet, as far as the latest image lets see, with the rule of "Mi ciudad":
 * see outlookOf in town.js. `stretches` are where it meets one, and `maybe` where the lightning is too little to say so.
 * `off` are the km from a car that is followed to the road, and `km` those from the road to the closest storm when none is met.
 */
export function stormsOnWay(data, points, now, off = 0) {
  const { image_utc: utc, cells, frames, lightning } = data
  const image = Date.parse(utc)
  const until = image + HORIZON * MIN
  const ahead = points.filter(({ at }) => at >= now - EVERY)
  const seen = ahead.filter(({ at }) => at <= until)
  const say = (kind, stretches = [], maybe = []) => ({ kind, stretches, maybe, until, utc, off, arrives: points.at(-1).at })
  if (off > LOST_KM) return say('lost')
  if (!ahead.length) return say('over')
  if (ageOf(utc, now).expired) return say('late')
  if (!frames.at(-1).cores || !lightning) return say('blind')
  if (!seen.length) return say('later')
  if (seen.every(({ lat }) => lat < SOUTH)) return say('south')
  const by = (point, within) => lightningBy(lightning, point, Math.max(0, (point.at - image) / MIN), within)
  const passed = seen.flatMap((point) => {
    const places = by(point, PASS_KM)
    if (!places.length) return []
    const { line, cell } = stormOf(cells, places)
    return [{ ...point, cell, storm: whoOf(cell, middle(line)), flashes: places.reduce((sum, [, , count]) => sum + count, 0) }]
  })
  const [start, last] = [seen[0], seen.at(-1)]
  const isHere = start.at <= now + 2 * EVERY && by(start, HERE_KM).length > 0
  const isMet = ({ from, flashes }) => (flashes * EVERY) / STEP >= ENOUGH || (isHere && from.at === start.at)
  // Still close to it in the last place that can be seen, and the trip goes on: nobody knows until when.
  const found = stretchesOf(passed).map((stretch) => ({ ...stretch, cell: stretch.from.cell, open: stretch.to.at === last.at && last !== points.at(-1) }))
  const [met, maybe] = [found.filter(isMet), found.filter((stretch) => !isMet(stretch))]
  if (found.length) return say(met.length ? 'meet' : 'may', met, maybe)
  const km = closestTo(ahead, data)
  return { ...say('clear'), km, isFar: km >= FAR_KM && ahead.every((point) => isSeenAround(point, data.bounds)) }
}

/** The answer for the whole trip instead of for an hour, if no storm is near any of it. `calm` is that the SMN has no alert on the way. */
export const freeOf = (storms, calm) => (calm && storms.isFar ? { ...storms, kind: 'free', until: Date.parse(storms.utc) + FAR_VIEW * MIN } : storms)

/** If the storms of the way can be told, until the hour that the answer gives. */
export const canSee = ({ kind }) => ['free', 'clear', 'may', 'meet'].includes(kind)

/** How the road goes around one of its points, seen on the map: 0 is west to east, 1 rises to the east, 2 is south to north and 3 falls to the east. */
function leanOf(points, i) {
  const around = Math.max(1, Math.round(points.length / 12)) // what is seen of a longer trip has less detail
  const [a, b] = [points[Math.max(0, i - around)], points[Math.min(points.length - 1, i + around)]]
  const angle = Math.atan2(b.lat - a.lat, (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180))
  return (Math.round((angle * 4) / Math.PI) + 4) % 4
}

/**
 * The hours to write over the road on the map, the most important first: where each danger begins, until where it can be
 * seen, and both ends of the trip. Two of the same place would hide each other, and the place of a followed car is taken.
 */
export function signsOf(storms, points, now, followed) {
  const { stretches, maybe, until } = storms
  const [start, end] = [points[0], points.at(-1)]
  const dangers = stretches.length ? stretches : maybe // as the title, which leaves the little lightning for the list
  const met = dangers.filter(({ from }) => !followed || from.at > now + EVERY)
  const isCut = canSee(storms) && end.at > until && !dangers.some(({ open }) => open)
  const sign = (point, kind, text = hourOf(point.at)) => ({ lon: point.lon, lat: point.lat, kind, text, lean: leanOf(points, points.indexOf(point)) })
  return [
    ...met.map(({ from }) => sign(from, stretches.length ? 'storm' : 'may')),
    isCut && sign(points.findLast(({ at }) => at <= until), 'limit', `${hourOf(until)}\nno se sabe`), // in two lines, or the edge of a phone cuts it
    !followed && !met.some(({ from }) => from.at === start.at) && sign(start, 'end'),
    sign(end, 'end'),
  ].filter(Boolean)
}

/** If a car can be followed on this trip: not for an hour that is still far, which following would replace, nor when it ended. */
export const canFollow = ({ kind }, points, now) => kind !== 'over' && points[0].at <= now + LEAVING

const sameAlert = (a, b) => a.short === b.short && a.level === b.level && hazardsOf(a.text) === hazardsOf(b.text)

/** The alerts of the SMN in force where the car goes, when it goes, in order. Neighbouring areas that say the same are one. */
export function alertsOnWay(found, points, now) {
  const all = toCome(found, now).flatMap((alert) => {
    const [from, to] = [alert.from_utc, alert.to_utc].map((time) => Date.parse(time))
    const inside = points.filter(({ lat, lon, at }) => at >= now - EVERY && at >= from && at < to && alert.areas.some((ring) => isInside(ring, lat, lon)))
    return inside.length ? [{ alert, areas: alert.areas, from: inside[0], to: inside.at(-1) }] : []
  }).sort((a, b) => a.from.at - b.from.at)
  return all.reduce((told, one) => {
    const i = told.findLastIndex(({ alert, to }) => sameAlert(alert, one.alert) && one.from.at - to.at <= JOIN)
    if (i < 0) return [...told, one]
    const { alert, areas, from, to } = told[i]
    const [first, last] = [[alert.from_utc, one.alert.from_utc].toSorted()[0], [alert.to_utc, one.alert.to_utc].toSorted()[1]]
    return told.with(i, { alert: { ...alert, from_utc: first, to_utc: last }, areas: [...areas, ...one.areas], from, to: to.at > one.to.at ? to : one.to })
  }, [])
}

/** Those alerts as the list tells them: one for each colour, with all that they name, unless there is a time without any between two of them. */
export const alertsToTell = (onWay) => onWay.reduce((told, one) => {
  const { short, level, from_utc: from, to_utc: to, text } = one.alert
  const i = told.findIndex(({ alert }) => alert.short === short && alert.level === level && from <= alert.to_utc && to >= alert.from_utc)
  if (i < 0) return [...told, one]
  const { alert } = told[i]
  const [first, last] = [[alert.from_utc, from].toSorted()[0], [alert.to_utc, to].toSorted()[1]]
  return told.with(i, { ...told[i], alert: { ...alert, from_utc: first, to_utc: last, text: [...new Set([alert.text, text])].join(' ') } })
}, [])

export const hourOf = (time) => clock(new Date(time).toISOString())

/** `40 km`, `150 km`: how far a storm is, never better than it is known. */
const farOf = (km) => `${km < 100 ? Math.max(10, Math.round(km / 10) * 10) : Math.round(km / 50) * 50} km`

/** The answer in words: the title, and what to expect from it. */
export function wordsOfTrip({ kind, until, utc, off, arrives, km }, points, now) {
  const [{ at: departs }] = points
  return {
    lost: () => [`El auto está a ${Math.round(off)} km de esta ruta`, 'Conviene calcular otra.'],
    over: () => ['Ese viaje ya terminó'],
    late: () => ['No se sabe: datos atrasados', `La última imagen es de las ${clock(utc)}.`],
    blind: () => ['No se sabe: faltan los datos de rayos', 'Suele durar unos minutos.'],
    south: () => ['No se sabe: muy al sur', 'Ahí el satélite casi no ve rayos.'],
    later: () => ['Todavía no se sabe si habrá tormentas', 'Conviene mirar poco antes de salir.'],
    meet: () => ['Riesgo de tormenta con rayos', departs >= now - LEAVING ? 'Conviene esperar.' : 'Conviene esperar bajo techo.'],
    may: () => ['Podrían llegar rayos al camino', 'Por ahora son pocos.'],
    clear: () => [`No se ven tormentas con rayos hasta las ${hourOf(Math.min(until, arrives))}`, km < FAR_KM ? `Hay una tormenta a unos ${farOf(km)}: conviene volver a mirar.` : 'Puede nacer una: conviene volver a mirar.'],
    free: () => [`Sin tormentas en el camino${arrives > until ? ` hasta las ${hourOf(until)}` : ''}`, `${km < Infinity ? `La tormenta más cercana está a unos ${farOf(km)}` : 'No se ve ninguna en el mapa'}. Sin alertas del SMN.`],
  }[kind]()
}

/** The storms are not known better than this: 5, 10, 15… */
const about = (value) => Math.max(5, Math.round(value / 5) * 5)

/** When a danger is met. One whose end cannot be seen tells none, and a car that is followed reads how long it takes. */
export function hoursOf({ from, to, open }, now, followed = false) {
  const [first, last] = [from, to].map(({ at }) => hourOf(at))
  const minutes = (from.at - now) / MIN
  if (first === last && !open) return `Cerca de las ${first}`
  if (from.at <= now + EVERY) return `Desde ahora${open ? '' : ` hasta las ${last}`}`
  if (followed && minutes <= HORIZON) return `En unos ${about(minutes)} min`
  return open ? `Desde las ${first}` : `${first} a ${last}`
}

/** What to say of a car that is this far from the road, or null. */
export const offOf = (km) => (km <= OFF_KM ? null : `El auto está a ${Math.round(km)} km de esta ruta: horarios aproximados.`)

/** If the car is at the end of the road. With an error of some km its place could be anywhere near. */
export const hasArrived = ({ duration }, { elapsed, off }, error) => elapsed >= duration * 1000 - 2 * MIN && off + error <= OFF_KM

/** Where the car has been standing and since when: the same until it leaves the circle, which an imprecise place widens. */
export const stayOf = (stay, { lat, lon, error }, now) => (stay && distance(stay.lat, stay.lon, lat, lon) < Math.max(STILL_KM, error) ? stay : { lat, lon, since: now })

/**
 * The alarm of a car that stands, or null. The answer of the road counts that the car drives away from what comes from
 * behind, so the place of one that stands is told what "Mi ciudad" would tell a town.
 */
export function waitAlarmOf(data, alerts, { lat, lon, stay }, km, now) {
  if (now - stay.since < STILL_MS) return null
  const place = { lat, lon }
  const outlook = outlookOf(data, place, now)
  const named = alertsAt(alerts, place, now).filter(({ short }) => !short) // the notices call by themselves, see below
  const found = alarmOf({ outlook, alerts: named, name: 'el lugar donde está el auto', utc: data.image_utc, now })
  // With the danger, the kilometre and the storm, closing it also closes the one of the road about that storm.
  return found && { ...found, what: 'Tormenta con rayos', road: [km, km], storm: whoOf(outlook.cell, middle(outlook.line)), frame: [[lon, lat], ...outlook.line], odds: oddsOf(outlook), waits: true }
}

/** The alarms of a car that is followed, as alarmOf in risk.js, the most urgent first, each with the stretch that it is about and its kilometres. */
export function tripAlarmsOf({ stretches, utc }, onWay, now, km) {
  const notices = onWay.filter(({ alert, from }) => alert.short && from.at <= now + HORIZON * MIN)
  const rankOf = ({ from, alert }) => (from.at <= now + 2 * EVERY ? 3 : alert || from.at - Date.parse(utc) <= SURE * MIN ? 2 : 1)
  // Each storm calls from where it is first met, until the car would be out of the whole stretch.
  const storms = stretches.flatMap(({ to, open, storms: met }) => met.map((from) => [{ from, to, open }, 'Tormenta con rayos', from.storm]))
  const calls = [...storms, ...notices.map((notice) => [notice, 'Aviso del SMN por tormenta'])]
  return calls.map(([stretch, what, storm]) => {
    const { from, to, open } = stretch
    const rank = rankOf(stretch)
    const named = hazardsOf(onWay.filter((one) => one.from.at <= to.at && one.to.at >= from.at).map(({ alert }) => alert.text).join(' '))
    const text = [open ? 'No se sabe cuándo se saldría de ese tramo.' : `Se saldría de ese tramo cerca de las ${hourOf(to.at)}.`, named && `El SMN nombra ${named}.`, rank > 1 ? 'Conviene esperar en un lugar techado.' : 'Conviene seguirla de cerca.']
    return {
      level: rank > 1 ? 'red' : 'orange', rank, what, stretch, storm, road: [from.km, to.km], text: text.filter(Boolean).join(' '),
      title: rank === 3 ? `${what} en este tramo` : `${what} en unos ${about((from.at - now) / MIN)} min, a unos ${about(from.km - km)} km`,
    }
  }).sort((a, b) => b.rank - a.rank)
}

/** `404 km a 90 km/h de promedio, unas 4 h 30 min`. `kmh` is the average of the trip, if it has to be told. */
export function lengthOf({ duration, distance: metres, kmh }) {
  const minutes = Math.max(5, Math.round(duration / 300) * 5)
  const [h, m] = [Math.floor(minutes / 60), minutes % 60]
  return `${Math.round(metres / 1000).toLocaleString('es-AR')} km${kmh ? ` a ${kmh} km/h de promedio` : ''}, ${h ? 'unas' : 'unos'} ${[h && `${h}\u00a0h`, (m || !h) && `${m}\u00a0min`].filter(Boolean).join('\u00a0')}`
}

// Measured with invented trips over eight nights, see "The trip" in the README.
export function tripOddsOf({ kind, stretches: [first] }, now) {
  const times = { free: '2 de cada 100', clear: '4 de cada 100', may: '5 de cada 10' }[kind] ?? (kind !== 'meet' ? null : first.from.at <= now + 2 * EVERY ? '9 de cada 10' : '8 de cada 10')
  return times ? `En las pruebas, ${times} veces hubo rayos cerca.` : null
}
