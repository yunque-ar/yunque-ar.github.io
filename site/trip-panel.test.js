// The panel of "Mi ruta" with a page, a GPS and a clock of its own: what a followed car is told.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { destination } from './geo.js'
import { isSame, wasTold } from './risk.js'

// watch.js listens to the page as soon as it is read.
globalThis.document = { addEventListener: () => {} }
const { tripPanel } = await import('./trip-panel.js')

const MIN = 60000
const IMAGE = '2026-12-23T20:00:00Z'
const NOW = Date.parse('2026-12-23T20:17:00Z')
// East along the parallel of 32° S, 100 km in each hour, from 64° W.
const place = (km) => { const [lon, lat] = destination(-32, -64, 90, km); return [lon, lat] }
const route = { geometry: { coordinates: Array.from({ length: 41 }, (_, i) => place(i * 10)) }, duration: 4 * 3600, distance: 400000, legs: [{ annotation: { duration: Array(40).fill(360) } }] }
/** A storm on the road at this kilometre, going east, and its lightning of now around it. */
function stormAt(km, speed) {
  const [lon, lat] = place(km)
  const cell = { id: `c${km}`, lat, lon, area: [[lat, lon]], speed_kmh: speed, bearing_deg: 90, level: 'strong', flashes: 90, track: [[IMAGE, lat, lon, -65, lat, lon, 90]] }
  return { cell, core: [0, 60, 120, 180, 240, 300, 360].map((b) => destination(lat, lon, b, 4)), lightning: [lon, lat, 90, speed, 0] }
}
const weather = (...storms) => ({ image_utc: IMAGE, bounds: { west: -76, south: -56, east: -47, north: -20 }, cells: storms.flatMap(({ cell }) => cell ?? []), cores: storms.map(({ cell }) => cell ?? { speed_kmh: null, bearing_deg: null }), lightning: storms.map(({ lightning }) => lightning), frames: [{ utc: IMAGE, cores: storms.map(({ core }) => core) }] })
/** Lightning that belongs to no storm of the image, as happens under a warmer cloud. */
const lightningAt = (km) => ({ ...stormAt(km, 0), cell: undefined })
// Behind a car that drives, on the way to one that stands at km 50.
const data = weather(stormAt(0, 60))
const towns = ['Origen', 'Destino'].map((name, i) => ({ geometry: { coordinates: place(i * 400) }, properties: { name, country: 'AR', province: 'Córdoba', people: 1000 } }))

function fake(name, textContent = '') {
  const node = {
    textContent, value: '', kids: [], on: {}, dataset: {},
    addEventListener: (type, call) => { node.on[type] = call },
    append: (...kids) => node.kids.push(...kids),
    prepend: (...kids) => node.kids.unshift(...kids),
    replaceChildren: (...kids) => { node.kids = kids },
    querySelector: () => null,
    focus: () => {},
    /** This node or the first one inside it with a text, a class or a label. */
    find: (what) => (node.textContent === what || node.className === what || node.ariaLabel === what || what.test?.(node.ariaLabel) ? node : node.kids.reduce((found, kid) => found ?? kid.find?.(what), undefined)),
    get outerHTML() { return `<${name}>${node.textContent.replaceAll('\u00a0', ' ')}${node.innerHTML}</${name}>` },
    get innerHTML() { return node.kids.map((kid) => kid.outerHTML ?? kid).join('') },
  }
  return node
}

/** The way back of a browser: the page as it was opened, and what is added to it. `at` is under 0 when Yunque was left. */
function wayBack(reloaded) {
  const states = reloaded ? [null, { trip: true }] : [null]
  const way = { at: states.length - 1, press: () => go(-1) }
  let tell = null
  const go = (steps) => {
    way.at += steps
    tell({ state: states[way.at] })
  }
  globalThis.addEventListener = (type, call) => { if (type === 'popstate') tell = call }
  globalThis.history = {
    get state() { return states[way.at] },
    pushState: (state) => states.splice(++way.at, Infinity, state),
    back: () => go(-1), forward: () => go(1),
  }
  return way
}

/** A panel with the answer about a trip of 400 km. `alerts` are the ones of the SMN, `speed` the one chosen for the road and `hour` the one to leave, if any. */
async function asked(seen = data, list = towns, { alerts = null, note = null, speed = '', hour = '', reloaded = false } = {}) {
  const reset = () => { for (const id of ['trip-from', 'trip-to', 'trip-time']) nodes[id].value = '' }
  const nodes = { 'trip-ask': Object.assign(fake('form'), { elements: { speed: { value: speed } }, reset }) }
  const way = wayBack(reloaded)
  let shown = 0
  let watched = null
  let drawn = null
  const gone = []
  document.getElementById = (id) => (nodes[id] ??= fake('div'))
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ code: 'Ok', routes: [route] }) })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { geolocation: { watchPosition: (call) => { watched = call; return 1 }, clearWatch: (id) => gone.push(id) } } })
  const panel = tripPanel({
    element: fake, icon: () => fake('svg'), row: ({ title, open }) => Object.assign(fake('li', title), { open }),
    credits: () => fake('p', 'Es una estimación'), loudButton: () => fake('button'), nearest: () => list[1],
    towns: () => list, data: () => seen, noData: () => true, alerts: () => alerts, alertsNote: () => note,
    draw: (lines) => { drawn = lines }, mark: () => {}, go: () => {}, lead: () => {}, changed: () => {}, show: () => { shown += 1 },
  })
  panel.propose(list[0])
  nodes['trip-to'].value = 'Destino'
  nodes['trip-to'].on.input()
  nodes['trip-to-found'].kids[0].open()
  document.getElementById('trip-later').checked = Boolean(hour)
  document.getElementById('trip-time').value = hour
  nodes['trip-ask'].on.submit({ preventDefault: () => {} })
  await new Promise(setImmediate)
  const send = (coords) => watched({ coords })
  return { nodes, panel, gone, send, way, shown: () => shown, answer: nodes['trip-answer'], told: () => nodes['trip-answer'].innerHTML, hours: () => drawn.features.filter(({ properties }) => properties.kind === 'hour').map(({ properties }) => properties.text) }
}

/** The same, with the car followed from km 50, and how to move it and the clock. */
async function followedAt50(seen, list, more) {
  const { panel, answer, send, told } = await asked(seen, list, more)
  answer.find('Seguir con GPS').on.click()
  const at = (km) => {
    const [longitude, latitude] = place(km)
    send({ latitude, longitude, accuracy: 20 })
  }
  const after = (minutes, km) => {
    mock.timers.tick(minutes * MIN)
    at(km)
  }
  at(50)
  const alarms = () => panel.alarms(Date.now())
  return { after, alarms, titles: () => alarms().map(({ title }) => title), told, answer }
}

const COMING = 'Una tormenta con rayos va hacia el lugar donde está el auto'

test('a car that stands is warned of a storm that comes from behind, until it leaves', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50()
  car.after(1, 50.1) // the noise of the GPS
  car.after(1, 50)
  assert.deepEqual(car.titles(), [])
  car.after(1, 50.1)
  assert.deepEqual(car.titles(), [COMING])
  assert.ok(car.told().includes(COMING))
  assert.ok(!car.told().includes('No se ven tormentas'))
  car.after(1, 52)
  assert.deepEqual(car.titles(), [])
  assert.ok(car.told().includes('No se ven tormentas'))
})

test('a car that sends no more places counts as standing where it was', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50()
  mock.timers.tick(3 * MIN)
  assert.deepEqual(car.titles(), [COMING])
  const [first] = car.alarms()
  mock.timers.tick(15 * MIN) // the planned car would be 25 km further: the alarm that was closed must not call again
  assert.ok(isSame(car.alarms()[0], first))
})

test('a storm that is less urgent for a standing car does not take the headline from the road', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  // Behind, a slow one that is late to reach km 50. At km 90, one that stays: the road meets it.
  const car = await followedAt50(weather(stormAt(0, 35), stormAt(90, 0)))
  for (const km of [50, 50, 50]) car.after(1, km)
  const wait = car.alarms().find(({ waits }) => waits)
  assert.equal(wait.level, 'orange')
  assert.ok(car.told().includes('<h2>Riesgo de tormenta con rayos</h2>'))
  assert.ok(!car.told().includes(COMING))
  assert.ok(wait.odds && !car.told().includes(wait.odds))
})

/** The alarms that still call after the person closes the first one. */
const afterClosing = (alarms) => alarms.filter((one) => !wasTold(one, [{ ...alarms[0], at: Date.now() }], Date.now() - 1))

test('two storms far apart on one stretch call each by itself, and both say where the stretch ends', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50(weather(stormAt(70, 0), stormAt(120, 0)))
  const [near, far, ...more] = car.alarms()
  assert.deepEqual([more, afterClosing(car.alarms()).map(({ road }) => road)], [[], [far.road]])
  assert.ok(far.road[0] > near.road[0] && far.road[1] === near.road[1])
  assert.equal(far.text.split('.')[0], near.text.split('.')[0]) // when the car would be out of it
  assert.equal(car.told().match(/Tormenta con rayos</g).length, 1) // the list still tells one stretch
})

test('lightning without a storm of its own calls apart from a storm far from it', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50(weather(lightningAt(70), stormAt(140, 0)))
  const [, far, ...more] = car.alarms()
  assert.deepEqual([more, afterClosing(car.alarms()).map(({ road }) => road)], [[], [far.road]])
})

test('closing the alarm of a standing car closes the one of the road about the same storm', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  for (const storm of [stormAt(50, 0), lightningAt(50)]) {
    const car = await followedAt50(weather(storm))
    for (const km of [50, 50, 50]) car.after(1, km)
    assert.deepEqual(car.alarms().map(({ waits }) => Boolean(waits)), [true, false])
    assert.deepEqual(afterClosing(car.alarms()), [])
  }
})

test('a closed alarm stays closed when the next image gives or takes the storm of its lightning', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  // The cloud of a storm whose point is 70 km from the lightning that it covers, as large ones are.
  const [lon, lat] = place(70)
  const cloud = { ...stormAt(140, 0).cell, area: [[lat, lon]] }
  for (const [before, after] of [[[], [cloud]], [[cloud], []]]) {
    const seen = { ...weather(lightningAt(70)), cells: before }
    const car = await followedAt50(seen)
    const [told] = car.alarms()
    seen.cells = after
    car.after(1, 50.1)
    assert.ok(isSame(car.alarms()[0], told))
  }
})

test('two storms close to each other call once', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50(weather(stormAt(70, 0), stormAt(90, 0)))
  assert.equal(car.alarms().length, 1)
})

test('without data the panel says that nobody knows, and the car can still be followed', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50(null)
  for (const km of [50, 50, 50]) car.after(1, km)
  assert.ok(car.told().includes('<h2>Sin datos: no se sabe si hay tormentas</h2>'))
  assert.ok(car.answer.find('Cambiar el viaje') && car.answer.find('Dejar de seguir'))
  assert.deepEqual(car.titles(), [])
})

test('a car that keeps driving is not warned of what it leaves behind', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50()
  for (const km of [52, 54, 56, 58, 60]) car.after(1, km)
  assert.deepEqual(car.titles(), [])
  assert.ok(car.told().includes('No se ven tormentas'))
})

test('the hours of what is left follow the pace of the car, and not only its place', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  /** The minutes that are left after 40 at this speed. */
  const after40 = async (kmh) => {
    mock.timers.setTime(NOW)
    const car = await followedAt50()
    for (let km = 51; km <= 50 + (kmh * 2) / 3; km++) car.after(60 / kmh, km)
    const [, h, m] = car.told().match(/Faltan \d+ km, unas (\d) h(?: (\d+) min)?\./)
    return h * 60 + Number(m ?? 0)
  }
  assert.equal(await after40(100), 170)
  // At the pace of the road they would be 160 and 180.
  const [fast, slow] = [await after40(125), await after40(80)]
  assert.ok(fast >= 125 && fast <= 140, `${fast}`)
  assert.ok(slow >= 210 && slow <= 230, `${slow}`)
})

test('the chosen speed tells the hours before leaving, and the car itself once it is followed', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { told: untouched } = await asked(weather()) // without choosing, the hours of OSRM
  assert.match(untouched(), /<b>21:17<\/b><i><\/i><span>Destino<small>400 km a 100 km\/h de promedio, unas 4 h\.</)
  for (const [speed, arrives, length] of [['80', '22:17', 'unas 5 h'], ['90', '21:43', 'unas 4 h 25 min'], ['100', '21:17', 'unas 4 h']]) {
    const { told, hours } = await asked(weather(), towns, { speed })
    assert.ok(told().includes(`<b>${arrives}</b><i></i><span>Destino<small>400 km a ${speed} km/h de promedio, ${length}.<`), `${speed}: ${told()}`)
    assert.equal(hours().at(-1), arrives) // and over the road
  }
  mock.timers.setTime(NOW)
  const car = await followedAt50(weather(), towns, { speed: '80' })
  for (let km = 51; km <= 130; km++) car.after(0.5, km) // at 120 km/h
  assert.ok(!car.told().includes('de promedio'))
  const [, h, m] = car.told().match(/Faltan \d+ km, unas (\d) h(?: (\d+) min)?\./)
  const left = h * 60 + Number(m ?? 0) // 270 km: 135 minutes at 120 km/h, and 202 at 80
  assert.ok(left >= 130 && left <= 150, `${left}`)
})

test('a trip that leaves Argentina does not say that there are no alerts', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const [from, to] = towns
  const out = [from, { ...to, properties: { ...to.properties, country: 'BR', province: 'Paraná' } }]
  const car = await followedAt50(data, out)
  assert.ok(car.told().includes('El SMN solo emite alertas para Argentina.'))
  assert.ok(!car.told().includes('Sin alertas del SMN'))
})

/** An alert of the SMN over the road between two kilometres, for the whole night. */
const alertOver = (from, to, level = 'yellow') => {
  const [[w], [e]] = [place(from), place(to)]
  return { short: false, level, from_utc: '2026-12-23T18:00:00Z', to_utc: '2026-12-24T09:00:00Z', text: 'Granizo', areas: [[[w, -33], [e, -33], [e, -31], [w, -31], [w, -33]]], sources: [level] }
}
/** What is read without unfolding anything. */
const inView = (answer) => answer.kids.filter((kid) => !kid.hidden).map((kid) => kid.outerHTML).join('')

/** The colour of the sign that heads the answer. */
const signOf = (answer) => answer.find('head').kids[0].dataset.risk

test('the answer starts with the storm and its hours, and does not push to leave', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { answer } = await asked(weather(stormAt(30, 0)))
  assert.match(inView(answer), /<h2>Riesgo de tormenta con rayos<\/h2><p><b>17:\d\d a 17:\d\d\.<\/b> Conviene esperar\.</)
  assert.ok(!inView(answer).includes('km de Origen')) // the map tells where
  assert.deepEqual([answer.find('Seguir con GPS').className, signOf(answer)], ['', 'red'])
  const { answer: calm } = await asked(weather())
  assert.deepEqual([calm.find('Seguir con GPS').className, signOf(calm)], ['primary', 'none'])
  // With the car on its way, how long it takes.
  const car = await followedAt50(weather(stormAt(100, 0)))
  assert.match(inView(car.answer), /<h2>Riesgo de tormenta con rayos<\/h2><p><b>En unos \d+ min\.<\/b> Conviene esperar bajo techo\.</)
})

/** The words that say how the trip is, without the buttons. */
const wordsIn = (answer) => answer.kids.filter((kid) => !kid.hidden && kid.className !== 'acts')
  .flatMap((kid) => (kid.className === 'head' ? kid.kids.slice(0, 2) : kid)).map((kid) => kid.outerHTML.replace(/<[^>]+>/g, ' ')).join(' ').match(/\S+/g).length

test('the answer is read at a glance', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  for (const seen of [weather(), weather(stormAt(30, 0)), weather(stormAt(70, 0)), null]) {
    const { answer } = await asked(seen)
    assert.ok(wordsIn(answer) <= 20, `${wordsIn(answer)}: ${inView(answer)}`)
  }
})

test('a followed car reads that the page warns only while it is on the screen, and how old its place is only without GPS', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { answer, panel, send } = await asked(weather())
  assert.ok(!inView(answer).includes('quien acompaña'))
  answer.find('Seguir con GPS').on.click()
  const [longitude, latitude] = place(50)
  send({ latitude, longitude, accuracy: 20 })
  assert.match(inView(answer), /<p>Yunque solo avisa si está en pantalla\. Conviene que mire quien acompaña\.</)
  mock.timers.tick(6 * MIN)
  panel.draw()
  assert.match(inView(answer), /Sin GPS desde las 17:17: horarios estimados\. Yunque solo avisa/)
})

test('a few flashes on the way tell their hours and their place, without red and without an alarm', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const few = (km) => [...place(km), 1, 0, 0]
  const { answer, panel } = await asked({ ...weather(), lightning: [few(30)] })
  assert.match(inView(answer), /<h2>Podrían llegar rayos al camino<\/h2><p><b>17:\d\d a 17:\d\d\.<\/b> Por ahora son pocos\./)
  assert.ok(wordsIn(answer) <= 20)
  assert.deepEqual([panel.level(), signOf(answer)], ['', undefined])
  assert.equal(answer.find('Seguir con GPS').className, '')
  answer.find('Más datos').on.click()
  assert.match(inView(answer), /<b>17:\d\d<\/b>.{0,40}<span>Podrían llegar rayos<small>Hasta las 17:\d\d, a \d+ km de Origen\.</)
  assert.deepEqual((await followedAt50({ ...weather(), lightning: [few(70)] })).alarms(), [])
  // With a storm too, the headline is of the storm, and the list tells both.
  const both = await asked({ ...weather(), lightning: [[...place(5), 90, 0, 0], few(62)] })
  assert.match(inView(both.answer), /<h2>Riesgo de tormenta con rayos</)
  assert.match(both.told(), /Tormenta con rayos<.*Podrían llegar rayos</)
})

test('a storm that goes on past what can be seen is told without an end', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { answer } = await asked(weather(stormAt(70, 0)))
  assert.match(inView(answer), /<b>Desde las 17:\d\d\.<\/b> Conviene esperar\./)
  answer.find('Más datos').on.click()
  assert.match(inView(answer), /<b>17:\d\d<\/b>.{0,40}<span>Tormenta con rayos<small>A \d+ km de Origen\.</)
  assert.ok(answer.find(/^Ver en el mapa la tormenta de las 17:\d\d$/))
})

test('"Seguir con GPS" calls only when no storm is seen, and is not there for another hour or a trip that ended', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const button = async (seen, hour) => (await asked(seen, towns, { hour })).answer.find('Seguir con GPS')?.className ?? null
  assert.equal(await button(weather(), '17:15'), 'primary')
  assert.equal(await button(null, '17:15'), '') // nobody knows
  for (const hour of ['17:45', '23:30', '12:30']) assert.equal(await button(weather(), hour), null, hour)
})

/** A storm with lightning 200 km south of km 200: it is not met, and it is not far either. */
const ASIDE = (() => {
  const [lon, lat] = destination(place(200)[1], place(200)[0], 180, 200)
  const { cell, ...storm } = stormAt(200, 0)
  return { ...storm, cell: { ...cell, lat, lon, area: [[lat, lon]] }, core: [0, 90, 180, 270, 360].map((b) => destination(lat, lon, b, 4)), lightning: [lon, lat, 90, 0, 0] }
})()

test('without a storm around nor an alert, the answer is that there is none on the way', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await asked(weather())
  assert.match(car.told(), /<h2>Sin tormentas en el camino<\/h2>/)
  assert.deepEqual(car.hours(), ['17:17', '21:17'])
  assert.equal(car.answer.find('tile').dataset.risk, 'none')
  car.answer.find('Más datos').on.click()
  assert.ok(!car.told().includes('Desde acá no se sabe'))
  assert.match(car.told(), /hasta una hora adelante/)
  assert.ok(!car.told().includes('por tormentas en el camino')) // already told in the title
  // Nobody says so if the SMN has an alert there, if it could not be read or if it does not speak about that place.
  const abroad = [towns[0], { ...towns[1], properties: { ...towns[1].properties, country: 'UY' } }]
  for (const [list, more] of [[towns, { alerts: { alerts: [alertOver(120, 180)] } }], [towns, { note: 'Sin alertas nuevas' }], [abroad, {}]]) {
    assert.match((await asked(weather(), list, more)).told(), /No se ven tormentas con rayos hasta las 18:00/)
  }
  assert.match((await asked(weather(ASIDE))).told(), /Hay una tormenta a unos 200 km: conviene volver a mirar\./)
})

test('over the road goes until when it can be seen, and nothing more when nobody can say', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  assert.deepEqual((await asked(weather(ASIDE))).hours(), ['18:00\nno se sabe', '17:17', '21:17'])
  assert.deepEqual((await asked(null)).hours(), ['17:17', '21:17'])
})

test('where the estimate ends does not sound like a storm', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { answer } = await asked(weather(ASIDE))
  answer.find('Más datos').on.click()
  assert.match(inView(answer), /<b>18:00<\/b><i><\/i><span>Desde acá no se sabe<\/span></)
  assert.ok(!inView(answer).includes('se ven las tormentas'))
})

test('the worst alert is in view without the hours of the car, which are not its own, and the others in "Más datos"', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { answer } = await asked(weather(), towns, { alerts: { alerts: [alertOver(120, 180), alertOver(250, 300, 'orange')] } })
  assert.match(inView(answer), /Alerta naranja del SMN, y 1 más/)
  assert.ok(!inView(answer).includes('Granizo'))
  answer.find('Más datos').on.click()
  assert.equal(inView(answer).match(/<small>Vigente hasta las 06:00 de mañana\. Granizo\.</g).length, 2)
  // Two of the same colour are one line of the list.
  const { answer: both } = await asked(weather(), towns, { alerts: { alerts: [alertOver(120, 180), { ...alertOver(250, 300), text: 'Ráfagas' }] } })
  both.find('Más datos').on.click()
  assert.equal(both.find('full').innerHTML.match(/Alerta amarilla del SMN</g).length, 1)
  assert.ok(!both.innerHTML.includes('más<')) // and neither is one more
  assert.match(inView(both), /<small>Vigente hasta las 06:00 de mañana\. Granizo y ráfagas\.</)
})

test('a very short term notice comes before an alert of a worse colour', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const notice = { ...alertOver(20, 60), short: true }
  const { answer } = await asked(weather(), towns, { alerts: { alerts: [alertOver(120, 180, 'red'), notice] } })
  assert.match(inView(answer), /Aviso del SMN a muy corto plazo, y 1 más/)
})

test('that the alerts could not be read is never folded', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { answer } = await asked(weather(), towns, { note: 'No se pudieron leer las alertas del SMN.' })
  assert.ok(inView(answer).includes('No se pudieron leer las alertas del SMN.'))
  assert.ok(!answer.innerHTML.includes('Sin alertas del SMN'))
})

test('"Más datos" stays open when the answer is told again', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { answer, panel } = await asked(weather())
  answer.find('Más datos').on.click()
  mock.timers.tick(20 * MIN)
  panel.draw()
  assert.equal(answer.find('Más datos').ariaExpanded, 'true')
  assert.ok(inView(answer).includes('400 km'))
})

test('the trip can leave from the town closest to the device, which is asked only once', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { nodes, gone, send } = await asked()
  nodes['trip-from'].value = ''
  nodes['trip-here'].on.click()
  send({ latitude: -32, longitude: -60, accuracy: 20 })
  assert.equal(nodes['trip-from'].value, 'Destino, Córdoba')
  assert.equal(gone.length, 1)
  // What the person writes meanwhile stays.
  nodes['trip-here'].on.click()
  nodes['trip-from'].value = 'Ros'
  send({ latitude: -32, longitude: -60, accuracy: 20 })
  assert.equal(nodes['trip-from'].value, 'Ros')
})

test('an error of the form is told apart from the small print, on its field, until it is mended', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { nodes, answer } = await asked(weather())
  answer.find('Cambiar el viaje').on.click()
  const submit = () => nodes['trip-ask'].on.submit({ preventDefault: () => {} })
  const help = () => [nodes['trip-help'].textContent, nodes['trip-help'].className, ...['trip-from', 'trip-to', 'trip-time'].map((id) => nodes[id].ariaInvalid)]
  const fine = ['', null, null, null]
  assert.deepEqual(help().slice(1), fine)
  const write = (side, text) => { nodes[`trip-${side}`].value = text; nodes[`trip-${side}`].on.input() }
  write('to', 'Dest')
  submit()
  assert.deepEqual(help(), ['Elegir el destino de la lista.', 'wrong', null, 'true', null])
  write('to', 'Destino')
  assert.deepEqual(help().slice(1), fine)
  nodes['trip-to-found'].kids[0].open()
  write('from', '')
  submit()
  assert.deepEqual(help(), ['Elegir el origen de la lista.', 'wrong', 'true', null, null])
  write('from', 'Origen')
  nodes['trip-from-found'].kids[0].open()
  nodes['trip-later'].checked = true
  nodes['trip-time'].value = ''
  submit()
  assert.deepEqual(help(), ['Elegir la hora de salida.', 'wrong', null, null, 'true'])
  nodes['trip-ask'].on.change()
  assert.deepEqual(help().slice(1), fine)
  // One that is of no field.
  nodes['trip-later'].checked = false
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ code: 'NoRoute' }) })
  submit()
  await new Promise(setImmediate)
  assert.deepEqual(help().slice(1), ['wrong', null, null, null])
  assert.match(help()[0], /No se encontró un camino/)
})

test('another hour has to be given, and "Ahora" does not use it', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { nodes, answer } = await asked(weather())
  const ask = async (later, hour) => {
    answer.find('Cambiar el viaje').on.click()
    document.getElementById('trip-later').checked = later
    document.getElementById('trip-time').value = hour
    nodes['trip-ask'].on.submit({ preventDefault: () => {} })
    await new Promise(setImmediate)
  }
  await ask(true, '')
  assert.equal(nodes['trip-help'].textContent, 'Elegir la hora de salida.')
  await ask(true, '17:30')
  assert.ok(answer.innerHTML.includes('17:30'))
  await ask(false, '17:30')
  assert.ok(!answer.innerHTML.includes('17:30') && answer.innerHTML.includes('17:17'))
})

const townsOf = (nodes) => ['trip-from', 'trip-to'].map((id) => nodes[id].value)
const BOTH = ['Origen, Córdoba', 'Destino, Córdoba']

test('"Finalizar" leaves nothing of the trip, and nothing to go back to', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { nodes, panel, answer, way } = await asked(weather())
  assert.deepEqual([townsOf(nodes), way.at], [BOTH, 1])
  answer.find('Finalizar').on.click()
  assert.deepEqual([townsOf(nodes), panel.name(), way.at], [['', ''], null, 0])
  assert.deepEqual([nodes['trip-answer'].hidden, nodes['trip-ask'].hidden], [true, false])
  // The towns are forgotten, and not only their names.
  nodes['trip-ask'].on.submit({ preventDefault: () => {} })
  assert.equal(nodes['trip-help'].textContent, 'Elegir el origen de la lista.')
})

test('with the car followed "Finalizar" asks once more, for 5 seconds', async (t) => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW })
  t.after(() => mock.timers.reset())
  const { panel, answer, gone, told } = await asked(weather())
  answer.find('Seguir con GPS').on.click()
  answer.find('Finalizar').on.click()
  assert.deepEqual([panel.isFollowing(), told().includes('¿Finalizar?'), answer.find('Finalizar')], [true, true, undefined])
  mock.timers.tick(4999)
  assert.ok(answer.find('¿Finalizar?'))
  mock.timers.tick(1)
  assert.ok(answer.find('Finalizar') && !told().includes('¿Finalizar?'))
  answer.find('Finalizar').on.click()
  answer.find('¿Finalizar?').on.click()
  assert.deepEqual([panel.isFollowing(), panel.name(), gone.length], [false, null, 1])
})

test('what was asked is over when the car is not followed any more', async (t) => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW })
  t.after(() => mock.timers.reset())
  const { panel, answer } = await asked(weather())
  answer.find('Seguir con GPS').on.click()
  answer.find('Finalizar').on.click()
  answer.find('Dejar de seguir').on.click()
  assert.ok(answer.find('Finalizar'))
  answer.find('Seguir con GPS').on.click()
  answer.find('Finalizar').on.click()
  assert.ok(panel.isFollowing()) // it asks again
})

test('the way back of the phone goes from the trip to its question, and then out of Yunque', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { nodes, panel, way, shown } = await asked(weather())
  way.press()
  assert.deepEqual([way.at, panel.name(), townsOf(nodes), shown()], [0, null, BOTH, 1])
  // Again with the same trip, and with "Cambiar": each trip is one step, never two.
  nodes['trip-ask'].on.submit({ preventDefault: () => {} })
  await new Promise(setImmediate)
  assert.equal(way.at, 1)
  nodes['trip-answer'].find('Cambiar el viaje').on.click()
  assert.deepEqual([way.at, townsOf(nodes)], [0, BOTH])
  way.press()
  assert.deepEqual([way.at, shown()], [-1, 1])
})

test('a page that is loaded again has no trip, and no step of one', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const { nodes, way } = await asked(weather(), [...towns].reverse(), { reloaded: true }) // no answer: the origin is the destination
  assert.deepEqual([nodes['trip-ask'].hidden, way.at], [undefined, 0])
})

test('with the car followed the first way back only asks', async (t) => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW })
  t.after(() => mock.timers.reset())
  const { nodes, panel, answer, way, shown } = await asked(weather())
  answer.find('Seguir con GPS').on.click()
  way.press()
  assert.deepEqual([way.at, panel.isFollowing(), shown()], [1, true, 1])
  assert.ok(answer.find('¿Finalizar?'))
  mock.timers.tick(5000)
  way.press()
  assert.ok(panel.isFollowing()) // too late: it asks again
  way.press()
  assert.deepEqual([way.at, panel.isFollowing(), panel.name(), townsOf(nodes)], [0, false, null, BOTH])
})
