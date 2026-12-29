/** What the SMN warns about, and when a storm deserves an alarm where the person is. No DOM here. */

import { clock, distance, isInside, passesOver } from './geo.js'
import { wordsOf } from './town.js'

const AHEAD_MS = 24 * 3600 * 1000
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
const LIST = new Intl.ListFormat('es')
const COLOURS = { yellow: 'amarilla', orange: 'naranja', red: 'roja' }
const ORDER = Object.keys(COLOURS)

export const SURE = 40 // minutes: up to here 7 of 10 storms arrived, and later only half, see the README
const SAME_KM = 15 // on the road: closer than this, two alarms may be about the same storm
const APART_KM = 30 // two storms farther apart than this call each by itself; not measured
const ROOM = 0.5 // degrees: more than what a point of a cloud covers around it
const SHELTER = 'Buscar refugio en un edificio, una casa o un vehículo cerrado.' // the advice of the SMN

export const isCurrent = (alert, now) => Date.parse(alert.from_utc) <= now && Date.parse(alert.to_utc) > now

/** The alerts in force or that start in the next 24 hours: first what is about to happen, then the worst, then the soonest. */
export function toCome(found, now) {
  return (found?.alerts ?? [])
    .filter(({ from_utc: from, to_utc: to }) => Date.parse(to) > now && Date.parse(from) <= now + AHEAD_MS)
    .sort((a, b) => b.short - a.short || isCurrent(b, now) - isCurrent(a, now) || ORDER.indexOf(b.level) - ORDER.indexOf(a.level) || a.from_utc.localeCompare(b.from_utc))
}

export const alertsAt = (found, { lat, lon }, now) => toCome(found, now).filter(({ areas }) => areas.some((ring) => isInside(ring, lat, lon)))

/** The SMN only issues alerts for Argentina: outside it, "there are none" would read as "nobody sees a danger". */
export const noAlertsOf = (abroad, where) => (abroad ? 'El SMN solo emite alertas para Argentina.' : `Sin alertas del SMN por tormentas ${where}.`)

export const titleOf = ({ short, level }) => (short ? 'Aviso del SMN a muy corto plazo' : `Alerta ${COLOURS[level]} del SMN por tormentas`)

/** Its hours, with the day when it is not today. The SMN ends them a second before the hour. */
export function whenOf({ from_utc: from, to_utc: to }, now) {
  const today = Date.parse(DAY.format(now))
  const daysTo = (time) => (Date.parse(DAY.format(time)) - today) / 86400000
  const hour = (time) => clock(new Date(time).toISOString())
  // At 23:50, "las 00:55 de mañana" reads as a day later: from noon on, the small hours that come are of this night.
  const isTonight = (time) => daysTo(time) === 1 && hour(time) < '06:00' && hour(now) >= '12:00'
  const at = (time) => {
    if (daysTo(time) === 1 && hour(time) === '00:00') return 'la medianoche'
    return `las ${hour(time)}${isTonight(time) ? '' : ['', ' de mañana', ' de pasado mañana'][daysTo(time)] ?? ''}`
  }
  const [start, end] = [Date.parse(from), Math.ceil(Date.parse(to) / 60000) * 60000]
  if (start <= now) return `Vigente hasta ${at(end)}`
  if (daysTo(start) === 1 && daysTo(end) === 1) return `${isTonight(start) && hour(end) <= '06:00' ? 'Esta noche' : 'Mañana'}, de ${hour(start)} a ${hour(end)}`
  return `Desde ${at(start)} hasta ${at(end)}`
}

/** The first of the alerts of a place in one line, and how many come after it. */
export function briefOf([first, ...others], now) {
  const when = whenOf(first, now).replace('Vigente ', '').replace('Mañana,', 'mañana').replace('Esta noche,', 'esta noche').replace('Desde', 'desde')
  const more = others.length ? `. Después, ${others.length === 1 ? 'otra' : `otras ${others.length}`}` : ''
  return `${titleOf(first).replace(' por tormentas', '')}, ${when}${more}`
}

/** What the card of a storm says about the alerts that its cloud touches. `unread` tells that some could not be read. */
export function alertFactOf(found, cell, now, { unread = null, abroad = false } = {}) {
  const cloud = [[cell.lat, cell.lon], ...(cell.area ?? [])] // places that it covers, not its outline
  const [south, west] = [0, 1].map((i) => Math.min(...cloud.map((place) => place[i])) - ROOM)
  const [north, east] = [0, 1].map((i) => Math.max(...cloud.map((place) => place[i])) + ROOM)
  // Most areas are far away, and looking at each one point by point would hold a phone.
  const isFar = (ring) => [([, lat]) => lat < south, ([, lat]) => lat > north, ([lon]) => lon < west, ([lon]) => lon > east].some((out) => ring.every(out))
  const touches = (ring) => !isFar(ring) && (cloud.some(([lat, lon]) => isInside(ring, lat, lon)) || (cell.area ?? []).some(([lat, lon]) => passesOver(ring, lat, lon)))
  const alert = toCome(found, now).find(({ areas }) => areas.some(touches))
  if (!alert) {
    const none = noAlertsOf(abroad, 'en esta zona en las próximas 24 horas')
    return { icon: 'warning', tone: 'plain', text: unread ?? `${none} Eso no descarta el peligro.` }
  }
  return { icon: 'warning', risk: alert.level, text: [`${titleOf(alert)}.`, `${whenOf(alert, now)}.`, unread].filter(Boolean).join(' ') }
}

/** The dangers that a text of the SMN names, or an empty text: of several winds, the strongest. Yunque cannot see hail or wind. */
export function hazardsOf(text) {
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const winds = [...plain.matchAll(/rafagas[^.;]*?(superar[^.;]*?)?(\d+) km\/h/g)]
  const [, more, kmh] = winds.toSorted((a, b) => b[2] - a[2] || Boolean(b[1]) - Boolean(a[1]))[0] ?? []
  return LIST.format([
    plain.includes('granizo') && 'granizo',
    kmh ? `ráfagas de ${more ? 'más de' : 'hasta'} ${kmh} km/h` : plain.includes('rafagas') && 'ráfagas',
    /abundantes precipitaciones|lluvias? intensas?/.test(plain) && 'mucha lluvia en poco tiempo',
  ].filter(Boolean))
}

/** A place inside a closed line of [lon, lat]: the middle of its widest stretch at half its height. */
export function middleOf(ring) {
  const lats = ring.map(([, y]) => y)
  const lat = (Math.min(...lats) + Math.max(...lats)) / 2 + 1e-6 // clear of the corners, which are on a grid
  const cuts = ring.flatMap(([x, y], i) => {
    const [px, py] = ring.at(i - 1)
    return y > lat !== py > lat ? [((px - x) * (lat - y)) / (py - y) + x] : []
  }).sort((a, b) => a - b)
  const stretches = cuts.flatMap((west, i) => (i % 2 ? [] : [[west, cuts[i + 1]]]))
  const [west, east] = stretches.reduce((best, one) => (one[1] - one[0] > best[1] - best[0] ? one : best), [ring[0][0], ring[0][0]])
  return [(west + east) / 2, lat]
}

/** The alarm for where the person is, or null. `alerts` are those of the SMN for that place. */
export function alarmOf({ outlook, alerts, name, utc, now }) {
  const active = alerts.filter((alert) => isCurrent(alert, now))
  const notice = active.find(({ short }) => short)
  const here = outlook.kind === 'here'
  const coming = outlook.kind === 'coming'
  if (!notice && !here && !coming) return null
  const rank = notice || here ? 3 : outlook.minutes <= SURE ? 2 : 1
  const [title, when] = here || coming ? wordsOf(outlook, name, utc, now) : [`El SMN avisa de una tormenta en ${name}`, `${whenOf(notice, now)}.`]
  const named = hazardsOf(notice ? notice.text : active.map(({ text }) => text).join(' '))
  const text = [when, named && `El SMN nombra ${named}.`, rank > 1 ? SHELTER : 'Conviene seguirla de cerca.'].filter(Boolean).join(' ')
  return { level: rank > 1 ? 'red' : 'orange', rank, title, text }
}

/**
 * The alarms of the place of the device and of the trip, the most urgent first. A car that stands is at the place of the
 * device: one call for it is enough.
 */
export function callsOf(here, onTrip) {
  const rest = onTrip.filter((one) => !(one.waits && here && here.rank >= one.rank))
  return [here, ...rest].filter(Boolean).toSorted((a, b) => b.rank - a.rank)
}

/** If two storms are one for an alarm: the same cell as it moves, or lightning close to each other. */
export const isOneStorm = (a, b) => Boolean(a.id && a.id === b.id) || distance(a.lat, a.lon, b.lat, b.lon) <= APART_KM

/** If two alarms are about the same: the place of the device, or the same danger in the same stretch and of one storm. */
export const isSame = (a, b) =>
  a.what === b.what && (!a.road || (a.road[0] <= b.road[1] + SAME_KM && b.road[0] <= a.road[1] + SAME_KM && (!a.storm || !b.storm || isOneStorm(a.storm, b.storm))))

/** If an alarm, or a worse one about the same, is in a list of those that were told, and was told after `since`. */
export const wasTold = (alarm, told, since) => told.some((one) => isSame(alarm, one) && alarm.rank <= one.rank && one.at > since)
