/** "Does it come to my town?": the search of a town and what its nearest storms are about to do. No DOM here. */

import { ageOf, cellAt, clock, COUNTRIES, destination, direction, distance, isInside, isMoving } from './geo.js'

const RAD = Math.PI / 180
const DEGREE_KM = 111.2
const MOST = 8 // towns in the answer to a search
const ALIASES = {
  primero: '1', dos: '2', tres: '3', cinco: '5', nueve: '9', veinticinco: '25',
  general: 'gral', coronel: 'cnel', gobernador: 'gdor', santa: 'sta', santo: 'sto', 'ciudad de buenos aires': 'caba capital federal',
}

// Measured with eight nights of 2026, see "Does it come to my town?" in the README.
const HERE_KM = 15
const SPREAD_KM = 0.2 // more margin per minute ahead
const PASS_KM = 20 // lightning that goes by closer than this may fall in the town
const ENOUGH = 6 // flashes that would go by, each one once per step: with fewer than these, it came less than half of the times
const STEPS = [10, 20, 30, 40, 50, 60]
const EARLY = 20 // minutes that a storm may come before its time, and after it
const LATE = 30
const NEAR_KM = 60
export const SOUTH = -52 // past it the satellite sees almost no lightning
const ODDS = { may: '4 de cada 10', under: '1 de cada 10', near: '2 de cada 10', clear: '1 de cada 100' }
const COMING = [[30, '6 de cada 10'], [100, '7 de cada 10'], [Infinity, '9 de cada 10']] // with fewer flashes than these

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

/** The places with lightning that will be this close to a place, these minutes after the image. */
const lightningBy = (lightning, { lat, lon }, min, within) => lightning.filter(([x, y, , east, north]) => {
  const hours = min / 60
  return distance(lat, lon, y + (north * hours) / DEGREE_KM, x + (east * hours) / DEGREE_KM / Math.cos(y * RAD)) <= within
})

/** What the lightning of the latest image is about to do to a place. */
export function outlookOf(data, { lat, lon }, now) {
  const { image_utc: utc, cells, frames, lightning } = data
  if (ageOf(utc, now).expired) return { kind: 'late' }
  if (lat < SOUTH) return { kind: 'south' }
  if (!frames.at(-1).cores || !lightning) return { kind: 'blind' }
  const storms = coresNow(data).map((core) => {
    const { line } = core
    const [x, y] = middle(line)
    const km = isInside(line, lat, lon) ? 0 : farFrom(line, lat, lon)
    const from = (Math.atan2((x - lon) * Math.cos(lat * RAD), y - lat) / RAD + 360) % 360
    return { ...core, km, from }
  }).sort((a, b) => a.km - b.km)
  if (storms[0]?.km <= HERE_KM) return { ...storms[0], kind: 'here' }
  const by = (min, within) => lightningBy(lightning, { lat, lon }, min, within)
  const whose = (places) => {
    const line = places.map(([x, y]) => [x, y])
    const [x, y] = middle(line)
    return { line, cell: cellAt(cells, y, x) }
  }
  const here = by(0, HERE_KM)
  if (here.length) return { ...whose(here), kind: 'here' }
  // A storm goes on with its lightning: each flash falls again every ten minutes, further along its way.
  const passing = STEPS.map((min) => by(min, PASS_KM))
  const flashes = passing.flat().reduce((sum, [, , count]) => sum + count, 0)
  if (flashes) return { ...whose([...new Set(passing.flat())]), kind: flashes < ENOUGH ? 'may' : 'coming', flashes, minutes: STEPS.find((_, i) => passing[i].length) }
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
    here: () => [`Hay rayos en ${name} o a menos de ${HERE_KM} km`, `Así estaba en la imagen de las ${clock(utc)}.`],
    coming: () => [`Una tormenta con rayos va hacia ${name}`, timesOf(minutes, utc, now)],
    may: () => [`Podrían llegar rayos a ${name}`, 'Por ahora son pocos los que van hacia ahí.'],
    under: () => [`La nube de una tormenta cubre ${name}`, 'Sus rayos se concentran en otra parte, pero pueden llegar.'],
    near: () => [`Hay una tormenta con rayos a ${Math.round(km)} km al ${direction(from)} de ${name}`, courseOf(motion)],
    clear: () => [`No se ve ninguna tormenta con rayos que llegue a ${name} antes de las ${end}`, 'Igual puede nacer una cerca, y eso no se anticipa.'],
  }[kind]()
}

/** How often lightning came within the next hour after each answer, or null for the answers that do not look ahead. */
export function oddsOf({ kind, flashes }) {
  const times = kind === 'coming' ? COMING.find(([fewer]) => flashes < fewer)[1] : ODDS[kind]
  return times ? `En ocho noches de prueba, ${times} veces que dio esta respuesta hubo rayos a ${HERE_KM} km o menos en la hora siguiente.` : null
}
