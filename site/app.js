import { AttributionControl, Map, Marker, NavigationControl, Popup } from './vendor/maplibre-gl.mjs'
import { expectedOf, forecastOf, isFresh, reportOf, skyOf, stormOf, turnOf, viewOf, windOf } from './airports.js'
import { ageOf, before, byLevel, capital, cellAt, circle, clock, coresOf, countByLevel, degrees, describe, distance, factsOf, figuresOf, flashCount, flashesOf, heightText, isMoving, isQuiet, isShrunk, LEVELS, openingOf, placeOf, positionsAt, reach, routeOf, scaleAt, stepOf, strayCoresOf, thenOf, townNear } from './geo.js'
import { BLANK, mapStyle, NEAR_ZOOM, RISK, THEMES, unlisted } from './mapstyle.js'
import { alarmOf, alertFactOf, alertsAt, briefOf, callsOf, hazardsOf, isSame, middleOf, noAlertsOf, titleOf, toCome, wasTold, whenOf } from './risk.js'
import { findTowns, labelOf, oddsOf, outlookOf, wordsOf } from './town.js'
import { tripPanel } from './trip-panel.js'
import { follow, mayFollow, ring, setLoud } from './watch.js'

const DATA = 'data/'
const SEE_CLOUDS = 'Ver dónde está cubierto'
const LOST = 'Esta celda ya no se distingue: pudo unirse a otra, dividirse, deshacerse o irse al mar.'
const ASK_TOWN = 'Mi ciudad o mi ruta'
const TRIP_ZOOM = 9
const STORM_RED = '#d3261c' // with white over it; the red of the alerts is too light for that
const HOUR_PX = 80 // room beside a road for its hours
const FIX_MAP = 'https://www.openstreetmap.org/fixthemap'
const NO_AIRPORTS = 'No se pudieron leer los reportes de los aeropuertos.'
const REFRESH_MS = 2 * 60 * 1000
const FRAME_MS = 450
const GROW_MS = 700
const CREDITS_MS = 6000
const COPIED_MS = 4000
const BY_HAND_MS = 20000 // to copy the link by hand when the browser does not let the page do it
const TOUCH_PX = 22
const PIN_PX = 48 // the mark of a town, over its place
const PORT_ZOOM = 6 // an airport opens with its region around, a bit closer than where its mark begins
const STORM_ZOOM = 6.5 // closer than this, only a piece of a large storm fits
const COUNTRY = [[-72, -40], [-48, -22]] // where the storms are: what the page opens on, with the south of Brazil
const ARGENTINA = [[-73.6, -55.1], [-53.6, -21.8]] // what "Ver todo el país" shows, from Jujuy to Ushuaia
const LOW_PX = 400 // the map of a phone on its side: Argentina does not fit in it
const SMALL_PX = 480 // the shorter side of the map of a phone, upright or not: with the whole country in view its arrows are too short
const THEME_KEY = 'yunque-map'
const HINT_KEY = 'yunque-hint'
const FADE_KEY = 'yunque-fade'
const TOWN_KEY = 'yunque-town'
const HERE = 'here' // kept instead of the place, which is never written down
const MOVED_KM = 1
const ALERTS = 'https://www.smn.gob.ar/alertas'
const OLD_ALERTS_MS = 3 * 3600 * 1000 // the page reads them every 10 minutes: something is wrong
const QUIET_MS = 3600 * 1000 // a closed alarm waits this, unless it gets worse: then a storm that is still there is worth another call
const RING_MS = 110 * 1000 // an alarm that nobody closes rings again with each reading of the data
const PHONE = matchMedia('(max-width: 45em), (max-height: 480px)')

const $ = (id) => document.getElementById(id)

let map
let theme = 'dark'
let cloudy = false // the map shows every cloud instead of the storms. Never when the page opens
let strength = 1 // of the picture of the storms
let ready = false // the map can be drawn on
let data = null
let shown = 0
let selected = null // id of the chosen cell
let airport = null // code of the airport on the card; its cell stays chosen
let hovered = null // what is under the mouse, as `touched` gives it
let marks = [] // the points on the map that can be touched
let popup = null
let sheet = null // the text of the alert that was touched
let towns = null
let town = null // the one that the person chose, from `towns`
let pin = null // its mark on the map
let unfollow = () => {} // stops the reading of the place of the device
let carMark = null
let led = false // the map goes with the car that is followed, until the person moves it
let mode = 'town' // what the panel of the top shows: a town or a trip
let alerts = null // those of the SMN
let risk = null // the alert that was touched
let closed = [] // the alarms that the person closed, and when
let rung = [] // those that sounded, in the same way
let calling = null // the alarm on the screen
let moved = false // the map is where the person left it, and only they move it
let lost = null // the title of the storm that was on the card and is no longer in the latest image
let fromList = false // the card was opened from the list, and closing it goes back there
let view = null // puts the map again on what it was last moved to, until the person moves it
let toldAll = false // the answer of the town shows all its data on a phone
let unfolded = false // the cell showed all its data when its airport was opened, and going back shows them again
let noSky = false // the satellite picture failed
let timer = null
let loading = null // the playback that waits for its images
let growing = 0
let noData = false // not even the first image could be read
let expired = false // the latest image is so old that its arrows talk about the past
let noMap = false
let noBaseMap = false
let noAlerts = false // without them the map would look as if there were none
let copied = 0 // the timer of its message

const collection = (features) => ({ type: 'FeatureCollection', features })
const feature = (type, coordinates, properties) => ({ type: 'Feature', geometry: { type, coordinates }, properties })
const isLatest = () => !data || shown === data.frames.length - 1 // without data there is no earlier image on the map
const isPlaying = () => Boolean(timer || loading)
const pictureOf = ({ url, clouds }) => (cloudy ? clouds : url) // the clouds of an image may be missing
const drawSky = () => {
  const picture = pictureOf(data.frames[shown])
  map.getSource('sky').updateImage({ url: picture ? DATA + picture : BLANK })
}
const cellOf = (id) => data.cells.find((cell) => cell.id === id)
const isLow = ({ view }) => Boolean(view) && !expired // fog of old data may have lifted
const signOf = (a) => (isLow(a) ? 'fog' : a.taf?.storm ? 'storm' : 'plane')
const airportOf = (code) => data.airports?.find((a) => a.code === code)

/** Zones and arrows of the latest image. `part` goes from 0 to 1 while they grow: all of them, or only those of one cell. */
function projections(part, only = null) {
  const zones = []
  const arrows = []
  for (const cell of data.cells.filter(isMoving)) {
    const properties = { id: cell.id, level: cell.level, quiet: isQuiet(cell.flashes) }
    const steps = reach(cell, data.margins_km, only && cell.id !== only ? 1 : part)
    // The times go to one side of the arrow, so that they cover neither it nor the cell.
    const side = (cell.bearing_deg * Math.PI) / 180
    const offset = [4.6 * Math.cos(side), 1.5 * Math.sin(side)]
    for (const { min, km, point: [lon, lat] } of steps) {
      zones.push(feature('Polygon', [circle(lat, lon, km)], { ...properties, min, offset, at: `hacia las ${clock(data.image_utc, min)}` }))
    }
    const tip = steps.at(-1).point
    arrows.push(feature('LineString', [[cell.lon, cell.lat], tip], properties))
    arrows.push(feature('Point', tip, { ...properties, bearing: cell.bearing_deg }))
  }
  return { zones: collection(zones), arrows: collection(arrows) }
}

function drawProjections({ zones, arrows }) {
  map.getSource('zones').setData(zones)
  map.getSource('arrows').setData(arrows)
}

/** The arrows leave from the cells, and their margin widens with the time ahead. */
function growProjections(only = null) {
  cancelAnimationFrame(growing)
  if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return drawProjections(projections(1))
  const from = performance.now()
  const step = (now) => {
    const time = Math.min(1, Math.max(0, now - from) / GROW_MS)
    drawProjections(projections(Math.max(0.02, 1 - (1 - time) ** 4), only))
    if (time < 1) growing = requestAnimationFrame(step)
  }
  growing = requestAnimationFrame(step)
}

function drawFrame() {
  drawTime()
  if (cloudy) drawNotice() // without its clouds, an image would look like a clear sky
  if (!ready) return
  const frame = data.frames[shown]
  const latest = isLatest()
  const centres = latest
    ? data.cells.map((cell) => ({ cell, lat: cell.lat, lon: cell.lon, flashes: cell.flashes, height: cell.height_km }))
    : positionsAt(data.cells, frame.utc)
  const airports = latest ? (data.airports ?? []) : []
  marks = [...centres.map(({ cell, lat, lon }) => ({ cell, lat, lon })), ...airports.map((a) => ({ airport: a, lat: a.lat, lon: a.lon }))]
  map.getSource('airports').setData(collection(airports.map((a) => feature('Point', [a.lon, a.lat], { sign: signOf(a) }))))
  drawRisks()
  drawSky()
  map.getSource('cores').setData(collection((frame.cores ?? []).map((line) => feature('LineString', line, {}))))
  map.getSource('cells').setData(
    collection(centres.map(({ cell, lat, lon, flashes, height }) => feature('Point', [lon, lat], { id: cell.id, level: cell.level, quiet: isQuiet(flashes), height: heightText(height) }))),
  )
  drawRuler()
  cancelAnimationFrame(growing)
  if (latest && !ageOf(data.image_utc, Date.now()).expired) growProjections()
  else drawProjections({ zones: collection([]), arrows: collection([]) })
  paintChosen()
}

/** Time of the frame on screen. */
function drawTime() {
  const { utc } = data.frames[shown]
  const words = before(utc, data.image_utc)
  const track = $('slider').parentElement
  track.classList.toggle('past', !isLatest()) // the latest image is at the end of the line, which already has its hour
  $('time').replaceChildren(bold(clock(utc)), ` ${words}`)
  $('slider').value = shown
  track.style.setProperty('--done', `${(100 * shown) / Math.max(1, data.frames.length - 1)}%`)
  $('slider').setAttribute('aria-valuetext', `${clock(utc)}, ${words}`)
}

/** Cells and age of the latest image. */
function drawStatus() {
  for (const [level, count] of Object.entries(countByLevel(data.cells))) {
    $(level).replaceChildren(bold(count), ` ${LEVELS[level]}${count === 1 ? '' : 's'}`)
  }
  $('total').textContent = data.cells.length // on a phone the header has no room for the counts
  const cores = coresOf(data.frames.at(-1).cores)
  $('cores').hidden = !cores
  $('cores').lastElementChild.textContent = cores ?? ''
  const age = ageOf(data.image_utc, Date.now())
  // Read aloud when the image changes or gets old, not every time its age does.
  const news = `${data.image_utc} ${age.stale}`
  $('status').ariaLive = $('status').dataset.news === news ? 'off' : 'polite'
  $('status').dataset.news = news
  $('status').replaceChildren(bold(clock(data.image_utc)), ' ', element('span', 'imagen de '), `${age.text}${age.stale ? ', atrasada' : ''}`)
  $('status').classList.toggle('stale', age.stale)
  if (age.expired !== expired) {
    expired = age.expired
    drawFrame()
    drawList()
    drawCard()
  }
  drawNotice()
  drawTown()
}

/** One notice at a time, the one that matters most. */
function drawNotice() {
  let text = ''
  const shrunk = navigator.maxTouchPoints > 0 && isShrunk({ width: innerWidth, height: innerHeight }, screen)
  document.documentElement.classList.toggle('shrunk', shrunk)
  if (noData) text = `No se pudieron cargar los datos${noAlerts ? ' ni las alertas del SMN' : ''}: no se sabe si hay tormentas. Nuevo intento en 2 minutos.`
  else if (noMap) text = 'Este navegador no puede mostrar el mapa (falta WebGL). La lista está en "Celdas".'
  else if (expired) text = `Datos atrasados, de las ${clock(data.image_utc)}. Las flechas vuelven con la próxima imagen.`
  else if (cloudy && data && !pictureOf(data.frames[shown])) text = 'No hay imagen de nubes a esta hora: no se sabe dónde está cubierto.'
  else if (cloudy && noSky) text = 'No se pudo cargar la imagen de las nubes.'
  else if (noAlerts) text = 'No se pudieron leer las alertas del SMN: pueden faltar en el mapa.'
  else if (shrunk) text = 'El navegador muestra esta página como en una computadora, y todo queda muy chico. Para agrandarla: menú ⋮, "Sitio para computadoras", y destildarlo.'
  else if (noSky) text = 'No se pudo cargar la imagen del satélite. Las celdas y sus flechas se muestran igual.'
  else if (noBaseMap) text = 'No se pudo cargar el mapa de fondo. Las celdas y sus flechas se muestran igual.'
  if ($('notice').textContent !== text) $('notice').textContent = text
  $('notice').hidden = !text
}

function element(name, text = '') {
  return Object.assign(document.createElement(name), { textContent: text })
}

const bold = (text) => element('b', text)

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', `#i-${name}`)
  svg.setAttribute('aria-hidden', 'true')
  svg.append(use)
  return svg
}

/** By the nearest town, or by its coordinates while the list of towns is not here. */
const place = ({ lat, lon }) => placeOf(towns, lat, lon) ?? `a ${Math.abs(lat).toFixed(1)}° S, ${Math.abs(lon).toFixed(1)}° O`.replaceAll('.', ',')

/** Marks the chosen cell, its zone, its times and the route up to the image on screen. */
function paintChosen() {
  const chosen = ['==', ['get', 'id'], selected ?? '']
  const paintOf = (id) => mapStyle(theme).layers.find((layer) => layer.id === id).paint
  map.setFilter('zone-label', chosen)
  map.setPaintProperty('zone', 'fill-opacity', ['case', chosen, 0.32, paintOf('zone')['fill-opacity']])
  map.setPaintProperty('cell', 'circle-stroke-color', ['case', chosen, THEMES[theme].chosen, paintOf('cell')['circle-stroke-color']])
  map.setFilter('cell-ring', ['in', ['get', 'id'], ['literal', [selected ?? '', hovered?.cell?.id ?? '']]])
  const cell = data && cellOf(selected)
  const route = cell ? routeOf(cell, data.frames[shown].utc) : []
  const line = route.length > 1 ? [feature('LineString', route, {})] : []
  map.getSource('route').setData(collection([...line, ...route.map((point) => feature('Point', point, {}))]))
}

/** A button that opens a cell or an airport: every row of the page is one of these. */
function row({ sign, title, aside, lines, open }) {
  const button = element('button')
  const words = element('span')
  const head = element('span')
  head.append(bold(title), element('small', aside))
  words.append(head, ...lines.filter(Boolean).map((line) => (typeof line === 'string' ? element('span', line) : line)))
  button.append(sign, words, icon('caret'))
  button.addEventListener('click', open)
  const item = element('li')
  item.append(button)
  return item
}

const airportRow = (a, open) => row({
  sign: icon(signOf(a)), title: a.name, aside: `Reporte ${clock(a.utc)}`,
  lines: [viewOf(a.view), hasWeather(a) && skyOf(a.sky), windOf(a.wind), stormOf(a.taf, Date.now())],
  open,
})
const hasWeather = ({ sky }) => Boolean(sky && (sky.storm || sky.rain || sky.hail))

/** The figures at the head of a card, one beside the other. */
function figures(items) {
  const list = element('ul')
  list.className = 'figures'
  list.append(...items.map(({ icon: name, step, turn, figure, words }) => {
    const sign = name ? icon(name) : element('span')
    if (step !== undefined) sign.dataset.step = step
    if (turn !== undefined) sign.style.rotate = `${turn}deg`
    const item = element('li')
    item.append(sign, bold(figure), ' ', element('small', words))
    return item
  }))
  return list
}

/** One fact: its icon on a tile and what it says. */
function fact({ icon: name, tone = '', risk: level, turn, text }) {
  const item = element('li')
  const sign = icon(name)
  if (turn !== undefined) sign.style.rotate = `${turn}deg`
  const tile = element('span')
  tile.className = `tile ${tone}`
  if (level) tile.dataset.risk = level
  tile.append(sign)
  item.append(tile, element('span', text))
  return item
}

function facts(items) {
  const list = element('ul')
  list.className = 'facts'
  list.append(...items.map(fact))
  return list
}

function rows(items) {
  const list = element('ul')
  list.className = 'rows'
  list.append(...items)
  return list
}

/** Airports of a cell whose report is of the time of the image. Data of an earlier version has none, and nothing is said. */
function airportsOf(cell) {
  if (data.airports === null) return [element('p', NO_AIRPORTS)]
  const near = (cell.airports ?? []).map(airportOf).filter(Boolean)
  if (!near.length) return []
  const fresh = near.filter((a) => isFresh(a, data.image_utc))
  return [
    element('h3', 'Aeropuertos cercanos'),
    fresh.length ? rows(fresh.map((a) => airportRow(a, () => openAirport(a)))) : element('p', 'Ninguno tiene un reporte a 15 minutos o menos de la imagen. Al tocar un avión en el mapa se ve el último.'),
  ]
}

function table(lines) {
  const list = element('dl')
  list.append(...lines.flatMap(([term, value]) => [element('dt', term), element('dd', value)]))
  return list
}

/** Where a cell would be later, if it goes on as it was. */
function aheadOf(cell) {
  if (!isMoving(cell) || expired) return []
  return [element('h3', 'Si sigue como venía'), table(reach(cell, data.margins_km).map(({ min, point: [lon, lat] }) => [
    `A las ${clock(data.image_utc, min)}`, `${place({ lat, lon })}, margen\u00a0de\u00a0${data.margins_km[min]}\u00a0km`,
  ]))]
}

const cellText = (cell) => {
  const known = factsOf(cell, expired)
  const abroad = (townNear(towns, cell.lat, cell.lon)?.country ?? 'AR') !== 'AR'
  const alert = alerts || noAlerts ? [alertFactOf(alerts, cell, Date.now(), { unread: alertsNote(), abroad })] : [] // nothing while they load
  const stray = expired ? null : strayCoresOf(cell, data.cells, data.frames.at(-1).cores)
  const first = [...known.filter((fact) => fact.first), ...(stray ? [stray] : []), ...alert]
  const rest = known.filter((fact) => !fact.first)
  return {
    text: [figures(figuresOf(cell, expired)), ...(first.length ? [facts(first)] : [])],
    more: [...(rest.length ? [facts(rest)] : []), ...aheadOf(cell), ...airportsOf(cell)],
    raw: [table([['En lo alto de la nube', degrees(cell.top_c)], ...(cell.tropopause_c == null ? [] : [['Tropopausa en ese lugar', degrees(cell.tropopause_c)]])])],
  }
}

function airportText(a) {
  const now = Date.now()
  const credits = (text) => Object.assign(element('p', text), { className: 'credits' })
  const seen = [
    { icon: 'fog', tone: 'fog', text: viewOf(a.view) },
    { icon: a.sky?.storm ? 'bolt' : 'rain', tone: a.sky?.storm ? 'flash' : 'plain', text: skyOf(a.sky) },
    { icon: 'wind', tone: 'plain', text: windOf(a.wind) },
  ].filter(({ text }) => text)
  const expected = expectedOf(a.taf, now)
  const lines = forecastOf(a.taf, now)
  const changes = element('ul')
  changes.append(...lines.map((line) => element('li', line)))
  return {
    text: [credits(reportOf(a, now)), facts(seen), element('h3', 'Próximas 12 horas'), element('p', expected)],
    more: [...(a.turn ? [facts([{ icon: 'turn', tone: 'plain', text: turnOf(a.turn) }])] : []), ...(lines.some((line) => line !== expected) ? [element('h3', 'Pronóstico completo'), changes] : [])],
    raw: [credits(`Código ${a.code}. Textos originales, en hora UTC: 3 horas más que en Argentina.`), ...[a.raw, a.taf?.raw].filter(Boolean).map((raw) => element('code', raw))],
  }
}

/** The card: an airport, the chosen cell, or a short form of the cell while an earlier image is on screen. */
function drawCard() {
  const cell = data && cellOf(selected)
  const port = data && airportOf(airport)
  if (!cell) selected = null
  if (!port) airport = null
  const gone = !cell && !port && lost
  const short = !port && !gone && (isPlaying() || !isLatest())
  const hadFocus = $('card').contains(document.activeElement)
  $('card').hidden = !cell && !port && !gone
  drawHint()
  pointRuler(cell && !port && !short ? stepOf(cell) : null)
  if ($('card').hidden) return
  const title = cell && describe(cell, expired)[0]
  if (cell && !port) $('card').dataset.step = stepOf(cell)
  else delete $('card').dataset.step
  // Where it is now goes in the title; while an earlier image is on screen it was somewhere else.
  $('card-title').textContent = port ? `Aeropuerto de ${port.name}` : gone || (short ? title : `${title} ${expired ? 'que estaba ' : ''}${place(cell)}`.replace(/(\d) km/, '$1\u00a0km'))
  const { text = [], more = [], raw = [] } = port ? airportText(port) : gone ? { text: [element('p', LOST)] } : short ? {} : cellText(cell)
  // Announced only when it changes, not with every image of the playback.
  if ($('card-text').innerHTML !== text.map((part) => part.outerHTML).join('')) $('card-text').replaceChildren(...text)
  $('card-more').replaceChildren(...more)
  $('card-raw').replaceChildren(...raw)
  $('card-full').hidden = !raw.length
  $('card-then').hidden = !short
  $('card-then').textContent = short ? thenOf(cell, data.frames[shown].utc) : ''
  $('card-play').hidden = Boolean(port || gone) || cell.track.length < 2
  $('card-latest').hidden = !short
  $('card-back').hidden = !port || !cell
  // The button that was just used may be gone.
  if (hadFocus && !($('card').contains(document.activeElement) && document.activeElement.offsetParent)) $('card').focus()
}

/** An arrow at the foot of a panel or of the card, until its end comes into view. Only for the eyes: the words are all there. */
function pointToMore(box) {
  const more = element('div')
  more.className = 'more'
  more.ariaHidden = 'true'
  // The town panel is too low on a phone held sideways for a bar over its answer: it has a short pill in the corner.
  const button = Object.assign(element('button', box.closest('#town') ? 'Más' : 'Hay más abajo'), { type: 'button', tabIndex: -1 })
  button.append(icon('arrow'))
  button.addEventListener('click', () => box.scrollBy({ top: box.clientHeight * 0.75, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }))
  more.append(button)
  const end = element('span')
  end.className = 'end'
  box.append(more, end)
  new IntersectionObserver(([{ isIntersecting }]) => more.classList.toggle('on', !isIntersecting), { root: box, rootMargin: '0px 0px 24px' }).observe(end)
}

/** The credits of the map go back behind their button. */
function foldSources() {
  const credits = document.querySelector('.maplibregl-ctrl-attrib')
  if (!credits) return
  credits.classList.remove('maplibregl-compact-show')
  credits.open = false
}

/** The card of something else starts short, from its top. */
function openCard() {
  foldSources()
  $('card-full').open = $('card-tech').open = false
  drawCard()
  document.querySelector('#card .body').scrollTop = 0
}

function closeCard() {
  selected = airport = lost = null
  drawCard()
  if (ready) paintChosen()
  if (fromList) document.querySelector('nav summary').focus()
  else map?.getCanvas().focus()
  fromList = false
}

/** Moves the map to some places, in the part of it that the card leaves free. `hours`: they are a road, with its hours beside it. */
function goTo(points, maxZoom, { hours = false, ...options } = {}) {
  if (!ready) return
  // One that is closing is still on its way out.
  const { offsetWidth: width, offsetTop: top, offsetLeft: left } = $('card').hidden ? { offsetWidth: 0, offsetTop: 0, offsetLeft: 0 } : $('card')
  const { clientWidth, clientHeight } = map.getContainer()
  const beside = width < clientWidth / 2
  const ruler = $('ruler')
  const panel = $('town').lastElementChild
  const under = panel.offsetTop + panel.offsetHeight + PIN_PX
  const aside = $('town').open && panel.offsetWidth < clientWidth / 2 ? panel.offsetLeft + panel.offsetWidth : 0
  const asking = $('town').open && !aside && under < clientHeight - 160 // on a phone the panel leaves no map to move
  // On a short map the card needs the room more than the margin of the top.
  const { hidden: calm, offsetTop: over, offsetHeight: tall, offsetWidth: wide } = $('alarm')
  const above = !calm && wide > clientWidth / 2 && over + tall < clientHeight - 160 ? over + tall + PIN_PX : asking ? under : clientHeight < 500 ? 12 : Math.max(76, ruler.offsetTop + ruler.offsetHeight + 8)
  const low = $('town').open && !aside && panel.offsetTop > above + (mode === 'town' ? 24 : 110) // an answer at the foot of a phone: a road needs more room than a mark
  const padding = { top: above, right: beside ? 64 : 110, // the time of the arrow hangs to its side
    // A tall card never takes all the height: without room left, the map would not move at all.
    bottom: low ? clientHeight - panel.offsetTop + 8 : beside ? 40 : Math.min(clientHeight - top + 8, clientHeight - above - 24), left: Math.max(aside, beside ? left + width : 0) + 32 }
  const [[west, east], [south, north]] = [0, 1].map((i) => points.map((point) => point[i])).map((all) => [Math.min(...all), Math.max(...all)])
  if (hours) {
    // They hang to the side of a road that goes north or south, and over or under the others: see SIDES in mapstyle.js.
    const isTall = north - south > (east - west) * Math.cos((south * Math.PI) / 180)
    padding.right += isTall ? HOUR_PX : HOUR_PX / 2
    padding.left += HOUR_PX / 3 // that of an end may hang to its left
    padding.bottom += HOUR_PX / 3
  }
  map.fitBounds([[west, south], [east, north]], { padding, maxZoom, ...options })
  view = () => goTo(points, maxZoom, { hours, animate: false })
}

/** The heights of the colours, for the storms in view: the same colour is some 3 km lower in Patagonia than in the north. */
/** The needle of the ruler goes to the colour of the chosen cloud. */
function pointRuler(step) {
  const ruler = $('ruler')
  ruler.classList.toggle('on', step !== null)
  if (step === null) return // it leaves from where it was
  const list = ruler.querySelector('ol')
  const colour = list.children[step - 1]
  ruler.style.setProperty('--at', `${colour ? colour.offsetLeft + colour.offsetWidth / 2 : (list.offsetLeft + list.children[0].offsetLeft) / 2}px`)
}

function drawRuler() {
  const view = map.getBounds()
  const scale = scaleAt(data.scale_km, marks.filter(({ cell, lat, lon }) => cell && view.contains([lon, lat])).map(({ lat }) => lat), view.getCenter().lat)
  const texts = scale?.map(heightText)
  $('ruler').ariaLabel = texts
    ? `Altura de las nubes por color: gris, menos de ${texts[0]}; ladrillo, desde ${texts[0]}; naranja, desde ${texts[1]}; crema, desde ${texts[2]}`
    : 'Altura de las nubes por color, de la más baja a la más alta: gris, ladrillo, naranja y crema'
  $('ruler').firstElementChild.textContent = texts ? 'Altura en km' : 'Altura'
  const cells = texts ? texts.map((text, i) => text.replace(' km', i === 2 ? '+' : '')) : ['baja', '', 'alta']
  for (const [i, item] of [...$('ruler').querySelectorAll('li')].entries()) item.textContent = cells[i]
  if ($('ruler').classList.contains('on')) pointRuler(Number($('card').dataset.step))
}

/** A phone opens on the storms that matter most, with their arrows long enough to be read. Once, and never against the person. */
function openOnStorms() {
  if (moved || selected || !ready || !data) return
  moved = true
  const { clientWidth, clientHeight } = map.getContainer()
  if (Math.min(clientWidth, clientHeight) >= SMALL_PX || ageOf(data.image_utc, Date.now()).expired) return
  const points = openingOf(data.cells, data.margins_km)
  if (points.length) goTo(points, STORM_ZOOM, { animate: false })
}

/** Leaves what was chosen, and shows the country: `isWhole`, in the part of the map that the ruler and the buttons leave free. */
function showCountry(isWhole) {
  moved = true // the storms that load later do not take the map away
  selected = airport = lost = null
  if (isWhole && $('town').lastElementChild.offsetWidth >= map.getContainer().clientWidth / 2) $('town').open = false // it would cover a part
  drawCard()
  paintChosen()
  fitCountry(isWhole)
}

function fitCountry(isWhole, options) {
  const { clientWidth, clientHeight } = map.getContainer()
  const { offsetTop, offsetHeight } = $('ruler')
  if (isWhole && clientHeight > LOW_PX) map.fitBounds(ARGENTINA, { padding: { top: offsetTop + offsetHeight + 6, right: clientWidth < 640 ? 56 : 10, bottom: 36, left: 10 }, ...options })
  else map.fitBounds(COUNTRY, { padding: 10, ...options })
  view = () => fitCountry(isWhole, { animate: false })
}

const goToCell = (cell, also = []) => goTo([
  ...also,
  ...routeOf(cell, data.image_utc), [cell.lon, cell.lat],
  // The whole circle of each margin, not only its centre.
  ...(isMoving(cell) ? reach(cell, data.margins_km).flatMap(({ point: [lon, lat], km }) => circle(lat, lon, km, 8)) : []),
], STORM_ZOOM)

/** The place of the open card or of the answer of the town, or null. */
function chosenPlace() {
  const chosen = data && !$('card').hidden && (airport ? data.airports.find(({ code }) => code === airport) : cellOf(selected))
  return chosen ? [chosen.lon, chosen.lat] : ($('town').open && mode === 'town' && town?.geometry.coordinates) || null
}

const isInView = (place) => Boolean(place) && map.getBounds().contains(place)

/** Leaves the playback and the earlier images: a cell and an airport open with the latest one. */
function toLatest() {
  stop()
  openRisk(null) // what opens next takes its place
  if (!isLatest()) show(data.frames.length - 1)
}

/** Opens a storm: its card, its route, and its arrow and circles growing again. `also` are other places to keep in view. */
function openCell(cell, also) {
  showClouds(false)
  selected = cell.id
  airport = lost = null
  led = false
  forgetHint()
  toLatest()
  openCard()
  $('card').focus()
  if (!ready) return
  paintChosen()
  if (!ageOf(data.image_utc, Date.now()).expired) growProjections(cell.id)
  // Who is already closer keeps that zoom, and the storm comes out from under the card.
  if (!also && map.getZoom() > STORM_ZOOM + 0.1 && isInView([cell.lon, cell.lat])) goTo([[cell.lon, cell.lat]], map.getZoom())
  else goToCell(cell, also)
}

function openAirport(a) {
  showClouds(false)
  if (!airport) unfolded = $('card-full').open
  toLatest()
  lost = null
  airport = a.code
  openCard()
  goTo([[a.lon, a.lat]], Math.max(PORT_ZOOM, map?.getZoom() ?? 0))
  $('card').focus()
}

function openFromList(open) {
  $('list').closest('details').open = false
  selected = null
  open()
  fromList = true
}

function listItem(cell) {
  const height = cell.height_km != null && element('span', heightText(cell.height_km))
  if (height) {
    height.dataset.step = stepOf(cell)
    height.prepend(Object.assign(element('span', 'Nube de '), { className: 'said' }))
  }
  const [, movement] = describe(cell, expired)
  const flashes = !isQuiet(cell.flashes) && element('span', flashesOf(cell, expired).replace(' en 10 min', '')) // those without are together, under a title that says it
  if (flashes) flashes.className = 'flashes'
  if (cell.flashes) flashes.prepend(icon('bolt'))
  const sky = (height || flashes) && element('span')
  if (sky) {
    sky.className = 'sky'
    sky.append(...[height, flashes].filter(Boolean))
  }
  const points = isMoving(cell) && !expired
  const sign = points ? icon('arrow') : element('span')
  if (points) sign.style.rotate = `${cell.bearing_deg}deg`
  return row({ sign, title: capital(place(cell)), aside: '', lines: [movement, sky], open: () => openFromList(() => openCell(cell)) })
}

function drawList() {
  const quiet = data.cells.filter((cell) => isQuiet(cell.flashes))
  const groups = byLevel(data.cells.filter((cell) => !isQuiet(cell.flashes))).flatMap(([level, cells]) => {
    const many = cells.length === 1 ? '' : 's'
    const title = element('h3', `Celda${many} ${LEVELS[level]}${many} (${cells.length})`)
    return [title, rows(cells.map(listItem))]
  })
  $('list').replaceChildren(...(groups.length ? groups : [element('p', quiet.length ? 'Ninguna tiene rayos detectados.' : 'No hay celdas de tormenta en la última imagen.')]))
  $('quiet').hidden = !quiet.length
  $('quiet-title').textContent = `Sin rayos detectados (${quiet.length})`
  $('quiet-rows').replaceChildren(...quiet.map(listItem))
  $('outside').hidden = !data.flashes_outside
  $('outside').textContent = `Además, ${flashCount(data.flashes_outside)} en 10 min a más de 20 km de todas las celdas.`
  // Here too, so that the airports without a recent report can be reached without a mouse.
  $('airports').hidden = data.airports === undefined || data.airports?.length === 0
  if (!data.airports) return $('airports').replaceChildren(element('p', NO_AIRPORTS))
  const near = new Set(data.cells.flatMap((cell) => cell.airports ?? []))
  const drawn = [['Esperan tormentas', 'storm', (a) => a.taf?.storm], ['Con niebla o poca visibilidad', 'fog', isLow], ['Cerca de las celdas', 'plane', (a) => near.has(a.code)]].map(([title, sign, belongs]) => {
    const some = data.airports.filter(belongs)
    const details = element('details')
    details.dataset.title = title
    details.hidden = !some.length
    details.open = $('airports').querySelector(`[data-title="${title}"]`)?.open ?? false
    details.append(element('summary', `${title} (${some.length})`), rows(some.map((a) => airportRow(a, () => openFromList(() => openAirport(a))))))
    details.firstChild.prepend(icon(sign))
    details.firstChild.append(icon('caret'))
    return details
  })
  $('airports').replaceChildren(element('h3', 'Aeropuertos'), ...drawn)
}

const idOf = ({ geometry }) => geometry.coordinates.join()
const placeOfTown = () => ({ lat: town.geometry.coordinates[1], lon: town.geometry.coordinates[0] })

/** The chosen town: its name on the button, its mark on the map and what the latest image says about it. */
function drawTown() {
  const here = Boolean(town?.properties.here)
  $('watch').hidden = !here
  $('town-answer').hidden = !town
  $('town-ask').hidden = Boolean(town)
  if (ready && town && !pin) {
    const mark = element('div')
    mark.className = 'pin'
    mark.append(icon(here ? 'here' : 'pin'))
    mark.classList.toggle('here', here)
    pin = new Marker({ element: mark, anchor: here ? 'center' : 'bottom' }).setLngLat(town.geometry.coordinates).addTo(map)
    mark.ariaHidden = 'true'
  }
  drawButton()
  drawAlarm()
  if (!town) return
  const outlook = data && outlookOf(data, placeOfTown(), Date.now())
  const [title, text] = data ? wordsOf(outlook, town.properties.name, data.image_utc, Date.now())
    : [noData ? `Sin datos: no se sabe si llega una tormenta a ${town.properties.name}` : 'Cargando la última imagen…']
  const from = element('p', data ? ['Es una estimación, no una alerta.', oddsOf(outlook), ''].filter((part) => part !== null).join(' ') : '')
  from.className = 'credits'
  from.append(smnLink('Alertas del SMN'))
  const change = Object.assign(element('button', 'Cambiar'), { type: 'button', ariaLabel: 'Cambiar de localidad' })
  change.addEventListener('click', () => {
    chooseTown(null)
    $('town-search').focus()
  })
  const where = element('p', here ? 'Tu ubicación' : labelOf(town, towns))
  where.className = 'where'
  where.append(change)
  const see = outlook?.cell && Object.assign(element('button', 'Ver esa tormenta'), { type: 'button' })
  see?.addEventListener('click', () => {
    $('town').open = false
    openCell(outlook.cell, [town.geometry.coordinates])
  })
  const risks = alerts || noAlerts ? risksOfTown() : [] // nothing while they load
  const whole = [where, element('h2', title), text && element('p', text), see, ...risks, from]
  const answer = (PHONE.matches ? shortAnswer(whole) : whole).filter(Boolean)
  // Announced only when it changes.
  if ($('town-answer').innerHTML !== answer.map((part) => part.outerHTML).join('')) $('town-answer').replaceChildren(...answer)
}

/** The same answer for a phone, with the map in view over it: the rest is in "Más datos". */
function shortAnswer([where, title, text, see, ...rest]) {
  const found = alertsAt(alerts, placeOfTown(), Date.now())
  const brief = found.length && element('p')
  if (brief) {
    brief.className = 'worst'
    brief.dataset.risk = found[0].level
    brief.append(icon('warning'), element('span', briefOf(found, Date.now())))
  }
  const unread = brief && alertsNote()
  const [from] = rest.splice(-1)
  const full = Object.assign(element('div'), { className: 'full', hidden: !toldAll })
  full.append(where, ...(brief ? rest : []), from)
  const unfold = Object.assign(element('button', 'Más datos'), { type: 'button', ariaExpanded: String(toldAll) })
  unfold.append(icon('caret'))
  unfold.addEventListener('click', () => {
    toldAll = !toldAll
    full.hidden = !toldAll
    unfold.ariaExpanded = String(toldAll)
    if (toldAll && isInView(chosenPlace())) goTo([chosenPlace()], map.getZoom()) // it would cover the mark
  })
  const change = where.querySelector('button')
  change.className = 'quiet'
  if (see) see.className = 'primary'
  const acts = Object.assign(element('div'), { className: 'acts' })
  acts.append(...[see, unfold, change].filter(Boolean))
  const close = Object.assign(element('button'), { type: 'button', className: 'bare sheet-close', ariaLabel: 'Cerrar', title: 'Cerrar' })
  close.append(icon('close'))
  close.addEventListener('click', () => {
    $('town').open = false
    $('town').querySelector('summary').focus()
  })
  return [title, close, text, brief || rest[0], unread && element('p', unread), full, acts]
}

/** The button of the panel: what it has been asked, in the colour of the worst alert there. */
function drawButton() {
  const onTrip = mode === 'trip'
  const [alert] = town && !onTrip ? alertsAt(alerts, placeOfTown(), Date.now()) : []
  const level = onTrip ? trip.level() : alert?.level ?? ''
  $('town-name').textContent = (onTrip ? trip.name() : town && capital(town.properties.name)) ?? ASK_TOWN
  $('town-sign').setAttribute('href', `#i-${level ? 'warning' : onTrip ? 'car' : town?.properties.here ? 'here' : 'pin'}`)
  $('town').dataset.risk = level
}

/** Goes from the town to the trip and back. The answer of the other one is still there. */
function setMode(next) {
  mode = next
  $('town-side').hidden = mode !== 'town'
  $('trip').hidden = mode !== 'trip'
  if (mode === 'trip' && towns) trip.propose(town?.properties.here ? nearestTown() : town)
  drawButton()
  drawRisks()
}

/** The town to leave from when the page only knows the place of the device, which is not sent to anyone. */
function nearestTown({ lat, lon } = placeOfTown()) {
  const far = ({ geometry: { coordinates: [x, y] } }) => distance(lat, lon, y, x)
  return towns.filter(({ properties }) => properties.province).reduce((best, one) => (far(one) < far(best) ? one : best))
}

/** If the chosen place is outside Argentina. The place of the device has no country: the nearest town tells it. */
const townIsAbroad = () => (town.properties.country ?? (towns ? nearestTown().properties.country : 'AR')) !== 'AR'

/** Keeps a town, on this device only, or forgets it. */
function chooseTown(next) {
  if (town?.properties.here && !next?.properties.here) unfollow()
  town = next
  toldAll = false
  hush()
  keep(TOWN_KEY, town?.properties.here ? HERE : town ? idOf(town) : '')
  pin?.remove()
  pin = null
  $('town-search').value = ''
  drawFound()
  drawTown()
  drawRisks()
}

function openTown(next) {
  if (!$('card').hidden) closeCard()
  toLatest()
  chooseTown(next)
  $('town-answer').focus()
  const cell = data && outlookOf(data, placeOfTown(), Date.now()).cell
  goTo([town.geometry.coordinates, ...(cell ? [[cell.lon, cell.lat]] : [])], STORM_ZOOM)
}

/** The towns that match what is being written. */
function drawFound() {
  const text = $('town-search').value.trim()
  const found = towns ? findTowns(towns, text) : []
  $('town-found').replaceChildren(...found.map((one) => row({ sign: icon('pin'), title: labelOf(one, towns), aside: '', lines: [], open: () => openTown(one) })))
  $('town-help').textContent = !towns ? 'La lista de localidades todavía no cargó.'
    : text.length > 1 && !found.length ? 'No está en la lista. Probar con la localidad más cercana.'
      : text ? '' : 'Queda guardada solo en este equipo: Yunque no la recibe.'
}

/** A triangle for each area with an alert, and a line around the one that was touched, or those of the chosen place or trip. */
function drawRisks() {
  if (!ready) return
  const now = Date.now()
  const shownNow = isLatest() ? toCome(alerts, now) : [] // they talk about now, not about an earlier image
  map.getSource('risks').setData(collection(shownNow.flatMap(({ level, areas }, order) => areas.map((ring) => feature('Point', middleOf(ring), { level, order })))))
  const one = risk ?? (mode === 'town' && town && alertsAt({ alerts: shownNow }, placeOfTown(), now)[0])
  const around = one ? one.areas.map((ring) => ({ ring, level: one.level })) : mode === 'trip' && isLatest() ? trip.areas() : []
  map.getSource('risk-area').setData(collection(around.map(({ ring, level }) => feature('LineString', ring, { level }))))
}

/** What the SMN says about an area, over its triangle. */
function openRisk(next, at) {
  if (!risk && !next) return
  risk = next
  const last = sheet
  sheet = null // before it closes, or its closing would also forget the new one
  last?.remove()
  drawRisks()
  if (!risk) return
  if (!$('card').hidden) closeCard()
  const text = element('div')
  text.append(...riskText(risk), smnLink('Ver en el sitio del SMN'))
  text.className = 'risk-text'
  const opened = new Popup({ offset: 16, maxWidth: '19rem', locale: { 'Popup.Close': 'Cerrar' } }).setLngLat(at).setDOMContent(text).addTo(map)
  sheet = opened
  const { clientWidth, clientHeight } = map.getContainer()
  const { offsetTop, offsetHeight } = $('notice') // nothing while it is hidden
  const isShort = innerHeight <= 480 // a phone on its side: there the notice gives its place, see style.css
  const under = isShort ? 0 : offsetTop + offsetHeight
  const down = Math.max(0, under + opened.getElement().offsetHeight + 24 - clientHeight / 2)
  if (clientWidth < 640 || isShort) map.panTo(at, { offset: [0, down] }) // beside the edge of a phone it does not fit
  opened.on('close', () => sheet === opened && openRisk(null))
}

const smnLink = (text) => Object.assign(element('a', text), { href: ALERTS, target: '_blank', rel: 'noopener' })

function riskText(alert) {
  const named = hazardsOf(alert.text)
  return [bold(titleOf(alert)), element('p', `${whenOf(alert, Date.now())}.`), named && element('p', `Peligros que nombra: ${named}.`)].filter(Boolean)
}

const areOld = () => Date.now() - Date.parse(alerts.checked_utc) > OLD_ALERTS_MS

/** An alert on its own box, in its colour. */
function riskBox(alert, more = null) {
  const box = element('div')
  box.className = 'risk'
  box.dataset.level = alert.level
  const words = element('div')
  words.append(...riskText(alert), more ? element('p', more) : '', areOld() ? element('p', `Leída a las ${clock(alerts.checked_utc)}: puede haber cambiado.`) : '')
  box.append(icon('warning'), words)
  return box
}

/** Why nobody can say that there are no alerts, or null. */
function alertsNote() {
  if (!alerts) return 'No se pudieron leer las alertas del SMN.'
  return alerts.pending || areOld() ? `No se pudieron leer todas las alertas del SMN de las ${clock(alerts.checked_utc)}.` : null
}

/** The alert of the chosen place, or a line that says that there is none, or that it is not known. */
function risksOfTown() {
  const [first, ...others] = alertsAt(alerts, placeOfTown(), Date.now())
  if (!first) return [element('p', alertsNote() ?? noAlertsOf(townIsAbroad(), 'en las próximas 24 horas'))]
  return [riskBox(first, others.length ? `Después hay ${others.length === 1 ? 'otra' : `otras ${others.length}`} en las próximas 24 horas.` : null)]
}

const trip = tripPanel({
  element, icon, row, nearest: nearestTown,
  towns: () => towns, data: () => data, noData: () => noData, alerts: () => alerts,
  alertsNote: () => (alerts || noAlerts ? alertsNote() : ''),
  credits() {
    const text = element('p', 'Ruta de OpenStreetMap y FOSSGIS. ') // the terms of FOSSGIS ask for the credit and for the link
    text.className = 'credits'
    text.append(Object.assign(element('a', 'Informar un error'), { href: FIX_MAP, target: '_blank', rel: 'noopener' }))
    return text
  },
  draw: (lines) => ready && map.getSource('trip').setData(lines),
  loudButton() {
    const button = $('loud').cloneNode(true)
    button.removeAttribute('id')
    button.addEventListener('click', () => toggleLoud(button.ariaPressed !== 'true'))
    return button
  },
  mark(place) {
    if (!place) {
      carMark?.remove()
      carMark = null
      led = false
      return
    }
    if (!ready) return
    if (!carMark) {
      const mark = element('div')
      mark.className = 'pin car'
      mark.ariaHidden = 'true'
      mark.append(icon('car'))
      carMark = new Marker({ element: mark }).setLngLat(place).addTo(map)
      led = true
    }
    carMark.setLngLat(place)
  },
  lead: (points) => led && goTo(points, TRIP_ZOOM, { hours: true }),
  go(points, lead = false) {
    if (!$('card').hidden) closeCard()
    toLatest()
    $('town').lastElementChild.scrollTop = 0
    if (PHONE.matches && !$('trip-answer').hidden && $('trip-answer').contains(document.activeElement)) $('town').open = false
    goTo(points, TRIP_ZOOM, { hours: true })
    led = lead
  },
  show() {
    if (!$('card').hidden) closeCard()
    $('town').open = true
    document.querySelector('input[name="mode"][value="trip"]').click()
  },
  changed() {
    hush()
    drawButton()
    drawAlarm()
    drawRisks()
  },
})

/** The alarm of the place of the device, or null. */
function alarmHere(now) {
  if (!town?.properties.here || !data) return null
  const outlook = outlookOf(data, placeOfTown(), now)
  const { cell } = outlook
  const found = alarmOf({ outlook, alerts: alertsAt(alerts, placeOfTown(), now), name: town.properties.name, utc: data.image_utc, now })
  return found && { ...found, see: cell && (() => openCell(cell, [town.geometry.coordinates])) }
}

/** The triangle that calls the person to take shelter. Only for where the device is or goes, and only with data of now. */
function drawAlarm() {
  const now = Date.now()
  const alarms = callsOf(alarmHere(now), trip.alarms(now))
  const lasts = (told) => alarms.some((one) => isSame(one, told)) // a core that comes and goes calls again: better than missing the next one
  closed = closed.filter(lasts)
  rung = rung.filter(lasts)
  const alarm = calling = alarms.find((one) => !wasTold(one, closed, now - QUIET_MS)) ?? null
  $('town').dataset.alarm = alarms[0]?.level ?? ''
  if (alarm) {
    $('alarm').dataset.level = alarm.level
    if ($('alarm-title').textContent !== alarm.title) $('alarm-title').textContent = alarm.title
    if ($('alarm-text').textContent !== alarm.text) $('alarm-text').textContent = alarm.text
    $('alarm-see').hidden = !alarm.see
  }
  $('alarm').hidden = !alarm
  if (!alarm || wasTold(alarm, rung, now - RING_MS)) return
  rung = [...rung, { ...alarm, at: now }]
  ring(alarm.rank)
}

/** Follows the device. The first place opens the panel, unless it is only the page that starts again. */
function followMe(quiet = false) {
  if (!quiet) $('town-help').textContent = 'Buscando la ubicación…'
  unfollow()
  unfollow = follow(({ lat, lon }) => {
    const place = { geometry: { coordinates: [lon, lat] }, properties: { name: 'tu ubicación', here: true } }
    if (town?.properties.here) {
      if (distance(lat, lon, placeOfTown().lat, placeOfTown().lon) < MOVED_KM) return
      town = place
      pin?.setLngLat([lon, lat])
      drawTown()
    } else if (quiet) chooseTown(place)
    else openTown(place)
  }, (refused) => {
    if (town?.properties.here) return // the last place is still good
    unfollow()
    drawFound()
    $('town-help').textContent = refused ? 'El navegador no tiene permiso para usar la ubicación. Se puede buscar la localidad más cercana.' : 'No se pudo saber la ubicación. Se puede buscar la localidad más cercana.'
  })
}

/** Without a place to watch there is nothing to call for. */
function hush() {
  if ($('loud').ariaPressed === 'true' && !town?.properties.here && !trip.isFollowing()) toggleLoud(false)
}

async function toggleLoud(on) {
  for (const button of document.querySelectorAll('.loud')) {
    button.ariaPressed = String(on)
    button.lastElementChild.textContent = on ? 'Aviso con sonido activado' : 'Avisar con sonido'
  }
  try {
    await setLoud(on)
    if (on) ring(1) // so that the person knows how it sounds
  } catch (error) {
    console.warn('No sound', error)
    $('loud-help').textContent = 'Este navegador no deja usar el sonido. El aviso se ve igual en la pantalla.'
  }
}

/** The hint goes away for good the first time that a cell is opened. */
function drawHint() {
  $('hint').hidden = !ready || cloudy || !data?.cells.length || recall(HINT_KEY) === 'used' || !$('card').hidden
}

function forgetHint() {
  keep(HINT_KEY, 'used')
}

function show(index) {
  shown = index
  if (!isLatest()) {
    airport = null
    openRisk(null) // it talks about now
  }
  drawFrame()
  drawCard()
}

/** Both buttons play the same images: the one of the page all of them, the one of the card those of its cell.
    The one of the page has room for an icon, or for how many images are `loaded`: its words are its name. */
function playButtons(name, text, own = text, loaded = '') {
  $('play').replaceChildren(loaded || icon(name))
  $('play').ariaLabel = $('play').title = text
  $('card-play').replaceChildren(icon(name), element('span', own))
}

function stop() {
  clearInterval(timer)
  timer = loading = null
  playButtons('play', 'Ver las últimas 2 h', 'Ver cómo avanzó')
  if (data) drawCard()
}

async function play(from) {
  if (isPlaying()) return stop()
  const turn = (loading = {})
  playButtons('play', 'Cargando…', undefined, '…')
  drawCard()
  const frames = data.frames.map(pictureOf).filter(Boolean).map((picture) => Object.assign(new Image(), { src: DATA + picture }))
  let done = 0
  const count = () => loading === turn && playButtons('play', `Cargando ${++done} de ${frames.length}`, undefined, `${done}/${frames.length}`)
  await Promise.allSettled(frames.map((frame) => frame.decode().finally(count)))
  if (loading !== turn) return // stopped while loading
  playButtons('pause', 'Pausar')
  let rest = 0
  timer = setInterval(() => {
    // Hold the latest image for a moment: it is the one with the arrows.
    if (isLatest() && rest++ < 5) return
    rest = 0
    show(isLatest() ? from : shown + 1)
  }, FRAME_MS)
  loading = null
  show(from)
}

/** Plays the chosen storm from its first image, with its whole route in view. */
function playCell() {
  const cell = cellOf(selected)
  const first = data.frames.findIndex(({ utc }) => cell.track.some(([time]) => time === utc))
  const starts = !isPlaying()
  play(Math.max(0, first))
  if (starts) goToCell(cell)
}

/** Those of the SMN. If they cannot be read the last ones stay, and the page says when they are from. */
async function loadAlerts() {
  try {
    const response = await fetch(`${DATA}alerts.json`, { cache: 'no-cache' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    alerts = await response.json()
  } catch (error) {
    console.warn('Alerts unavailable', error)
  }
  noAlerts = !alerts || areOld()
  drawNotice()
  drawRisks()
  if (data) drawCard() // the alerts may come before the image
  drawTown()
  trip.draw()
}

async function refresh() {
  loadAlerts()
  try {
    const response = await fetch(`${DATA}cells.json`, { cache: 'no-cache' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const next = await response.json()
    if (data?.image_utc === next.image_utc) return drawStatus()
    const open = data && cellOf(selected)
    if (open && !airport && !next.cells.some(({ id }) => id === open.id)) lost = `${describe(open, expired)[0]} ${place(open)}`
    const follow = isLatest()
    const previous = data?.frames[shown].utc
    data = next
    noData = false
    const same = data.frames.findIndex((f) => f.utc === previous)
    $('slider').max = data.frames.length - 1
    $('slider').parentElement.style.setProperty('--steps', Math.max(1, data.frames.length - 1))
    $('slider').disabled = false
    $('from').textContent = clock(data.frames[0].utc)
    $('to').textContent = clock(data.frames.at(-1).utc)
    $('play').disabled = false
    show(follow || same < 0 ? data.frames.length - 1 : same)
    trip.draw()
    drawStatus()
    drawList()
    drawCard()
    openOnStorms()
  } catch (error) {
    console.warn('Data unavailable', error)
    if (data) drawStatus()
    else {
      $('status').ariaLive = 'polite'
      $('status').textContent = 'Sin datos'
      $('status').classList.add('stale')
      noData = true
      drawNotice()
      drawTown()
      trip.draw()
    }
  }
}

/** Draws a small picture of the map in the colours of the theme. */
function picture(size, draw) {
  const context = Object.assign(document.createElement('canvas'), { width: size, height: size }).getContext('2d')
  context.fillStyle = THEMES[theme].move
  context.strokeStyle = THEMES[theme].edge
  context.lineWidth = 2
  context.beginPath()
  draw(context, size)
  return context.getImageData(0, 0, size, size)
}

/** An icon of Phosphor on a small disc. */
const badge = (name, across, face, ink) => picture(across, (context, size) => {
  context.fillStyle = face
  context.strokeStyle = ink
  context.arc(size / 2, size / 2, size / 2 - 2, 0, 2 * Math.PI)
  context.fill()
  context.stroke()
  context.translate(size / 5, size / 5)
  context.scale((size * 0.6) / 256, (size * 0.6) / 256)
  context.fillStyle = ink
  context.fill(new Path2D(document.querySelector(`#i-${name} path`).getAttribute('d')))
})

/** The sign of an alert, with an edge that can be seen over the clouds of both maps. */
const triangle = (colour) => picture(60, (context, size) => {
  const sign = new Path2D(document.querySelector('#i-warning path').getAttribute('d'))
  context.scale(size / 256, size / 256)
  context.lineJoin = 'round'
  context.lineWidth = 30
  context.strokeStyle = '#14161a'
  context.stroke(sign)
  context.fillStyle = '#14161a'
  context.fillRect(100, 80, 56, 130) // the mark inside is a hole: this is its colour
  context.fillStyle = colour
  context.fill(sign)
})

const tag = (face, edge) => picture(40, (context, size) => {
  context.fillStyle = face
  context.strokeStyle = edge
  context.roundRect(2, 2, size - 4, size - 4, 14)
  context.fill()
  context.stroke()
})

const bolt = (ink) => picture(28, (context, size) => {
  context.fillStyle = ink
  context.scale(size / 256, size / 256)
  context.fill(new Path2D(document.querySelector('#i-bolt path').getAttribute('d')))
})

const pictures = {
  'arrow-head': () => picture(36, (context, size) => {
    context.moveTo(size / 2, 3)
    context.lineTo(size - 7, size - 6)
    context.lineTo(size / 2, size - 13)
    context.lineTo(7, size - 6)
    context.closePath()
    context.fill()
    context.stroke()
  }),
  town: () => picture(14, (context, size) => {
    context.fillStyle = THEMES[theme].label
    context.strokeStyle = THEMES[theme].halo
    context.arc(size / 2, size / 2, 4.5, 0, 2 * Math.PI)
    context.fill()
    context.stroke()
  }),
  // The plane is quieter than the point of a cell. A full disc is fog, which is there now; with only its edge, a storm
  // that is expected. Neither is violet: that is for the lightning that the satellite saw.
  plane: () => badge('plane', 40, THEMES[theme].halo, THEMES[theme].region),
  fog: () => badge('fog', 52, THEMES[theme].label, THEMES[theme].halo),
  storm: () => badge('storm', 52, THEMES[theme].halo, THEMES[theme].label),
  ...Object.fromEntries(Object.entries(RISK).map(([level, colour]) => [`risk-${level}`, () => triangle(colour)])),
  room: () => picture(28, () => {}), // invisible: keeps the names away from the cells
  // Under the hours of a trip, as wide as each text.
  tag: () => tag(THEMES[theme].halo, THEMES[theme].state),
  'tag-storm': () => tag(STORM_RED, '#ffffff'),
  'bolt-storm': () => bolt('#ffffff'),
  'bolt-may': () => bolt(THEMES[theme].label),
}
/** What grows of a picture that goes under a text: its middle, never its corners. */
const STRETCH = { stretchX: [[18, 22]], stretchY: [[18, 22]] }

function setTheme(next) {
  theme = next
  document.documentElement.dataset.theme = next
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.body).backgroundColor
  document.querySelector(`input[name="theme"][value="${next}"]`).checked = true
  if (!ready) return
  for (const [name, draw] of Object.entries(pictures)) map.updateImage(name, draw())
  paintMap()
}

/** The colours of the map and what it shows. */
function paintMap() {
  for (const { id, paint = {}, layout } of mapStyle(theme, cloudy, strength).layers) {
    for (const [name, value] of Object.entries(paint)) map.setPaintProperty(id, name, value)
    if (layout?.visibility) map.setLayoutProperty(id, 'visibility', layout.visibility)
  }
  paintChosen()
}

/** Fades the picture of the storms, to see the map under it. */
function fade(percent) {
  const range = $('strength')
  range.value = percent // it keeps the number between its limits
  const [value, min, max] = [range.value, range.min, range.max].map(Number)
  strength = value / 100
  range.ariaValueText = range.nextElementSibling.textContent = `${value} %`
  range.style.setProperty('--done', `${(100 * (value - min)) / (max - min)}%`)
  $('see-half').classList.toggle('faded', value < max)
  if (ready) map.setPaintProperty('sky', 'raster-opacity', mapStyle(theme, cloudy, strength).layers.find(({ id }) => id === 'sky').paint['raster-opacity'])
}

function openFade(on) {
  $('fade').hidden = !on
  $('see-half').ariaExpanded = String(on)
}

/** Goes from the storms to the clouds of the whole country and back, at the same hour. The way back does not move the map. */
function showClouds(on) {
  if (!ready || on === cloudy) return
  stop()
  openRisk(null)
  openFade(false)
  hover(null)
  cloudy = on
  selected = airport = lost = null
  document.documentElement.classList.toggle('cloudy', on)
  $('see-cloud').ariaPressed = String(on)
  $('see-cloud').title = on ? 'Volver a las tormentas' : SEE_CLOUDS
  paintMap()
  if (data) drawFrame()
  drawCard()
  drawNotice()
  if (on) showCountry(false)
}

/** What the page remembers from the last visit; private windows may refuse to keep it. */
function recall(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return kept[key] ?? null
  }
}

const kept = {}
function keep(key, value) {
  kept[key] = value
  try {
    localStorage.setItem(key, value)
  } catch (error) {
    console.warn('The choice was not saved', error)
  }
}

function savedTheme() {
  const saved = recall(THEME_KEY)
  return Object.hasOwn(THEMES, saved) ? saved : 'dark'
}

/** Our list of towns tells where the cells are. */
async function loadTowns() {
  try {
    const response = await fetch('cities.json')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    towns = (await response.json()).features
    hideRepeatedNames()
    town ??= towns.find((one) => idOf(one) === recall(TOWN_KEY)) ?? null
    drawFound()
    drawTown()
    if (!data) return
    drawList()
    drawCard()
  } catch (error) {
    console.warn('List of cities unavailable', error) // the cells keep their coordinates, and the base map has names from zoom 8 on
  }
}

/** The base map and our list both have the larger places. */
function hideRepeatedNames() {
  if (ready && towns) map.setFilter('village', unlisted({ features: towns }))
}

/** A button under the zoom. */
const control = (sign, label, act) => ({
  onAdd() {
    const button = Object.assign(element('button'), { id: `see-${sign}`, type: 'button', title: label, ariaLabel: label })
    button.append(icon(sign))
    button.addEventListener('click', act)
    this.box = element('div')
    this.box.className = 'maplibregl-ctrl maplibregl-ctrl-group'
    this.box.append(button)
    return this.box
  },
  onRemove() {
    this.box.remove()
  },
})

function start() {
  map = new Map({
    container: 'map',
    style: mapStyle(theme),
    bounds: COUNTRY,
    fitBoundsOptions: { padding: 10 },
    minZoom: 2.5,
    maxZoom: 10, // closer than this, the 2 km pixels of the satellite are only a blur
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: false,
    locale: { 'Map.Title': 'Mapa de celdas de tormenta', 'NavigationControl.ZoomIn': 'Acercar', 'NavigationControl.ZoomOut': 'Alejar', 'AttributionControl.ToggleAttribution': 'Fuentes del mapa' },
  })
  map.touchZoomRotate.disableRotation()
  // The buttons of the zoom keep the chosen place where it is: around the middle of the map it would leave the screen.
  for (const way of ['zoomIn', 'zoomOut']) {
    const zoom = map[way].bind(map)
    map[way] = (options, event) => zoom({ ...options, ...(isInView(chosenPlace()) && { around: chosenPlace() }) }, event)
  }
  map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
  map.addControl(control('country', 'Ver todo el país', () => showCountry(true)), 'top-right') // the way back after a storm
  map.addControl(control('cloud', SEE_CLOUDS, () => showClouds(!cloudy)), 'top-right')
  $('see-cloud').ariaPressed = 'false'
  map.addControl(control('half', 'Opacidad de las nubes', () => {
    openFade($('fade').hidden)
    if (!$('fade').hidden) $('strength').focus()
  }), 'top-right')
  $('see-half').after($('fade'))
  openFade(false)
  fade(recall(FADE_KEY) ?? 100)
  map.on('moveend', () => data && drawRuler())
  // A phone that turns. The height alone also changes with the bars of the browser, and there the map stays.
  let wide = map.getContainer().clientWidth
  let isHeld = false // the chosen place was in view before the turn
  map.on('moveend', () => { isHeld = isInView(chosenPlace()) })
  map.on('resize', () => {
    const { clientWidth } = map.getContainer()
    if (clientWidth === wide) return
    wide = clientWidth
    drawTown() // its answer is shorter on a phone
    if (view) view()
    else if (isHeld && chosenPlace()) goTo([chosenPlace()], map.getZoom(), { animate: false })
  })
  map.on('movestart', ({ originalEvent }) => {
    moved ||= Boolean(originalEvent)
    if (originalEvent) view = null
    led &&= !originalEvent
  })
  map.addControl(new AttributionControl({ compact: true, customAttribution: ['NOAA GOES-19', '<a href="mailto:yunque.tormentas@gmail.com">Contacto</a>'] }), 'bottom-right')
  // The sources stay behind their button after a moment, so that they do not cover the cities.
  setTimeout(foldSources, CREDITS_MS)
  // Without the base map the satellite image and the arrows still work.
  let hasBaseMap = false
  map.on('sourcedata', ({ sourceId, tile }) => {
    if (sourceId !== 'base' || !tile || hasBaseMap) return
    hasBaseMap = true
    noBaseMap = false
    drawNotice()
  })
  map.on('error', ({ error, sourceId }) => {
    console.warn('Map error', sourceId, error)
    if (sourceId === 'sky') {
      noSky = true
      if (!timer) drawNotice() // one missing image of the playback would make the notice flash
      refresh() // a newer publication may have removed the picture
    }
    if (hasBaseMap || sourceId !== 'base') return
    noBaseMap = true
    drawNotice()
  })
  map.on('data', ({ sourceId, sourceDataType }) => {
    if (!noSky || sourceId !== 'sky' || sourceDataType !== 'metadata') return
    noSky = false
    drawNotice()
  })
  map.once('style.load', () => {
    for (const [name, draw] of Object.entries(pictures)) map.addImage(name, draw(), { pixelRatio: 2, ...(name.startsWith('tag') && STRETCH) })
    ready = true
    setTheme(theme) // the choice may have changed while the map was loading
    if (data) drawFrame()
    drawHint()
    openOnStorms()
    hideRepeatedNames()
    drawTown()
    trip.draw()
  })
  listenToCells()
}

/** The cell or the airport at a place of the screen: first the points, then the clouds. */
function touched({ point, lngLat }) {
  if (!ready || cloudy) return null
  const seen = map.getZoom() < NEAR_ZOOM ? marks.filter((mark) => mark.cell) : marks
  const near = seen.map((mark) => ({ ...mark, px: map.project([mark.lon, mark.lat]).dist(point) })).filter(({ px }) => px <= TOUCH_PX)
  if (near.length) return near.reduce((best, mark) => (mark.px < best.px ? mark : best))
  const far = (sign) => map.project(sign.geometry.coordinates).dist(point)
  const [sign] = map.queryRenderedFeatures([[point.x - 12, point.y - 12], [point.x + 12, point.y + 12]], { layers: ['risk'] }).sort((a, b) => far(a) - far(b))
  const alert = sign && toCome(alerts, Date.now())[sign.properties.order]
  if (alert) return { risk: alert, at: sign.geometry.coordinates }
  const cell = data && cellAt(data.cells, lngLat.lat, lngLat.lng, isLatest() ? null : data.frames[shown].utc)
  return cell && { cell }
}

function listenToCells() {
  map.on('click', (event) => {
    const hit = touched(event)
    hover(null)
    fromList = false
    const panel = document.querySelector('nav > details[open], #town[open]')
    if (panel) panel.open = false
    if (panel && !hit) return // a tap that only puts the panel away keeps the card
    if (!hit?.risk) openRisk(null)
    if (hit?.risk) openRisk(hit.risk, hit.at)
    else if (hit?.airport) openAirport(hit.airport)
    else if (hit) openCell(hit.cell)
    else if (!$('card').hidden) closeCard()
  })
  if (!matchMedia('(hover: hover)').matches) return
  map.on('mousemove', (event) => hover(touched(event)))
  map.on('mouseout', () => hover(null))
}

/** The mouse shows what a click would open: a ring on the cell, or the report of the airport. */
function hover(hit) {
  const key = (h) => h?.airport?.code ?? h?.cell?.id ?? h?.risk?.sources[0]
  if (key(hit) === key(hovered)) return
  hovered = hit
  map.getCanvas().style.cursor = hit ? 'pointer' : ''
  paintChosen()
  popup?.remove()
  popup = null
  if (!hit?.airport || hit.airport.code === airport) return
  const a = hit.airport
  const text = element('div')
  text.append(bold(a.name), ...[reportOf(a, Date.now()), viewOf(a.view), skyOf(a.sky), windOf(a.wind), stormOf(a.taf, Date.now())].filter(Boolean).map((line) => element('p', line)))
  popup = new Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, offset: 14, maxWidth: '18rem' })
    .setLngLat([a.lon, a.lat]).setDOMContent(text).addTo(map)
}

playButtons('play', 'Ver las últimas 2 h', 'Ver cómo avanzó')
setTheme(savedTheme())
for (const input of document.querySelectorAll('input[name="theme"]')) {
  input.addEventListener('change', () => {
    setTheme(input.value)
    keep(THEME_KEY, input.value)
  })
}
try {
  start()
} catch (error) {
  console.error('Map unavailable', error)
  map = null
  noMap = true
  drawNotice()
}

/** The link to share, always the clean one: it does not say how this page was reached. */
$('share').addEventListener('click', async () => {
  const { href } = document.querySelector('link[rel="canonical"]')
  let shownFor = COPIED_MS
  try {
    await navigator.clipboard.writeText(href)
    $('copied').textContent = 'Vínculo copiado. Ya se puede pegar en un chat.'
  } catch (error) {
    console.warn('Clipboard unavailable', error)
    $('copied').textContent = `No se pudo copiar. El vínculo es ${href}`
    shownFor = BY_HAND_MS
  }
  clearTimeout(copied)
  copied = setTimeout(() => { $('copied').textContent = '' }, shownFor)
})
$('play').addEventListener('click', () => play(0))
$('card-play').addEventListener('click', playCell)
$('card-latest').addEventListener('click', () => {
  toLatest()
  $('card').focus()
})
$('card-back').addEventListener('click', () => {
  openCell(cellOf(selected))
  $('card-full').open = unfolded
})
for (const button of document.querySelectorAll('.sheet-close')) {
  button.addEventListener('click', () => {
    const panel = button.closest('details')
    panel.open = false
    panel.querySelector('summary').focus()
  })
}
$('strength').addEventListener('input', ({ target }) => fade(target.value))
$('strength').addEventListener('change', ({ target }) => keep(FADE_KEY, target.value))
$('slider').addEventListener('input', (event) => {
  stop()
  show(Number(event.target.value))
})
// They are the last thing of the card, and would open out of sight.
$('card-tech').addEventListener('toggle', () => $('card-tech').open && $('card-tech').scrollIntoView({ block: 'nearest' }))
$('card-close').addEventListener('click', closeCard)
document.addEventListener('keydown', ({ key }) => {
  if (key !== 'Escape') return
  const open = document.querySelector('footer details[open], #town[open]')
  if (!open && !$('fade').hidden) {
    openFade(false)
    return $('see-half').focus()
  }
  if (!open && risk) {
    openRisk(null)
    return map.getCanvas().focus()
  }
  if (!open) return $('card').hidden || closeCard()
  open.open = false
  open.querySelector('summary').focus()
})
document.querySelectorAll('.sheet, #card .body, #town > .panel').forEach(pointToMore)
$('town').addEventListener('toggle', () => {
  if ($('town').open) foldSources() // they would cover the end of the panel
  if ($('town').open && mode === 'town' && !town) $('town-search').focus()
})
for (const choice of document.querySelectorAll('input[name="mode"]')) choice.addEventListener('change', () => setMode(choice.value))
$('town-search').addEventListener('input', drawFound)
$('town-search').addEventListener('keydown', ({ key }) => {
  if (key === 'Enter') $('town-found').querySelector('button')?.click()
})
$('locate').addEventListener('click', () => followMe())
$('loud').addEventListener('click', () => toggleLoud($('loud').ariaPressed !== 'true'))
$('alarm-close').addEventListener('click', () => {
  if (calling) closed = [...closed, { ...calling, at: Date.now() }]
  drawTown()
  trip.lead() // on a phone its answer grows over the car
})
$('alarm-see').addEventListener('click', () => {
  const see = calling?.see
  $('alarm-close').click()
  $('town').open = false
  see?.()
})
addEventListener('resize', drawNotice)
drawFound()
refresh()
setInterval(() => {
  if (document.hidden) return
  if (noSky) drawSky()
  refresh()
}, REFRESH_MS)
loadTowns()
if (recall(TOWN_KEY) === HERE) mayFollow().then((may) => may && followMe(true))
document.addEventListener('visibilitychange', () => document.hidden || refresh())
