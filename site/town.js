/** "Does it come to my town?": the search of a town and what its nearest storms are about to do. No DOM here. */

import { ageOf, cellAt, clock, COUNTRIES, destination, direction, distance, isInside, isMoving } from './geo.js'

const RAD = Math.PI / 180
const MOST = 8 // towns in the answer to a search
const ALIASES = {
  primero: '1', dos: '2', tres: '3', cinco: '5', nueve: '9', veinticinco: '25',
  general: 'gral', coronel: 'cnel', gobernador: 'gdor', santa: 'sta', santo: 'sto', 'ciudad de buenos aires': 'caba capital federal',
}

// Measured with five nights of December 2026, see "Does it come to my town?" in the README.
const HERE_KM = 15
const SPREAD_KM = 0.2 // more margin per minute ahead
const STEPS = [0, 10, 20, 30, 40, 50, 60]
const EARLY = 30 // minutes that a storm may come before its time, and after it
const LATE = 20
const NEAR_KM = 60
export const SOUTH = -52 // past it the satellite sees almost no lightning
const ODDS = { under: '3 de cada 10', near: '1 de cada 4', clear: '2 de cada 100' }
const COMING = [[20, '9 de cada 10'], [40, '8 de cada 10'], [60, '6 de cada 10']] // up to these minutes from the image

const isAbroad = ({ properties }) => properties.country !== 'AR'
const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const wordsIn = (text) => plain(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const aliasesOf = (text) => Object.entries(ALIASES).flatMap(([word, short]) => (` ${text} `.includes(` ${word} `) ? short.split(' ') : []))

/** The towns with a province whose name, province or country start with the words of a search. Argentina, then the best known. */
export function findTowns(towns, text) {
  const asked = wordsIn(text)
  if (asked.join('').length < 2) return []
  const has = (words) => asked.every((start) => words.some((word) => word.startsWith(start)))
  return towns
    .filter(({ properties }) => properties.province)
    .map((town) => {
      const name = wordsIn(town.properties.name)
      const all = [...name, ...wordsIn(town.properties.province), ...wordsIn(COUNTRIES[town.properties.country] ?? '')]
      const rank = name.join(' ').startsWith(asked.join(' ')) ? 0 : has([...name, ...aliasesOf(all.join(' '))]) ? 1 : has(all) ? 2 : 3
      return { town, rank }
    })
    .filter(({ rank }) => rank < 3)
    .sort((a, b) => a.rank - b.rank || isAbroad(a.town) - isAbroad(b.town) || b.town.properties.people - a.town.properties.people)
    .slice(0, MOST)
    .map(({ town }) => town)
}

/** `San Martín, Mendoza`, and its people where two of the same province share their name. */
export function labelOf({ properties: { name, province, country, people } }, towns) {
  const label = [name, province, COUNTRIES[country]].filter(Boolean).join(', ')
  const same = towns.filter(({ properties: p }) => p.name === name && p.province === province && p.country === country)
  return same.length > 1 ? `${label} (${people.toLocaleString('es-AR')} habitantes)` : label
}

export const middle = (line) => [0, 1].map((i) => line.reduce((sum, point) => sum + point[i], 0) / line.length)
const farFrom = (line, lat, lon) => Math.min(...line.map(([x, y]) => distance(lat, lon, y, x)))

/** The active cores of the latest image: their line, how each one moves and the cell under it, if any. */
export const coresNow = ({ cells, cores, frames }) => frames.at(-1).cores.map((line, i) => {
  const [lon, lat] = middle(line)
  const cell = cellAt(cells, lat, lon)
  return { line, motion: cores?.[i] ?? cell ?? { speed_kmh: null }, cell } // data of before METHOD 4 has no `cores`
})

/** If a core will be over a place, or close to it, these minutes after the image. The place moves back instead of the whole core. */
export function reaches({ line, motion }, { lat, lon }, min) {
  const [x, y] = isMoving(motion) ? destination(lat, lon, motion.bearing_deg + 180, (motion.speed_kmh * min) / 60) : [lon, lat]
  return isInside(line, y, x) || farFrom(line, y, x) <= HERE_KM + SPREAD_KM * min
}

/** Minutes until a core reaches a place with its course, or null. */
const minutesTo = (storm, lat, lon) => (isMoving(storm.motion) ? STEPS.find((min) => reaches(storm, { lat, lon }, min)) ?? null : null)

/** What the active cores of the latest image are about to do to a place. */
export function outlookOf(data, { lat, lon }, now) {
  const { image_utc: utc, cells, frames } = data
  if (ageOf(utc, now).expired) return { kind: 'late' }
  if (lat < SOUTH) return { kind: 'south' }
  if (!frames.at(-1).cores) return { kind: 'blind' }
  const storms = coresNow(data).map((core) => {
    const { line } = core
    const [x, y] = middle(line)
    const km = isInside(line, lat, lon) ? 0 : farFrom(line, lat, lon)
    const from = (Math.atan2((x - lon) * Math.cos(lat * RAD), y - lat) / RAD + 360) % 360
    const storm = { ...core, km, from }
    return { ...storm, minutes: minutesTo(storm, lat, lon) }
  }).sort((a, b) => a.km - b.km)
  if (storms[0]?.km <= HERE_KM) return { ...storms[0], kind: 'here' }
  const coming = storms.filter(({ minutes }) => minutes !== null).sort((a, b) => a.minutes - b.minutes)
  if (coming.length) return { ...coming[0], kind: 'coming' }
  const cover = cellAt(cells, lat, lon)
  if (cover?.flashes) return { kind: 'under', cell: cover }
  return storms[0]?.km <= NEAR_KM ? { ...storms[0], kind: 'near' } : { kind: 'clear' }
}

function timesOf(minutes, utc, now) {
  const age = (now - Date.parse(utc)) / 60000
  const until = clock(utc, minutes + LATE)
  if (minutes + LATE <= age) return 'Ya podría haber llegado.'
  return minutes - EARLY <= age ? `Podría llegar en cualquier momento, antes de las ${until}.` : `Podría llegar entre las ${clock(utc, minutes - EARLY)} y las ${until}.`
}

function courseOf(motion) {
  if (motion.speed_kmh === null) return 'Todavía no se sabe hacia dónde va.'
  return isMoving(motion) ? 'Su rumbo no pasa por ahí, pero puede cambiar de rumbo o crecer.' : 'Casi no se mueve, pero puede crecer.'
}

/** The outlook of a town in words: the answer, and what to expect from it. */
export function wordsOf({ kind, motion, km, from, minutes }, name, utc, now) {
  const end = clock(utc, STEPS.at(-1))
  return {
    late: () => ['No se puede decir con datos atrasados', `La última imagen es de las ${clock(utc)}.`],
    blind: () => ['No se puede decir sin datos de rayos', 'La última imagen llegó sin ellos. Suele durar unos minutos.'],
    south: () => ['No se puede decir tan al sur', 'El satélite casi no ve rayos más allá de los 52° S.'],
    here: () => [`Hay una tormenta con rayos en ${name} o a menos de ${HERE_KM} km`, `Así estaba en la imagen de las ${clock(utc)}.`],
    coming: () => [`Una tormenta con rayos va hacia ${name}`, timesOf(minutes, utc, now)],
    under: () => [`La nube de una tormenta cubre ${name}`, 'Sus rayos se concentran en otra parte, pero pueden llegar.'],
    near: () => [`Hay una tormenta con rayos a ${Math.round(km)} km al ${direction(from)} de ${name}`, courseOf(motion)],
    clear: () => [`No se ve ninguna tormenta con rayos que llegue a ${name} antes de las ${end}`, 'Igual puede nacer una cerca, y eso no se anticipa.'],
  }[kind]()
}

/** How often lightning came within the next hour after each answer, or null for the answers that do not look ahead. */
export function oddsOf({ kind, minutes }) {
  const times = kind === 'coming' ? COMING.find(([most]) => minutes <= most)[1] : ODDS[kind]
  return times ? `En cinco noches de prueba, ${times} veces que dio esta respuesta hubo rayos a ${HERE_KM} km o menos en la hora siguiente.` : null
}
