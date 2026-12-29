/** The two maps of the page: grey without relief, and light with relief. No DOM here. */

const TILES = 'https://tiles.openfreemap.org' // OpenStreetMap data, free and without a key
const HEIGHTS = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp' // elevation, free and without a key
const AREA = [[-76, -20], [-47, -20], [-47, -56], [-76, -56]]
const NOTHING = { type: 'FeatureCollection', features: [] }
export const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

/** From here on the map shows a region and not the country, and there is room for the airports. */
export const NEAR_ZOOM = 5.5

/** The colours of the alerts of the SMN, the same on both maps. */
export const RISK = { yellow: '#ffd60a', orange: '#ff8a1f', red: '#ff3b30' }

export const THEMES = {
  dark: {
    land: '#44484e', water: '#303338', country: '#9da2aa', state: '#787d85', road: '#565b62', river: '#363a40',
    label: '#f1efe9', region: '#c3c7cc', halo: '#1f2124', move: '#7fe3ff', edge: '#17181b', chosen: '#ffffff', flash: '#cdbcff', sky: 0.9,
    cloud: 0.95, cloudLight: 1, border: '#1f2328',
  },
  relief: {
    land: '#e4e8df', water: '#b9cbd6', country: '#5d6167', state: '#8b8f8d', road: '#c2c1b8', river: '#a9c0cd',
    label: '#1d2125', region: '#50555a', halo: '#f7f8f5', move: '#0b4fa8', edge: '#ffffff', chosen: '#e0006c', flash: '#5b3da8', sky: 0.85,
    cloud: 0.92, cloudLight: 0.45, border: '#23282d',
  },
}

// Low plains, sierras (Córdoba reaches 2800 m) and Andes. Pale, so that the storms keep the strong colours.
const HEIGHT_COLOURS = [
  -50, '#dfe7dc', 100, '#dfe5d6', 300, '#d6dcc6', 600, '#cbcdb1', 1000, '#bdb799', 1700, '#aa9e83', 2600, '#978a78', 3800, '#a9a29b', 5200, '#f2f2f0',
]

const byLevel = (intense, strong, moderate) => ['match', ['get', 'level'], 'intense', intense, 'strong', strong, moderate]
/** The arrows and circles of cells without flashes are dimmed; their point is hollow instead. */
const dimmed = (opacity) => ['*', opacity, ['case', ['get', 'quiet'], 0.65, 1]]
const NAME = ['coalesce', ['get', 'name:es'], ['get', 'name:latin'], ['get', 'name']]
const isDanger = ['match', ['get', 'what'], ['storm', 'may'], true, false]
const isClass = (...names) => ['match', ['get', 'class'], names, true, false]
const isShape = (name) => ['==', ['geometry-type'], name]
const LARGE = ['any', ['==', ['get', 'capital'], 1], ['>=', ['get', 'people'], 290000]]
/** Size of the name of a large city, a medium one and a small one. */
const bySize = (large, medium, small) => ['case', LARGE, large, ['>=', ['get', 'people'], 50000], medium, small]
/** Fewer names from afar, so that they do not cover the storms. From zoom 7 on, all of them that fit. */
const PEOPLE_BY_ZOOM = ['step', ['zoom'], 150000, 5, 50000, 6, 8000, 7, 0]

/** Thinner with the whole country in view. */
const byZoom = (far, near) => ['interpolate', ['linear'], ['zoom'], 4, far, 7, near]

const isPlace = isClass('city', 'town', 'village')
/** Places of the base map that are not in our list of cities, which are mostly villages. */
export const unlisted = ({ features }) => [
  'all', isClass('town', 'village'), ['>', ['distance', { type: 'MultiPoint', coordinates: features.map((city) => city.geometry.coordinates) }], 2500],
]

const besidePoint = {
  'icon-image': 'town', 'icon-size': 0.9, 'icon-allow-overlap': true,
  // The name moves around the point until it covers neither a cell nor the tip of an arrow.
  'text-variable-anchor': ['left', 'right', 'bottom', 'top', 'bottom-left', 'bottom-right', 'top-left', 'top-right'],
  'text-radial-offset': 0.6, 'text-justify': 'auto', 'text-padding': 2,
}

/** Where an hour goes beside a road, in ems from it: for each lean of the road, see leanOf in trip.js, every side but its own two, and
    then the best two again from farther, as the triangle of an alert may be on the road itself. */
const SIDES = {
  left: [1.3, 0], right: [-1.3, 0], top: [0, 1.2], bottom: [0, -1.2],
  'top-left': [1, 0.9], 'top-right': [-1, 0.9], 'bottom-left': [1, -0.9], 'bottom-right': [-1, -0.9],
}
const besideRoad = (...sides) => ['literal', [...sides.flatMap((side) => [side, SIDES[side]]), ...sides.slice(0, 2).flatMap((side) => [side, SIDES[side].map((ems) => ems * 2.2)])]]

/** What talks about storms: the view of the clouds hides it, so that the two never compete. */
const STORMS = new Set(['cores', 'zones', 'airports', 'risks', 'risk-area', 'route', 'arrows', 'cells'])

/** One of the two maps, with the storms or with the clouds. The four have the same layers, so changing one for another only repaints.
    The pictures of the clouds are white: the light map darkens them, and the borders go over them in black.
    `strength` fades the picture of the storms. That of the clouds does not fade: a faint cloud there is an unlikely one. */
export function mapStyle(theme, cloudy = false, strength = 1) {
  const c = THEMES[theme]
  const visibility = theme === 'relief' ? 'visible' : 'none'
  const base = (id, type, sourceLayer, rest) => ({ id, type, source: 'base', 'source-layer': sourceLayer, ...rest })
  const names = (id, sourceLayer, rest, layout, paint) => base(id, 'symbol', sourceLayer, {
    ...rest,
    layout: { 'text-field': NAME, 'text-font': ['Noto Sans Regular'], 'text-max-width': 8, ...layout },
    paint: { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 1.6, ...paint },
  })
  const arrow = { type: 'line', source: 'arrows', filter: isShape('LineString') }

  return {
    version: 8,
    glyphs: `${TILES}/fonts/{fontstack}/{range}.pbf`,
    sources: {
      base: { type: 'vector', url: `${TILES}/planet` },
      heights: {
        type: 'raster-dem', tiles: [HEIGHTS], tileSize: 512, encoding: 'terrarium', maxzoom: 9,
        attribution: '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">© Mapterhorn</a>',
      },
      cities: { type: 'geojson', data: 'cities.json', attribution: '<a href="https://www.geonames.org/" target="_blank" rel="noopener">GeoNames</a>' },
      sky: { type: 'image', url: BLANK, coordinates: AREA },
      cores: { type: 'geojson', data: NOTHING },
      zones: { type: 'geojson', data: NOTHING },
      airports: { type: 'geojson', data: NOTHING },
      risks: { type: 'geojson', data: NOTHING },
      'risk-area': { type: 'geojson', data: NOTHING },
      route: { type: 'geojson', data: NOTHING },
      trip: { type: 'geojson', data: NOTHING },
      arrows: { type: 'geojson', data: NOTHING },
      cells: { type: 'geojson', data: NOTHING },
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': c.land } },
      { id: 'heights', type: 'color-relief', source: 'heights', layout: { visibility }, paint: { 'color-relief-color': ['interpolate', ['linear'], ['elevation'], ...HEIGHT_COLOURS] } },
      {
        id: 'shade', type: 'hillshade', source: 'heights', layout: { visibility },
        paint: { 'hillshade-exaggeration': 0.55, 'hillshade-shadow-color': '#4d4a3f', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#6f6a5a' },
      },
      base('water', 'fill', 'water', { paint: { 'fill-color': c.water } }),
      base('river', 'line', 'waterway', { minzoom: 7, filter: isClass('river'), paint: { 'line-color': c.river, 'line-width': 1.2 } }),
      base('road', 'line', 'transportation', {
        minzoom: 7, filter: isClass('motorway', 'trunk', 'primary'),
        paint: { 'line-color': c.road, 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.8, 11, 2.5] },
      }),
      { id: 'sky', type: 'raster', source: 'sky', paint: { 'raster-fade-duration': 0, 'raster-opacity': cloudy ? c.cloud : c.sky * strength, 'raster-brightness-max': cloudy ? c.cloudLight : 1 } },
      base('state-line', 'line', 'boundary', {
        filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
        paint: { 'line-color': cloudy ? c.border : c.state, 'line-width': 1, 'line-dasharray': [3, 2] },
      }),
      base('country-line', 'line', 'boundary', {
        filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
        paint: { 'line-color': cloudy ? c.border : c.country, 'line-width': 1.3 },
      }),

      { id: 'zone', type: 'fill', source: 'zones', paint: { 'fill-color': c.move, 'fill-opacity': dimmed(byLevel(0.14, 0.11, 0.06)) } },
      { id: 'zone-halo', type: 'line', source: 'zones', paint: { 'line-color': c.edge, 'line-width': 3.2, 'line-opacity': dimmed(byLevel(0.6, 0.45, 0.25)) } },
      { id: 'zone-edge', type: 'line', source: 'zones', paint: { 'line-color': c.move, 'line-width': 1.2, 'line-opacity': dimmed(byLevel(0.85, 0.7, 0.5)) } },
      // Only a line, above the circles: what is inside is the part of the image that matters most.
      { id: 'core-halo', type: 'line', source: 'cores', layout: { 'line-join': 'round' }, paint: { 'line-color': c.edge, 'line-width': byZoom(2.6, 3.8) } },
      { id: 'core', type: 'line', source: 'cores', layout: { 'line-join': 'round' }, paint: { 'line-color': c.flash, 'line-width': byZoom(1.1, 1.7) } },
      { id: 'airport', type: 'symbol', source: 'airports', minzoom: NEAR_ZOOM, layout: { 'icon-image': ['get', 'sign'], 'symbol-sort-key': ['match', ['get', 'sign'], 'fog', 2, 'storm', 1, 0], 'icon-size': ['interpolate', ['linear'], ['zoom'], NEAR_ZOOM, 0.85, 7, 1.1], 'icon-allow-overlap': true } },
      // The area of the alert that was touched, or of the chosen place. Only a line: a fill would be taken for a cloud.
      { id: 'risk-halo', type: 'line', source: 'risk-area', layout: { 'line-join': 'round' }, paint: { 'line-color': '#14161a', 'line-width': 4.5, 'line-opacity': 0.6 } },
      { id: 'risk-area', type: 'line', source: 'risk-area', layout: { 'line-join': 'round' }, paint: { 'line-color': ['match', ['get', 'level'], 'red', RISK.red, 'orange', RISK.orange, RISK.yellow], 'line-width': 2 } },
      // The road of a trip: solid as far as the storms can be seen, dashed after it, and red where one could be met.
      { id: 'trip-halo', type: 'line', source: 'trip', filter: isShape('LineString'), layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': c.edge, 'line-width': ['match', ['get', 'kind'], 'storm', 9, 6.5], 'line-opacity': 0.75 } },
      { id: 'trip-later', type: 'line', source: 'trip', filter: ['==', ['get', 'kind'], 'later'], layout: { 'line-join': 'round' }, paint: { 'line-color': c.label, 'line-width': 2.5, 'line-dasharray': [1.5, 1.5] } },
      { id: 'trip', type: 'line', source: 'trip', filter: ['match', ['get', 'kind'], ['past', 'seen'], true, false], layout: { 'line-join': 'round' }, paint: { 'line-color': ['match', ['get', 'kind'], 'past', c.region, c.label], 'line-width': 3.5 } },
      { id: 'trip-storm', type: 'line', source: 'trip', filter: ['==', ['get', 'kind'], 'storm'], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': RISK.red, 'line-width': 5.5 } },
      { id: 'trip-end', type: 'circle', source: 'trip', filter: ['==', ['get', 'kind'], 'end'], paint: { 'circle-radius': 5.5, 'circle-color': c.label, 'circle-stroke-color': c.edge, 'circle-stroke-width': 2.5 } },
      // Where the chosen cell came from: dashed, with a point per image. Where it goes is the solid arrow.
      { id: 'route-halo', type: 'line', source: 'route', filter: isShape('LineString'), paint: { 'line-color': c.edge, 'line-width': 5, 'line-opacity': 0.6 } },
      { id: 'route', type: 'line', source: 'route', filter: isShape('LineString'), paint: { 'line-color': c.chosen, 'line-width': 2, 'line-dasharray': [2, 1.5] } },
      { id: 'route-point', type: 'circle', source: 'route', filter: isShape('Point'), paint: { 'circle-radius': 3, 'circle-color': c.chosen, 'circle-stroke-color': c.edge, 'circle-stroke-width': 1.5 } },
      { ...arrow, id: 'arrow-halo', paint: { 'line-color': c.edge, 'line-width': byLevel(6, 5, 3.5), 'line-opacity': dimmed(0.7) } },
      { ...arrow, id: 'arrow', paint: { 'line-color': c.move, 'line-width': byLevel(3, 2.5, 1.5), 'line-opacity': dimmed(1) } },
      {
        id: 'cell', type: 'circle', source: 'cells',
        paint: {
          'circle-radius': byLevel(7.5, 5.5, 4), 'circle-stroke-width': 2,
          'circle-color': ['case', ['get', 'quiet'], c.edge, c.move], 'circle-stroke-color': ['case', ['get', 'quiet'], c.move, c.edge],
        },
      },
      // Around the chosen cell and the one under the mouse.
      { id: 'cell-ring', type: 'circle', source: 'cells', filter: ['==', ['get', 'id'], ''], paint: { 'circle-radius': 14, 'circle-opacity': 0, 'circle-stroke-color': c.chosen, 'circle-stroke-width': 2.5 } },

      // Names: the last layer gets its place first, so cities win over provinces and countries.
      names('state', 'place', { minzoom: 4.5, maxzoom: 7.5, filter: isClass('state') },
        { 'text-transform': 'uppercase', 'text-letter-spacing': 0.12, 'text-size': 10.5 }, { 'text-color': c.region }),
      names('country', 'place', { maxzoom: 6, filter: isClass('country') },
        { 'text-transform': 'uppercase', 'text-letter-spacing': 0.18, 'text-size': 14 }, { 'text-color': c.region }),
      names('peak', 'mountain_peak', { minzoom: 9, filter: ['has', 'ele'] },
        { 'text-field': ['concat', NAME, '\n', ['get', 'ele'], ' m'], 'text-size': 11 }, { 'text-color': c.region }),
      // `unlisted` narrows this down when the list of cities arrives.
      names('village', 'place', { minzoom: 8, filter: isPlace }, { ...besidePoint, 'text-size': ['interpolate', ['linear'], ['zoom'], 8, 12, 10, 14] }),
      // The base map leaves out even capitals of provinces from afar, so the cities come from a list of our own.
      {
        id: 'city', type: 'symbol', source: 'cities',
        filter: ['any', ['==', ['get', 'capital'], 1], ['>=', ['get', 'people'], PEOPLE_BY_ZOOM]],
        layout: {
          'text-field': ['get', 'name'], 'text-font': ['case', LARGE, ['literal', ['Noto Sans Bold']], ['literal', ['Noto Sans Regular']]], 'text-max-width': 8,
          'text-size': ['interpolate', ['linear'], ['zoom'], 4, bySize(14, 13, 12), 10, bySize(21, 17, 14.5)],
          'symbol-sort-key': ['-', ['+', ['get', 'people'], ['*', 5e6, ['get', 'capital']]]],
          ...besidePoint,
        },
        paint: { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 2 },
      },
      {
        id: 'arrow-head', type: 'symbol', source: 'arrows', filter: isShape('Point'),
        layout: {
          'icon-image': 'arrow-head', 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true, 'icon-size': byLevel(1, 0.9, 0.6),
        },
        paint: { 'icon-opacity': dimmed(1) },
      },
      // How high each storm reaches, without a touch: over the names, and under the hours of a trip and the alerts.
      {
        id: 'cell-height', type: 'symbol', source: 'cells', filter: ['!', ['get', 'quiet']],
        layout: {
          'text-field': ['get', 'height'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 4, 12, 7, 15],
          'text-variable-anchor': ['bottom', 'right', 'top', 'left'], 'text-radial-offset': 1.2, 'text-padding': 1,
          'symbol-sort-key': byLevel(0, 1, 2),
        },
        paint: { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 2.2 },
      },
      // The hours of a trip, over the names, which make room for them. The danger gets its place first.
      {
        id: 'trip-hour', type: 'symbol', source: 'trip', filter: ['==', ['get', 'kind'], 'hour'],
        layout: {
          'text-field': ['case', isDanger, ['format', ['image', ['concat', 'bolt-', ['get', 'what']]], { 'vertical-align': 'center' }, ' ', {}, ['get', 'text'], {}], ['format', ['get', 'text'], {}]],
          'text-font': ['case', ['==', ['get', 'what'], 'limit'], ['literal', ['Noto Sans Regular']], ['literal', ['Noto Sans Bold']]],
          'text-size': ['match', ['get', 'what'], 'storm', 15, 'limit', 12, 13], 'text-max-width': 20,
          'text-variable-anchor-offset': ['match', ['get', 'lean'],
            0, besideRoad('bottom', 'top', 'bottom-left', 'top-left', 'bottom-right', 'top-right'),
            1, besideRoad('top-left', 'bottom-right', 'left', 'top', 'right', 'bottom'),
            2, besideRoad('left', 'right', 'top-left', 'bottom-left', 'top-right', 'bottom-right'),
            besideRoad('bottom-left', 'top-right', 'left', 'bottom', 'right', 'top')],
          'text-justify': 'center', 'icon-image': ['match', ['get', 'what'], 'storm', 'tag-storm', 'tag'], 'icon-text-fit': 'both', 'icon-text-fit-padding': [3, 7, 3, 7],
          'symbol-sort-key': ['get', 'order'],
        },
        paint: { 'text-color': ['match', ['get', 'what'], 'storm', '#ffffff', c.label] },
      },
      // One for each area with an alert of the SMN. Those that do not fit wait for a closer zoom.
      {
        id: 'risk', type: 'symbol', source: 'risks',
        layout: { 'icon-image': ['concat', 'risk-', ['get', 'level']], 'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 5, 0.75, 7, 1.1], 'icon-padding': 0, 'symbol-sort-key': ['get', 'order'] },
      },
      { id: 'airport-room', type: 'symbol', source: 'airports', minzoom: NEAR_ZOOM, layout: { 'icon-image': 'room', 'icon-allow-overlap': true } },
      { id: 'cell-room', type: 'symbol', source: 'cells', layout: { 'icon-image': 'room', 'icon-allow-overlap': true } },
      {
        id: 'zone-label', type: 'symbol', source: 'zones', filter: ['==', ['get', 'id'], ''],
        layout: {
          'text-field': ['get', 'at'], 'text-font': ['Noto Sans Bold'], 'text-size': 14, 'text-offset': ['array', 'number', 2, ['get', 'offset']],
          'symbol-sort-key': ['-', ['get', 'min']], // from afar only the last one fits, at the tip of the arrow
        },
        paint: { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 2.2 },
      },
    ].map((layer) => (STORMS.has(layer.source) ? { ...layer, layout: { ...layer.layout, visibility: cloudy ? 'none' : 'visible' } } : layer)),
  }
}
