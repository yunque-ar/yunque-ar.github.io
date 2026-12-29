/** Pure helpers of the page: geometry, words and times. No DOM here. */

const EARTH_KM = 6371
const RAD = Math.PI / 180
const STALE_MINUTES = 30
const EXPIRED_MINUTES = 60 // the last time an arrow talks about
const STILL_KMH = 5
const DOUBTFUL_KMH = 100 // without flashes, most of these cells are not found again half an hour later
const TOUCH_KM = 30 // the points of an area are about 35 km apart
const OWN_CORE_KM = 30 // two crowds of lightning of one cell are at least this far apart, see CROWD_APART_KM
const KNOWN_PEOPLE = 5000 // a town that people of other towns know
const KNOWN_KM = 60 // a known town this close is told instead of a nearer hamlet
const FAR_KM = 150
const SCALE_DEG = 6 // farther than this in latitude, the heights of a colour are not the same
const PAST_C = 5 // this much colder than the tropopause, the top has most probably gone through it
export const COUNTRIES = { BO: 'Bolivia', BR: 'Brasil', CL: 'Chile', PE: 'Perú', PY: 'Paraguay', UY: 'Uruguay' }

export const LEVELS = { intense: 'intensa', strong: 'fuerte', moderate: 'moderada' }
const TRENDS = {
  cooling: 'Está creciendo: la nube se hace más alta',
  warming: 'Puede estar debilitándose: la nube pierde altura',
  steady: 'Por ahora se mantiene igual de alta',
}
const TREND_ICONS = { cooling: 'up', warming: 'down', steady: 'steady' }
const FLASH_TRENDS = { rising: ', en aumento', steady: ', estable', falling: ', en baja' }
const NUMBER = new Intl.NumberFormat('es-AR')
const DIRECTIONS = ['norte', 'noreste', 'este', 'sureste', 'sur', 'suroeste', 'oeste', 'noroeste']

const TIME = new Intl.DateTimeFormat('es-AR', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Argentina/Buenos_Aires',
})

/** If a phone draws the page as on a computer (980 px) and then shrinks it, with all its buttons. */
export function isShrunk(page, screen) {
  const side = page.width > page.height ? Math.max : Math.min
  // On a wider screen a wide page only means that the browser is zoomed out.
  return Math.min(screen.width, screen.height) < 600 && page.width > 1.5 * side(screen.width, screen.height)
}

/** Point reached from a place, as [lon, lat]. */
export function destination(lat, lon, bearing, km) {
  const p1 = lat * RAD
  const b = bearing * RAD
  const d = km / EARTH_KM
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b))
  const dlon = Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2))
  return [lon + dlon / RAD, p2 / RAD]
}

/** If a place is inside a closed line of [lon, lat]. */
export function isInside(line, lat, lon) {
  let inside = false
  line.forEach(([x, y], i) => {
    const [px, py] = line.at(i - 1)
    if (y > lat !== py > lat && lon < ((px - x) * (lat - y)) / (py - y) + x) inside = !inside
  })
  return inside
}

/** Closed ring of [lon, lat] points around a place. */
export function circle(lat, lon, km, steps = 48) {
  const ring = Array.from({ length: steps }, (_, i) => destination(lat, lon, (i * 360) / steps, km))
  return [...ring, ring[0]]
}

export const capital = (text) => text[0].toUpperCase() + text.slice(1)

export function direction(bearing) {
  return DIRECTIONS[Math.round(bearing / 45) % 8]
}

/** A speed that cannot be trusted: that of a fast cloud without flashes. */
export const isDoubtful = (cell) => isQuiet(cell.flashes) && cell.speed_kmh > DOUBTFUL_KMH

export function isMoving(cell) {
  return cell.speed_kmh !== null && cell.speed_kmh >= STILL_KMH && !isDoubtful(cell)
}

/** Temperature with its decimal: rounded, -59,6 would look like the next level. */
export const degrees = (celsius) => `${celsius.toFixed(1).replace('-', '−').replace('.', ',')} °C`

/** What the page says about a cell, one sentence per line. When the image is too old, in the past. */
export function describe(cell, expired = false) {
  const title = `Celda ${LEVELS[cell.level]}`
  if (cell.speed_kmh === null) return [title, 'Recién detectada: todavía sin rumbo']
  if (isDoubtful(cell)) return [title, 'Rumbo poco confiable', expired ? undefined : TRENDS[cell.trend]].filter(Boolean)
  const course = `al ${direction(cell.bearing_deg)} a ${Math.round(cell.speed_kmh)} km/h`
  if (expired) return [title, isMoving(cell) ? `Iba ${course}` : 'Estaba casi quieta']
  const movement = isMoving(cell) ? `Va ${course}` : 'Casi quieta'
  return [title, movement, TRENDS[cell.trend]]
}

/** `Rayos` with their number: 1 rayo, 4.597 rayos. */
export const flashCount = (count) => `${NUMBER.format(count)} rayo${count === 1 ? '' : 's'}`

/** The satellite saw no flash. Without data (null) nothing can be said. */
export const isQuiet = (flashes) => flashes === 0

/** What the page says about the flashes of a cell in the 10 minutes of its image. */
export function flashesOf({ flashes, flash_trend: trend }, expired = false) {
  if (isQuiet(flashes)) return 'Sin rayos detectados'
  if (flashes == null) return 'Sin datos de rayos'
  if (expired) return `Tenía ${flashCount(flashes)} en 10 min`
  return `${flashCount(flashes)} en 10 min${FLASH_TRENDS[trend] ?? ''}`
}

/** The top is past the ceiling of most storms. A cloud that cold without flashes is not a storm, and stays moderate. */
export const isPast = (cell) => cell.tropopause_c != null && cell.level === 'intense' && cell.top_c <= cell.tropopause_c - PAST_C

/** `14,5 km`, to half a kilometre: the estimate of NOAA is not finer. Empty when it is not known. */
export const heightText = (km) => (km == null ? '' : `${NUMBER.format(Math.round(km * 2) / 2)} km`)

const STEPS_C = [-52, -60, -68] // LIMITS_C in yunque/height.py

/** The colour that the top of a cloud has on the map: 1 to 3, and 0 for the greys. */
export const stepOf = ({ top_c: top }) => STEPS_C.filter((start) => top <= start).length

/** Kilometres where each colour starts for the storms in view, by their middle latitude, or for the middle of the map. Null if not known. */
export function scaleAt(scale, lats, centre) {
  const lat = lats.toSorted((a, b) => a - b)[Math.floor(lats.length / 2)] ?? centre
  const away = ([middle]) => Math.abs(middle - lat)
  const [near] = (scale ?? []).toSorted((a, b) => away(a) - away(b))
  return near && away(near) <= SCALE_DEG ? near.slice(1) : null
}

/** How high the cloud reaches. Null when there is nothing to say. */
export function heightOf(cell, expired = false) {
  const height = cell.height_km != null && `${expired ? 'llegaba' : 'llega'} a unos ${heightText(cell.height_km)} de altura`
  const past = isPast(cell) && `${expired ? 'superaba' : 'supera'} el techo habitual de las tormentas`
  return height || past ? `La nube ${[height, past].filter(Boolean).join(': ')}` : null
}

/** Only lightning tells a storm from any other high cloud: the infrared alone cannot. Null without data of it. */
const kindOf = ({ flashes }) => (flashes == null ? null : isQuiet(flashes) ? 'Nube alta sin rayos: puede no ser tormenta' : 'Cumulonimbus: nube de tormenta')

/** What the card says first: the course, the height with the colour of the cloud, and the flashes. */
export function figuresOf(cell, expired = false) {
  const { speed_kmh: speed, bearing_deg: turn, flashes, flash_trend: trend } = cell
  const [figure, words] = speed === null ? ['Sin rumbo', 'recién detectada']
    : isDoubtful(cell) ? ['Rumbo', 'poco confiable']
    : !isMoving(cell) ? ['Casi quieta', `menos de ${STILL_KMH} km/h`]
    : [`${Math.round(speed)} km/h`, `${expired ? 'iba ' : ''}al ${direction(turn)}`]
  const [count, when] = flashes == null ? ['Sin datos', 'de rayos']
    : isQuiet(flashes) ? ['Sin rayos', 'detectados']
    : [flashCount(flashes), `en 10 min${(!expired && FLASH_TRENDS[trend]) || ''}`]
  return [
    { ...(isMoving(cell) ? { icon: 'arrow', turn } : { icon: 'dot' }), figure, words },
    cell.height_km != null && { step: stepOf(cell), figure: heightText(cell.height_km), words: 'de altura' },
    { icon: 'bolt', figure: count, words: when },
  ].filter(Boolean)
}

/** What else the card says about a cell, each fact with its icon. `first`: in view without unfolding the card. */
export function factsOf(cell, expired = false) {
  const [, , trend] = describe(cell, expired)
  const kind = kindOf(cell)
  return [
    kind && { icon: 'cloud', tone: 'plain', text: kind, first: isQuiet(cell.flashes) },
    isPast(cell) && { icon: 'height', tone: 'level', text: heightOf(cell, expired) },
    trend && { icon: TREND_ICONS[cell.trend], tone: 'level', text: trend },
  ].filter(Boolean)
}

function duration(minutes) {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} min`
  if (hours >= 48) return `${Math.floor(hours / 24)} días`
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}

export function ageOf(utc, now) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(utc)) / 60000))
  return { text: `hace ${duration(minutes)}`, stale: minutes > STALE_MINUTES, expired: minutes >= EXPIRED_MINUTES }
}

/** When a frame was taken, compared with the latest one. */
export function before(utc, latest) {
  const minutes = Math.round((Date.parse(latest) - Date.parse(utc)) / 60000)
  return minutes === 0 ? 'la última' : `${duration(minutes)} antes`
}

/** Estimated place of the top and its margin at each time. `part` (0 to 1) shortens both while the arrow is being drawn. */
export function reach(cell, margins, part = 1) {
  return [30, 60].map((min) => ({
    min,
    km: margins[min] * part,
    point: destination(cell.lat, cell.lon, cell.bearing_deg, (cell.speed_kmh * min * part) / 60),
  }))
}

/** The levels that have cells, the most intense first. */
export function byLevel(cells) {
  return Object.keys(LEVELS).map((level) => [level, cells.filter((cell) => cell.level === level)]).filter(([, some]) => some.length)
}

/** Argentine time of an image, or of some minutes later. */
export function clock(utc, plusMinutes = 0) {
  return TIME.format(Date.parse(utc) + plusMinutes * 60000)
}

export function countByLevel(cells) {
  const count = { intense: 0, strong: 0, moderate: 0 }
  for (const cell of cells) count[cell.level] += 1
  return count
}

/** How many active cores an image has; null without lightning data. */
export const coresOf = (cores) => (cores ? `${cores.length} núcleo${cores.length === 1 ? '' : 's'} activo${cores.length === 1 ? '' : 's'}` : null)

/** Where the current cells were in an earlier image, with the flashes they had then. */
export function positionsAt(cells, utc) {
  return cells.flatMap((cell) => {
    const point = seenAt(cell, utc)
    return point ? [{ cell, lat: point[1], lon: point[2], flashes: point[6], height: point[8] }] : []
  })
}

/** Km between two places. Flat, which is enough for a few hundred km. */
export function distance(lat1, lon1, lat2, lon2) {
  return EARTH_KM * RAD * Math.hypot(lat2 - lat1, (lon2 - lon1) * Math.cos(lat1 * RAD))
}

/** The town that tells where a place is, with its distance, or null. */
export function townNear(towns, lat, lon) {
  let near = { km: FAR_KM }
  let known = { km: KNOWN_KM }
  for (const { geometry: { coordinates }, properties } of towns ?? []) {
    const km = distance(lat, lon, coordinates[1], coordinates[0])
    if (km < near.km) near = { km, ...properties }
    if (km < known.km && properties.people >= KNOWN_PEOPLE) known = { km, ...properties }
  }
  const town = known.name ? known : near
  return town.name ? town : null
}

/** Where a place is, by the nearest town: `a 23 km de Olavarría`. Null if there is none, or no list of them yet. */
export function placeOf(towns, lat, lon) {
  const town = townNear(towns, lat, lon)
  if (!town) return null
  const name = [town.name, COUNTRIES[town.country]].filter(Boolean).join(', ')
  return town.km < 1 ? `sobre ${name}` : `a ${Math.round(town.km)} km de ${name}`
}

/** What a small screen opens on: the strong and intense cells, and where their arrows end. As [lon, lat]. */
export function openingOf(cells, margins) {
  return cells.filter(({ level }) => level !== 'moderate').flatMap((cell) => [
    [cell.lon, cell.lat], ...(isMoving(cell) ? [reach(cell, margins).at(-1).point] : []),
  ])
}

const seenAt = (cell, utc) => cell.track.find(([time]) => time === utc)

/**
 * The cell whose cloud covers a place, the nearest one if there are several, or null.
 * The area is the one of the latest image: for an earlier one it is moved to where the cloud was.
 */
export function cellAt(cells, lat, lon, utc = null) {
  let best = { cell: null, km: TOUCH_KM }
  for (const cell of cells) {
    const now = cell.track.at(-1)
    const then = utc ? seenAt(cell, utc) : now
    if (!cell.area || !then) continue
    const [north, east] = [then[4] - now[4], then[5] - now[5]]
    for (const [areaLat, areaLon] of cell.area) {
      const km = distance(lat, lon, areaLat + north, areaLon + east)
      if (km < best.km) best = { cell, km }
    }
  }
  return best.cell
}

/** If a closed line of [lon, lat] passes over what a point of an area covers: by a side of it, even with no corner there. */
export function passesOver(line, lat, lon) {
  const flat = Math.cos(lat * RAD)
  return line.some(([x, y], i) => {
    const [px, py] = line.at(i - 1)
    const [dx, dy] = [(px - x) * flat, py - y]
    const part = Math.min(1, Math.max(0, ((lon - x) * flat * dx + (lat - y) * dy) / (dx * dx + dy * dy || 1)))
    return distance(lat, lon, y + (py - y) * part, x + (px - x) * part) < TOUCH_KM
  })
}

/**
 * The active cores of the latest image in the cloud of a cell that are not the one of its point: they have no arrow of
 * their own, and may go another way. Null if there is none.
 */
export function strayCoresOf(cell, cells, cores) {
  if (cell.speed_kmh === null) return null
  const stray = (cores ?? []).filter((line) => {
    if (isInside(line, cell.lat, cell.lon) || line.some(([x, y]) => distance(cell.lat, cell.lon, y, x) <= OWN_CORE_KM)) return false
    const [lon, lat] = [0, 1].map((i) => line.reduce((sum, point) => sum + point[i], 0) / line.length)
    return cellAt(cells, lat, lon)?.id === cell.id
  }).length
  if (!stray) return null
  const zones = stray === 1 ? 'otra zona de rayos' : `otras ${stray} zonas de rayos`
  return { icon: 'core', tone: 'core', text: `Hay ${zones} sin flecha propia: su rumbo puede ser distinto.` }
}

/** Where the point of a cell was, image by image, up to the given one. As [lon, lat]. */
export function routeOf(cell, utc) {
  return cell.track.filter(([time]) => Date.parse(time) <= Date.parse(utc)).map(([, lat, lon]) => [lon, lat])
}

/** The flashes of a cell in one of its images. */
export function thenOf(cell, utc) {
  const point = seenAt(cell, utc)
  const flashes = point?.[6]
  const seen = !point ? 'todavía no se había detectado' : flashes == null ? 'sin datos de rayos' : isQuiet(flashes) ? 'sin rayos detectados' : `${flashCount(flashes)} en 10 min`
  return `A las ${clock(utc)}: ${seen}`
}
