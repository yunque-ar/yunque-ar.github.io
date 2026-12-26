/** "Mi ruta": the two towns and the hour of a trip, its answer, its line on the map and the car that is followed. The rest of the page comes in `page`. */

import { capital, distance, placeOf } from './geo.js'
import { hazardsOf, noAlertsOf, titleOf, whenOf } from './risk.js'
import { RISK } from './mapstyle.js'
import { findTowns, labelOf } from './town.js'
import { alertsOnWay, atPace, atSpeed, canFollow, canSee, departureOf, hasArrived, hourOf, lengthOf, lineOfTime, offOf, paceOf, placeOn, pointsOf, roadBetween, SILENT_MS, stayOf, stormsOnWay, stretchOf, tripAlarmsOf, tripOddsOf, waitAlarmOf, wordsOfTrip } from './trip.js'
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
const PRIVATE = 'El origen y el destino se envían a un servicio de OpenStreetMap que calcula el recorrido. Yunque no los recibe ni los guarda.'
const WORST = Object.keys(RISK)
const NO_DATA = { image_utc: new Date(0).toISOString(), cells: [], frames: [{}] } // counts as very old data

const $ = (id) => document.getElementById(id)
const collection = (features) => ({ type: 'FeatureCollection', features })
const lineOf = (kind, coordinates) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { kind } })
const endOf = (coordinates) => ({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties: { kind: 'end' } })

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
  let trip = null // { from, to, route, points }, the route at the chosen speed, if any
  let onWay = [] // the alerts of the SMN on it
  let level = '' // the colour of the worst thing on it
  let storms = null
  let car = null // the last place of the car that is followed: { lat, lon, error, at, off, elapsed, stay, pace }, `elapsed` at the pace of the route
  let stop = null // ends the following
  let signal = '' // what to say while there is no place yet
  let unfolded = false // "Más datos"
  let asking = 0 // the timer of "¿Finalizar?", if it is asked
  const way = Object.assign(element('div'), { className: 'way' }) // always the same one: moving its marks is not a new answer to read aloud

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
      const found = await askRoute(from, to)
      if (!found) say('No se encontró un camino en auto entre esas dos localidades.', true)
      else {
        const kmh = Number($('trip-ask').elements.speed.value)
        const route = kmh ? atSpeed(found, kmh) : found
        trip = { from, to, route, points: pointsOf(route, departureOf(hour, Date.now())) }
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
    car = { ...next, pace: paceOf(car, next) }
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
    const button = Object.assign(element('button', text), { type: 'button', className: '' }, more)
    button.addEventListener('click', press)
    return button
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

  /** What can be seen of the road is solid, what is still too far in time is dashed, and the dangers go over it. */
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
      endOf(route.geometry.coordinates[0]), endOf(route.geometry.coordinates.at(-1)),
    ]
  }

  const isAbroad = () => [trip.from, trip.to].some(({ properties }) => properties.country !== 'AR')

  /** The alert of the way that matters most, in a line, and what nobody can say about them. The rest is in "Más datos". */
  function alertLines() {
    const [worst] = onWay.toSorted((a, b) => b.alert.short - a.alert.short || WORST.indexOf(b.alert.level) - WORST.indexOf(a.alert.level) || a.from.at - b.from.at)
    const more = onWay.length - 1
    const line = Object.assign(element('p'), { className: 'worst' })
    if (worst) {
      line.dataset.risk = worst.alert.level
      line.append(icon('warning'), element('span', `${titleOf(worst.alert).replace(' por tormentas', '')}${more > 0 ? `, y ${more} más` : ''}`))
    }
    const unknown = [page.alertsNote(), isAbroad() && noAlertsOf(true)].filter(Boolean).join(' ')
    return [worst && line, unknown && element('p', unknown)]
  }

  /** Fills the trip as a line of time, with the signs of its line on the map. */
  function drawWay(now) {
    const { from, to, points } = trip
    const { here, seen, storms: met, alerts } = lineOfTime(storms, onWay, points, now)
    const share = (value) => `${Math.round(value * 1000) / 10}%`
    const mark = (className, [start, end]) => Object.assign(element('i'), { className, style: `left: ${share(start)}; width: ${share(end - start)}` })
    const bar = Object.assign(element('div'), { className: 'bar', role: 'img' })
    const cut = canSee(storms) && seen < 1
    bar.ariaLabel = cut ? `Se puede ver hasta las ${hourOf(storms.until)}. Del resto del viaje todavía no se sabe.` : canSee(storms) ? 'Se puede ver todo el viaje.' : 'No se puede ver si hay tormentas en este viaje.'
    bar.append(mark('past', [0, here]), mark('seen', [here, seen]), mark('later', [seen, 1]), ...met.map((part) => mark('storm', part)))
    if (cut) {
      const limit = mark(seen > 0.5 ? 'limit back' : 'limit', [seen, seen])
      limit.append(element('small', `desde ${hourOf(storms.until)} no se sabe`))
      bar.append(limit)
    }
    if (car) {
      const sign = mark('car', [here, here])
      sign.append(icon('car'))
      bar.append(sign)
    }
    const zones = Object.assign(element('div'), { className: 'zones' })
    zones.append(...alerts.toSorted((a, b) => WORST.indexOf(a.level) - WORST.indexOf(b.level)).map(({ level: colour, part }) => {
      const zone = mark('zone', part)
      zone.dataset.risk = colour
      return zone
    }))
    const ends = Object.assign(element('p'), { className: 'from-to' })
    ends.append(...[[points[0], from], [points.at(-1), to]].map(([{ at }, { properties }]) => {
      const end = element('span')
      end.append(element('b', hourOf(at)), element('span', properties.name))
      return end
    }))
    way.replaceChildren(...[bar, alerts.length && zones, ends].filter(Boolean))
    return way
  }

  /** The trip hour by hour: each danger of the way in its place. */
  function eventsOf(now) {
    const { from, to, route, points } = trip
    const whereOf = (one) => `${capital(placeOf(page.towns(), one.from.lat, one.from.lon) ?? stretchOf(one, one.from.at)[1])}.`
    const event = (kind, hours, name, detail, sign) => {
      const item = Object.assign(element('li'), { className: kind })
      const words = element('span')
      words.append(...[element('b', hours), element('span', name), detail && element('small', detail)].filter(Boolean))
      item.append(sign ? icon(sign) : element('i'), words)
      return item
    }
    const left = car && { duration: (points.at(-1).at - car.at) / 1000, distance: (points.at(-1).km - kmOf()) * 1000 }
    const between = [
      ...[...storms.stretches, ...storms.maybe].map((stretch) => {
        const isStorm = storms.stretches.includes(stretch)
        const item = isStorm ? event('storm', hoursOf(stretch), 'Tormenta con rayos', whereOf(stretch), 'warning') : event('may', hoursOf(stretch), 'Podrían llegar rayos', whereOf(stretch), 'bolt')
        item.append(buttonOf('Ver', () => page.go(roadBetween(route, stretch.from, stretch.to)), { ariaLabel: `Ver en el mapa ${isStorm ? 'la tormenta' : 'los rayos'} de las ${hourOf(stretch.from.at)}` }))
        return { at: stretch.from.at, item }
      }),
      canSee(storms) && points.at(-1).at > storms.until && { at: storms.until, item: event('limit', hourOf(storms.until), 'Desde acá no se sabe') },
      ...onWay.map((one) => {
        const named = hazardsOf(one.alert.text)
        const item = event('alert', hoursOf(one), titleOf(one.alert).replace(' por tormentas', ''), `${whereOf(one)} ${named ? `${capital(named)}. ` : ''}${whenOf(one.alert, now)}.`, 'warning')
        item.dataset.risk = one.alert.level
        return { at: one.from.at, item }
      }),
    ].filter(Boolean).sort((a, b) => a.at - b.at)
    const list = Object.assign(element('ol'), { className: canSee(storms) ? 'events' : 'events unseen' })
    list.append(event('', hourOf(points[0].at), from.properties.name), ...between.map(({ item }) => item),
      event('', hourOf(points.at(-1).at), to.properties.name, `${left ? 'Faltan ' : ''}${lengthOf(left || route)}.`))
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
    const { from, to, route, points } = trip
    storms = stormsOnWay(data, points, now, car?.off)
    const lost = storms.kind === 'lost'
    onWay = lost ? [] : alertsOnWay(page.alerts(), points, now)
    const wait = waiting(now)
    level = storms.kind === 'meet' ? 'red' : WORST.findLast((one) => one === wait?.level || onWay.some(({ alert }) => alert.level === one)) ?? ''
    page.draw(collection(linesOf(now)))
    page.changed()

    const change = buttonOf('Cambiar', () => {
      leave()
      $('trip-from').focus()
    }, { ariaLabel: 'Cambiar el viaje' })
    // The storm that comes to a standing car heads the panel, unless it is less urgent than what the road says.
    const head = storms.kind === 'meet' && wait?.level === 'orange' ? null : wait
    const [title, text] = head ? [head.title, head.text]
      : data === NO_DATA && storms.kind === 'late' ? [page.noData() ? 'Sin datos: no se sabe si hay tormentas' : 'Cargando la última imagen…']
        : wordsOfTrip(storms, points, now)
    const top = Object.assign(element('div'), { className: 'head' })
    top.append(element('h2', title), change)
    const [first, ...others] = head ? [] : storms.kind === 'may' ? storms.maybe.slice(0, 1) : storms.stretches
    const when = first && `${[stretchOf(first, now, kmOf())[0], placeOf(page.towns(), first.from.lat, first.from.lon)].filter(Boolean).join(', ')}${others.length ? ', y otra más adelante' : ''}.`

    const odds = head ? head.odds : tripOddsOf(storms, now)
    const calm = !lost && !onWay.length && page.alertsNote() === null && !isAbroad()
    const full = Object.assign(element('div'), { className: 'full', hidden: !unfolded })
    full.append(...[
      !lost && eventsOf(now), calm && element('p', noAlertsOf(false, 'en el camino')),
      buttonOf('Ver en el mapa', () => page.go(car ? ahead() : route.geometry.coordinates, Boolean(car))),
      odds && Object.assign(element('p', odds), { className: 'credits' }),
    ].filter(Boolean))
    const unfold = buttonOf('Más datos', () => {
      unfolded = !unfolded
      full.hidden = !unfolded
      unfold.ariaExpanded = String(unfolded)
    }, { ariaExpanded: String(unfolded) })
    unfold.append(icon('caret'))
    const acts = Object.assign(element('div'), { className: 'acts' })
    // The button to leave only calls where no storm is seen.
    if (stop) acts.append(buttonOf('Dejar de seguir', () => finish()))
    else if (canFollow(storms, points, now)) acts.append(buttonOf('Seguir con GPS', start, { className: storms.kind === 'clear' ? 'primary' : '' }))
    acts.append(buttonOf(asking ? '¿Finalizar?' : 'Finalizar', () => end(true), { className: asking ? 'sure' : '', ariaLabel: asking ? '¿Finalizar el viaje?' : 'Finalizar el viaje' }), unfold)

    const answer = [
      top, (when || text) && element('p', [when, text].filter(Boolean).join(' ')), ...(lost ? [] : [drawWay(now), ...alertLines()]),
      stop && page.loudButton(), acts, full, followed(now), page.credits(),
    ].filter(Boolean)
    $('trip-answer').ariaLive = stop ? 'off' : 'polite' // the alarm is what has to be read aloud on the way
    if ($('trip-answer').innerHTML !== answer.map((part) => part.outerHTML).join('')) $('trip-answer').replaceChildren(...answer)
  }

  /** The kilometre of the road where the car is, or null if it is not followed. */
  const kmOf = (time = Date.now()) => (car ? (trip.points.findLast(({ at }) => at <= time) ?? trip.points[0]).km : null)

  const hoursOf = ({ from, to, open }) => (open ? `Desde ${hourOf(from.at)}` : `${hourOf(from.at)} a ${hourOf(to.at)}`)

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
