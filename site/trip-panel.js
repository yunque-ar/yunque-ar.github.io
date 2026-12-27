/** "Mi ruta": the two towns and the hour of a trip, its answer, its line on the map and the car that is followed. The rest of the page comes in `page`. */

import { capital, distance, placeOf } from './geo.js'
import { hazardsOf, noAlertsOf, titleOf, whenOf } from './risk.js'
import { RISK } from './mapstyle.js'
import { findTowns, labelOf } from './town.js'
import { alertsOnWay, alertsToTell, atPace, canFollow, canSee, departureOf, freeOf, hasArrived, hourOf, hoursOf, lengthOf, offOf, paceAt, paceOf, placeOn, pointsOf, roadBetween, signsOf, SILENT_MS, stayOf, stormsOnWay, tripAlarmsOf, tripOddsOf, waitAlarmOf, wordsOfTrip } from './trip.js'
import { follow, setAwake } from './watch.js'

// Free, for small sites that are not a business, one question per second at most. It gets the two towns and nothing else.
const ROUTER = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/'
const WAIT_MS = 20000
const NO_ROAD = ['NoRoute', 'NoSegment']
const MOST_FOUND = 4 // with the keyboard of a phone open, more do not fit
const MOVED_KM = 1 // the answer is told again when the car moves this much, or after a minute
const MINUTE_MS = 60 * 1000
const ASK_MS = 5000 // what "¿Finalizar?" waits for the second tap
const COARSE_KM = 5 // a place with a larger error, from the network and not from the GPS, says little of the road
const NO_TOWNS = 'La lista de localidades todavía no cargó.'
const REFUSED = 'El navegador no tiene permiso para usar la ubicación.'
const LIMIT = 'Yunque calcula los rayos hasta una hora adelante. Si nace una tormenta cerca, esta respuesta cambia.'
const PRIVATE = 'El origen y el destino se envían a OpenStreetMap. Yunque no los recibe ni los guarda.'
const WORST = Object.keys(RISK)
const NO_DATA = { image_utc: new Date(0).toISOString(), cells: [], frames: [{}] } // counts as very old data

const $ = (id) => document.getElementById(id)
const collection = (features) => ({ type: 'FeatureCollection', features })
const lineOf = (kind, coordinates) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { kind } })
const pointOf = (kind, coordinates, more = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties: { kind, ...more } })

async function askRoute(from, to) {
  const places = [from, to].map(({ geometry }) => geometry.coordinates.join(',')).join(';')
  const response = await fetch(`${ROUTER}${places}?overview=full&geometries=geojson&annotations=duration`, { signal: AbortSignal.timeout(WAIT_MS) })
  const found = await response.json()
  if (NO_ROAD.includes(found.code)) return null
  if (!response.ok || found.code !== 'Ok') throw new Error(`HTTP ${response.status}, ${found.code}`)
  return found.routes[0]
}

/**
 * `page` has: element, icon, row, credits(), loudButton(), towns(), nearest({ lat, lon }), the town closest to a place, data(), noData(), which says that it could not be
 * read and is not only on its way, alerts(), alertsNote(), empty while they load, draw(features),
 * mark(place), which puts the car on the map or takes it away, go(points), lead(points), which moves the map only while
 * the person does not, changed(), which is called when the answer changes, and show(), which brings the panel back to view.
 */
export function tripPanel(page) {
  const { element, icon, row } = page
  const chosen = { from: null, to: null }
  let trip = null // { from, to, route, pace, points }: the route of OSRM, and the pace of the chosen speed, if any
  let onWay = [] // the alerts of the SMN on it
  let level = '' // the colour of the worst thing on it
  let storms = null
  let car = null // the last place of the car that is followed: { lat, lon, error, at, off, elapsed, stay, pace }, `elapsed` at the pace of the route
  let stop = null // ends the following
  let signal = '' // what to say while there is no place yet
  let unfolded = false // "Más datos"
  let asking = 0 // the timer of "¿Finalizar?", if it is asked

  /** The line under the form. An error does not look like the small print, and marks its field if it is of one. */
  function say(text, wrong = false, field = null) {
    $('trip-help').textContent = text
    $('trip-help').className = wrong ? 'wrong' : ''
    for (const id of ['trip-from', 'trip-to', 'trip-time']) $(id).ariaInvalid = id === field ? 'true' : null
    if (field) $(field).focus()
  }

  function drawFound(side) {
    const text = $(`trip-${side}`).value.trim()
    const found = page.towns() && !chosen[side] ? findTowns(page.towns(), text) : []
    $(`trip-${side}-found`).replaceChildren(...found.slice(0, MOST_FOUND).map((town) => row({ sign: icon('pin'), title: labelOf(town, page.towns()), aside: '', lines: [], open: () => pick(side, town) })))
    say(!page.towns() ? NO_TOWNS
      : found.length > MOST_FOUND ? 'Si no aparece, agregar la provincia.'
        : text.length > 1 && !chosen[side] && !found.length ? 'No está en la lista. Probar con la localidad más cercana.' : PRIVATE)
  }

  function pick(side, town) {
    chosen[side] = town
    $(`trip-${side}`).value = labelOf(town, page.towns())
    drawFound(side)
    const next = side === 'from' && !chosen.to ? 'trip-to' : 'trip-go'
    $(next).focus()
  }

  /** Proposes where to leave from, without writing over the person. */
  function propose(town) {
    if (trip || chosen.from || $('trip-from').value || !town) return
    chosen.from = town
    $('trip-from').value = labelOf(town, page.towns())
  }

  /** Leaves from the town closest to the device, whose place is not sent to anyone. */
  function leaveFromHere() {
    if (!page.towns()) return say(NO_TOWNS, true)
    const before = $('trip-from').value
    say('Buscando la posición…')
    let end = null
    end = follow((place) => {
      end?.()
      if ($('trip-from').value !== before) return // the person wrote meanwhile
      if (place.error > COARSE_KM) say('La posición es muy imprecisa. Buscar la localidad.', true)
      else pick('from', page.nearest(place))
    }, (refused) => {
      end?.()
      say(refused ? REFUSED : 'No se pudo saber la posición. Buscar la localidad.', true)
    })
  }

  async function calculate() {
    const missing = ['from', 'to'].find((side) => !chosen[side])
    if (missing) return say(`Elegir el ${missing === 'from' ? 'origen' : 'destino'} de la lista.`, true, `trip-${missing}`)
    if (chosen.from === chosen.to) return say('El origen y el destino son el mismo.', true, 'trip-to')
    const hour = $('trip-later').checked ? $('trip-time').value : ''
    if ($('trip-later').checked && !hour) return say('Elegir la hora de salida.', true, 'trip-time')
    const { from, to } = chosen
    $('trip-go').disabled = true
    say('Calculando el recorrido…')
    try {
      const route = await askRoute(from, to)
      if (!route) say('No se encontró un camino en auto entre esas dos localidades.', true)
      else {
        const pace = paceAt(route, Number($('trip-ask').elements.speed.value))
        trip = { from, to, route, pace, points: pointsOf(atPace(route, pace), departureOf(hour, Date.now())) }
        if (!history.state?.trip) history.pushState({ trip: true }, '') // a step for the way back of the phone, see `popstate`
        draw()
        page.go(route.geometry.coordinates)
        $('trip-answer').focus({ preventScroll: true })
      }
    } catch (error) {
      console.warn('Route unavailable', error)
      say('No se pudo calcular el recorrido. Probar de nuevo en unos minutos.', true)
    } finally {
      $('trip-go').disabled = false
    }
  }

  /** Follows the car by its GPS. Its place stays in the device. */
  function start() {
    if (!navigator.geolocation) return finish('Este navegador no puede decir dónde está el auto.')
    signal = 'Buscando la posición…'
    setAwake(true)
    stop = follow(onPlace, (refused) => {
      if (car && !refused) return // a tunnel: the hours go on with the last pace of the car
      if (refused) finish(REFUSED)
      else {
        signal = 'Sin señal de GPS todavía. Buscando…'
        draw()
      }
    }, true)
    draw()
  }

  function onPlace({ lat, lon, error }) {
    if (!stop) return
    const at = Date.now()
    if (error > COARSE_KM) {
      if (car) return
      signal = 'Posición muy imprecisa. Buscando el GPS…'
      return draw()
    }
    page.mark([lon, lat])
    if (car && at - car.at < MINUTE_MS && distance(lat, lon, car.lat, car.lon) < MOVED_KM) return
    const { route, to } = trip
    const { off, elapsed } = placeOn(route, { lat, lon })
    const next = { lat, lon, error, at, elapsed, off: Math.max(0, off - error), stay: stayOf(car?.stay, { lat, lon, error }, at) }
    car = { ...next, pace: paceOf(car, next, trip.pace) }
    const driven = atPace(route, car.pace)
    trip = { ...trip, points: pointsOf(driven, at - (elapsed * driven.duration) / route.duration) }
    if (hasArrived(route, { elapsed, off }, error)) return finish(`El viaje llegó a ${to.properties.name}.`)
    draw()
    page.lead(ahead())
  }

  function finish(words = '') {
    stop?.()
    clearTimeout(asking)
    asking = 0
    stop = car = null
    signal = words
    setAwake(false)
    page.mark(null)
    if (trip) draw()
  }

  /** Goes back to the question of the trip, with its towns still written unless it is `over`. */
  function leave(over = false) {
    trip = null
    unfolded = false
    finish()
    if (over) {
      chosen.from = chosen.to = null
      $('trip-ask').reset()
    }
    say(PRIVATE)
    draw()
    if (history.state?.trip) history.back() // nothing is left to go back from
  }

  /** Leaves the trip, but a followed car, which would not be warned any more, only the second time. Tells if it did. */
  function end(over) {
    if (!stop || asking) {
      leave(over)
      $('trip-ask').focus() // not a field, which would open the keyboard of a phone
      return true
    }
    asking = setTimeout(() => {
      asking = 0
      draw()
    }, ASK_MS)
    draw()
    $('trip-answer').querySelector('.sure')?.focus() // it is a new button: the keyboard and the screen reader go on from it
    return false
  }

  /** The road that the car would do while the storms can be seen. */
  function ahead() {
    const { route, points } = trip
    const now = Date.now()
    const near = points.filter(({ at }) => at >= now && at <= now + 60 * MINUTE_MS)
    return [[car.lon, car.lat], ...(near.length ? roadBetween(route, near[0], near.at(-1)) : [])]
  }

  function buttonOf(text, press, more = {}) {
    const { sign, ...rest } = more
    const button = Object.assign(element('button', text), { type: 'button', className: '' }, rest)
    if (sign) button.prepend(icon(sign))
    button.addEventListener('click', press)
    return button
  }

  /** An icon on a small square: in the colour of a risk, or quiet without one. */
  function tileOf(sign, risk) {
    const tile = Object.assign(element('span'), { className: 'tile' })
    if (risk) tile.dataset.risk = risk
    tile.append(icon(sign))
    return tile
  }

  /** What the driver has to know of the following, in a line, or why there is none. */
  function followed(now) {
    const text = !car ? signal : [
      now - car.at > SILENT_MS && `Sin GPS desde las ${hourOf(car.at)}: horarios estimados.`,
      storms.kind !== 'lost' && offOf(car.off),
    ].filter(Boolean).join(' ')
    const words = [text, stop && 'Yunque solo avisa si está en pantalla. Conviene que mire quien acompaña.'].filter(Boolean).join(' ')
    return words && Object.assign(element('p', words), { className: 'credits' })
  }

  /** What can be seen of the road is solid, what is still too far in time is dashed, and the dangers and the hours go over it. */
  function linesOf(now) {
    const { route, points } = trip
    const end = points.at(-1)
    const start = points.find(({ at }) => at >= now) ?? end
    const seen = canSee(storms) ? points.findLast(({ at }) => at <= storms.until && at >= start.at) ?? start : start
    return [
      lineOf('past', roadBetween(route, points[0], start)),
      lineOf('seen', roadBetween(route, start, seen)),
      lineOf('later', roadBetween(route, seen, end)),
      ...storms.stretches.map(({ from, to }) => lineOf('storm', roadBetween(route, from, to))),
      ...[0, -1].map((i) => pointOf('end', route.geometry.coordinates.at(i))),
      ...signsOf(storms, points, now, Boolean(car)).map(({ lon, lat, kind, ...sign }, order) => pointOf('hour', [lon, lat], { ...sign, what: kind, order })),
    ]
  }

  const nameOfAlert = (alert) => titleOf(alert).replace(' por tormentas', '')

  const isAbroad = () => [trip.from, trip.to].some(({ properties }) => properties.country !== 'AR')

  /** The alert of the way that matters most, in a line, and what nobody can say about them. The rest is in "Más datos". */
  function alertLines() {
    const told = alertsToTell(onWay)
    const [worst] = told.toSorted((a, b) => b.alert.short - a.alert.short || WORST.indexOf(b.alert.level) - WORST.indexOf(a.alert.level) || a.from.at - b.from.at)
    const more = told.length - 1
    const line = Object.assign(element('p'), { className: 'worst' })
    if (worst) {
      line.dataset.risk = worst.alert.level
      line.append(icon('warning'), element('span', `${nameOfAlert(worst.alert)}${more > 0 ? `, y ${more} más` : ''}`))
    }
    const unknown = [page.alertsNote(), isAbroad() && noAlertsOf(true)].filter(Boolean).join(' ')
    return [worst && line, unknown && element('p', unknown)]
  }

  /** The trip hour by hour: each danger of the way in its place. */
  function eventsOf(now) {
    const { from, to, route, points } = trip
    const event = (kind, at, sign, name, detail) => {
      const item = Object.assign(element('li'), { className: kind })
      const words = element('span', name)
      if (detail) words.append(element('small', `${capital(detail)}.`))
      item.append(element('b', hourOf(at)), sign ?? element('i'), words)
      return { at, item }
    }
    const dangerOf = (stretch) => {
      const isStorm = storms.stretches.includes(stretch)
      const { from: start, to: last, open } = stretch
      const hour = hourOf(start.at)
      const until = !open && hourOf(last.at) !== hour && `hasta las ${hourOf(last.at)}`
      const where = placeOf(page.towns(), start.lat, start.lon) ?? `en el km ${Math.round(start.km)}`
      const told = event(isStorm ? 'storm' : 'may', start.at, tileOf('bolt', isStorm && 'red'), isStorm ? 'Tormenta con rayos' : 'Podrían llegar rayos', [until, where].filter(Boolean).join(', '))
      told.item.append(buttonOf('', () => page.go(roadBetween(route, start, last)), { sign: 'caret', ariaLabel: `Ver en el mapa ${isStorm ? 'la tormenta' : 'los rayos'} de las ${hour}` }))
      return told
    }
    const alertOf = ({ alert, from: start }) => {
      const named = hazardsOf(alert.text)
      const told = event('alert', start.at, icon('warning'), nameOfAlert(alert), `${whenOf(alert, now)}${named ? `. ${capital(named)}` : ''}`)
      told.item.dataset.risk = alert.level
      return told
    }
    const [start, end] = [points[0], points.at(-1)]
    const between = [
      ...[...storms.stretches, ...storms.maybe].map(dangerOf),
      canSee(storms) && end.at > storms.until && event('limit', storms.until, null, 'Desde acá no se sabe'),
      ...alertsToTell(onWay).map(alertOf),
    ].filter(Boolean).sort((a, b) => a.at - b.at)
    const seconds = (end.at - start.at) / 1000
    const length = car ? `faltan ${lengthOf({ duration: (end.at - car.at) / 1000, distance: (end.km - kmOf()) * 1000 })}`
      : lengthOf({ duration: seconds, distance: route.distance, kmh: Math.round((route.distance * 3.6) / seconds) })
    const list = Object.assign(element('ol'), { className: canSee(storms) ? 'events' : 'events unseen' })
    list.append(...[event('', start.at, null, from.properties.name), ...between, event('', end.at, null, to.properties.name, length)].map(({ item }) => item))
    return list
  }

  function draw() {
    const data = page.data() ?? NO_DATA
    $('trip-answer').hidden = !trip
    $('trip-ask').hidden = Boolean(trip)
    if (!trip) {
      onWay = []
      storms = null
      level = ''
      page.draw(collection([]))
      page.changed()
      return
    }
    const now = Date.now()
    const { route, points } = trip
    const seen = stormsOnWay(data, points, now, car?.off)
    const lost = seen.kind === 'lost'
    onWay = lost ? [] : alertsOnWay(page.alerts(), points, now)
    const calm = !lost && !onWay.length && page.alertsNote() === null && !isAbroad()
    storms = freeOf(seen, calm)
    const isFree = storms.kind === 'free'
    const wait = waiting(now)
    level = storms.kind === 'meet' ? 'red' : WORST.findLast((one) => one === wait?.level || onWay.some(({ alert }) => alert.level === one)) ?? ''
    page.draw(collection(linesOf(now)))
    page.changed()

    const change = buttonOf('', () => {
      leave()
      $('trip-from').focus()
    }, { className: 'bare', sign: 'pencil', ariaLabel: 'Cambiar el viaje', title: 'Cambiar el viaje' })
    // The storm that comes to a standing car heads the panel, unless it is less urgent than what the road says.
    const head = storms.kind === 'meet' && wait?.level === 'orange' ? null : wait
    const [title, text] = head ? [head.title, head.text]
      : data === NO_DATA && storms.kind === 'late' ? [page.noData() ? 'Sin datos: no se sabe si hay tormentas' : 'Cargando la última imagen…']
        : wordsOfTrip(storms, points, now)
    const met = head ? [] : storms.kind === 'may' ? storms.maybe.slice(0, 1) : storms.stretches
    const words = element('div')
    words.append(element('h2', title))
    if (met.length || text) {
      const line = element('p')
      if (met.length) line.append(element('b', `${hoursOf(met[0], now, Boolean(car))}${met.length > 1 ? ', y otra más adelante' : ''}.`), ' ')
      line.append(text ?? '')
      words.append(line)
    }
    const top = Object.assign(element('div'), { className: 'head' })
    top.append(tileOf(head || met.length ? 'bolt' : isFree ? 'check' : 'car', head ? head.level : isFree ? 'none' : storms.kind === 'meet' && 'red'), words, change)

    const odds = head ? head.odds : tripOddsOf(storms, now)
    const more = Object.assign(element('div'), { className: 'odds' })
    more.append(...[odds && element('span', odds), buttonOf('Ver en el mapa', () => page.go(car ? ahead() : route.geometry.coordinates, Boolean(car)))].filter(Boolean))
    const full = Object.assign(element('div'), { className: 'full', hidden: !unfolded })
    full.append(...[!lost && eventsOf(now), calm && element('p', isFree ? LIMIT : noAlertsOf(false, 'en el camino')), more].filter(Boolean))
    const unfold = buttonOf('Más datos', () => {
      unfolded = !unfolded
      full.hidden = !unfolded
      unfold.ariaExpanded = String(unfolded)
    }, { className: 'quiet', ariaExpanded: String(unfolded) })
    unfold.append(icon('caret'))
    const acts = Object.assign(element('div'), { className: 'acts' })
    // The button to leave only calls where no storm is seen.
    if (stop) acts.append(buttonOf('Dejar de seguir', () => finish()))
    else if (canFollow(storms, points, now)) acts.append(buttonOf('Seguir con GPS', start, { className: isFree || storms.kind === 'clear' ? 'primary' : '', sign: 'here' }))
    acts.append(buttonOf(asking ? '¿Finalizar?' : 'Finalizar', () => end(true), { className: asking ? 'sure' : 'quiet', ariaLabel: asking ? '¿Finalizar el viaje?' : 'Finalizar el viaje' }), unfold)

    const answer = [top, ...(lost ? [] : alertLines()), stop && page.loudButton(), full, acts, followed(now), page.credits()].filter(Boolean)
    $('trip-answer').ariaLive = stop ? 'off' : 'polite' // the alarm is what has to be read aloud on the way
    if ($('trip-answer').innerHTML !== answer.map((part) => part.outerHTML).join('')) $('trip-answer').replaceChildren(...answer)
  }

  /** The kilometre of the road where the car is, or null if it is not followed. */
  const kmOf = (time = Date.now()) => (car ? (trip.points.findLast(({ at }) => at <= time) ?? trip.points[0]).km : null)

  const nameOf = () => (trip ? `${trip.from.properties.name} a ${trip.to.properties.name}` : null)

  /** The alarm of a followed car that stands, or null. At the kilometre where it was last seen: closed, it stays closed. */
  const waiting = (now) => (car ? waitAlarmOf(page.data() ?? NO_DATA, page.alerts(), car, kmOf(car.at), now) : null)

  for (const side of ['from', 'to']) {
    $(`trip-${side}`).addEventListener('input', () => {
      chosen[side] = null
      drawFound(side)
    })
    $(`trip-${side}`).addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || chosen[side]) return
      event.preventDefault()
      $(`trip-${side}-found`).querySelector('button')?.click()
    })
  }
  $('trip-ask').addEventListener('submit', (event) => {
    event.preventDefault()
    calculate()
  })
  $('trip-here').addEventListener('click', leaveFromHere)
  // The way back of the phone leaves the trip, and not Yunque.
  addEventListener('popstate', ({ state }) => {
    if (!trip || state?.trip) return
    page.show()
    if (!end(false)) history.forward() // the step is still there for the second time
  })
  if (history.state?.trip) history.back() // the page was loaded again, and the trip is gone
  // With an hour, or if none is needed any more, the error about it is over.
  $('trip-ask').addEventListener('change', () => $('trip-time').ariaInvalid && say(PRIVATE))
  say(PRIVATE)

  /** The alarms of the way, each with what shows its place on the map. */
  function alarms(now) {
    if (!car || !storms) return []
    const wait = waiting(now)
    const onRoad = tripAlarmsOf(storms, onWay, now, kmOf()).map((one) => ({ ...one, see: () => page.go(roadBetween(trip.route, one.stretch.from, one.stretch.to)) }))
    // First: of two as urgent, the one that does not count that the car drives on.
    return wait ? [{ ...wait, see: () => page.go(wait.frame) }, ...onRoad] : onRoad
  }

  return { draw, propose, alarms, lead: () => car && page.lead(ahead()), isFollowing: () => Boolean(stop), name: nameOf, level: () => level, areas: () => onWay.flatMap(({ alert, areas }) => areas.map((ring) => ({ ring, level: alert.level }))) }
}
