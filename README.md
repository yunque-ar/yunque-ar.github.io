# Yunque

A page that shows where each storm cell over Argentina, its neighbours and the south of Brazil is heading. By Francisco Aucar.

Every 10 minutes a GitHub Actions job reads the newest NOAA GOES-19 infrared image, finds the areas of very cold
cloud top, follows them from one image to the next and publishes the page on GitHub Pages. The page only draws.

These are estimates, not alerts. Official alerts for Argentina come from the
[Servicio Meteorológico Nacional](https://www.smn.gob.ar/).

## How it works

| File | What it does |
|---|---|
| `yunque/goes.py` | Finds and downloads the images, crops Argentina, converts to °C, satellite grid to latitude and longitude |
| `yunque/glm.py` | Reads the flashes seen by the satellite in the 10 minutes that each image takes |
| `yunque/height.py` | Reads the height of the cloud tops worked out by NOAA (ACHA), and tells it for each colour of the picture |
| `yunque/clouds.py` | Reads how likely a cloud is at each pixel, worked out by NOAA (ACM) |
| `yunque/gfs.py` | Reads single fields of the GFS weather model of NOAA, a few tens of KB of files of 40 MB |
| `yunque/tropopause.py` | How cold the tropopause of the day is at each place, and the usual one of each month if it is missing |
| `yunque/coast.py` | Tells the open sea from the land, with `yunque/land.png` |
| `yunque/cells.py` | Finds the cells and counts the flashes of each one. The thresholds start here; its comment says where they are repeated |
| `yunque/tracks.py` | Matches cells between images: speed, bearing, trend |
| `yunque/motion.py` | Tells where a storm is going, from its lightning of the last half hour and the wind aloft |
| `yunque/render.py` | Draws each image as two WebP aligned with the map: the storms and all the clouds |
| `yunque/wide.py` | The same two pictures around the map area, with half the detail and no storm followed |
| `yunque/metar.py` | Reads the reports and forecasts of the airports |
| `yunque/alerts.py` | Reads the storm alerts of the SMN |
| `yunque/run.py` | One complete run. It continues from the last published `data/cells.json` and catches up on missed images |
| `moved/` | What is published now: the page moved to https://yunque-ar.pages.dev, that reads `data/` from here |
| `site/` | The page: MapLibre (vendored) over two maps drawn in `site/mapstyle.js`, grey and light with relief |
| `scripts/cities.py` | Writes `site/cities.json`, the names of the cities |
| `scripts/land.py` | Writes `yunque/land.png` from the land mask of GFS |

## Run it

```bash
uv sync
uv run python -m yunque.run --out public   # the first run downloads 12 images, their clouds and their lightning, about 730 MB
uv run python -m http.server 8000 --directory public
```

Checks:

```bash
uv run pytest
uv run ruff check .
node --test "site/*.test.js"
```

## How good are the arrows

Measured on five nights of storms of December 2026 (239 images). The command below does the last one; `--from` and `--to`
can be given again for each of the others, which went from 22:00 to 05:00 UTC from the 1st, the 8th, the 13th and the 18th:

```bash
uv run python -m scripts.backtest --from 2026-12-22T21:00Z --to 2026-12-23T08:00Z
```

| Ahead | Compared | Lost | Median error | 80% of errors under | Same, if cells stood still |
|---|---|---|---|---|---|
| 30 min | 1,726 | 1,570 | 16.4 km | 40.3 km | 51.8 km |
| 60 min | 1,006 | 2,105 | 34.8 km | 68.6 km | 89.3 km |

The circles on the page are 41 and 69 km, the 80% column. Read these numbers with care:

- "Lost" are cells that merged, split, faded or changed identity before the time was up. They have no error to measure,
  so the table only speaks for the cells that could be followed.
- The error is that of the point. With the point on the highest top it was smaller for 8 of 10 cells (31 and 54 km), but
  that was not where the lightning would be, see below.
- The margins were measured on the same nights that were used to choose the rules of the point.
- Until 2026-12-25 they were 41 and 64 km, with 1,215 and 748 cells: those with a new name, which had no arrow, were not
  compared. On the cells that both could follow, the error is about the same: 48 km against 49 at 30 minutes, 75 against
  72 at 60. What got better is where the lightning is, see "Where a storm is going".
- Trend: of the cells whose top was cooling and could be followed, 322 of 394 were larger 30 minutes later. A warming top
  says less: 152 of 382 still grew, so the page only says that the cell "may be" weakening.

## Where the point is

The point of a cell is where its flashes crowd together: the flash with the most others within 15 km, and from it the mean
of those within 20 km (`_crowds` in `yunque/cells.py`). With fewer than 5 together it is the highest top. Until 2026-12-23
it was always the top, which the wind carries ahead of the storm: that afternoon, west of Buenos Aires, the point was some
80 km east of the lightning and the arrow said 110 km/h, while the lightning moved at 65 to 80.

Measured on the 2,315 cells with 10 flashes or more of five nights of December 2026 (1, 8, 13, 18 and 22):

| Point and arrow | Its flashes within 15 km | Lightning within 15 km of the place for 30 min | For 60 min |
|---|---|---|---|
| The highest top, with the motion of the cloud (before) | 28% | 76% | 57% |
| The crowd, with the motion of the cloud | 66% | 87% | 61% |
| The crowd, with its own motion | 66% | 90% | 68% |
| The crowd, halfway between the two (until 2026-12-25) | 66% | 90% | 68% |

- A cell can have several crowds, at least 30 km apart. The point stays with the same one, the nearest to where it should
  be by now, until another has twice its flashes. Always going to the largest was as good for the lightning (88 and 66%),
  but the point jumped so much that one in five ended 68 km or more from its place for 30 minutes later, instead of 40.
- The place and the arrow were chosen on the same nights that measure them. In each of the nights the last row beat the
  first: by 8 points or more at 30 minutes, and by 4 to 17 at 60.

## Where a storm is going

The course of a storm with lightning does not come from following it (`yunque/motion.py`). The crowd of flashes of 60 km
around it is looked for in the images of 10, 20 and 30 minutes before, trying every course up to 126 km/h, and the course
that matches best is averaged with the wind of GFS at 700 and 500 hPa, some 3 and 6 km high. The lightning counts as much
as it matches, from 0 to 1, and the wind always 0.5. A cell without lightning still goes with the median of the steps of its
centre.

Before, the course was that of the cell and its crowd, followed by name. On 2026-12-25 one of the largest storms, near
Córdoba, had none: each time that two clouds joined, the centre jumped, the storm was a new cell and its arrow began again.
It was not only that one: 1,041 of the 2,677 cells with a crowd of the five nights had no course, and now all have. A
smaller cell took the name of its neighbour and pointed north-west at 162 km/h while everything went east.

Places with 3 flashes or more within 15 km, 30 and 60 minutes after the image, over the same five nights:

| Moved with | Cores that had a course (4,218) | Cores that had none (844) |
|---|---|---|
| The course of before | 91% and 68% | |
| Its lightning alone | 91% and 71% | 85% and 61% |
| The wind at 700 and 500 hPa alone | 92% and 55% | 90% and 56% |
| Its lightning and the wind (now) | 94% and 73% | 89% and 65% |

- The wind of the top of the storm misleads: with the one at 300 hPa instead, 90 and 65%. The one at 850 hPa, 1.5 km high,
  is not better: 92 and 64%. The storm motion that GFS gives (Bunkers) was the worst of all, 66 and 22% on three nights: it
  is that of a storm that turns to one side, which in the south is not the usual one.
- The course changes from one image to the next as little as before: 5 to 8 degrees (median).
- Without the model the lightning is enough, and without lightning in the last half hour, the wind.

What tells that a storm will not arrive was looked for in the same nights, on the 3,335 calls of a town with more than 20
minutes ahead, and little was found. Calls that came true by the temperature of the top near the core: 84% of the tenth with
the coldest ones and 55% of the tenth with the warmest. Its flashes going up or down, the energy of the air ahead (CAPE), what
holds it back (CIN) and the hour added nothing to it. A cell that the page says may be weakening arrived as often as the
others (56% against 59% from 41 to 60 minutes). So the page says how often it is right, and not which storms will die.

## Levels

A cell starts at −52 °C. Its level is not a temperature: the ceiling of the storms, the tropopause, is much higher and
colder in Salta than in Neuquén, and in January than in July. So the top is compared with the tropopause that GFS expects
that day at that place:

| Level | The top is |
|---|---|
| Intense | at most 3 °C warmer than the tropopause, or colder |
| Strong | at most 15 °C warmer |
| Moderate | warmer than that, or any cloud without flashes |

Measured on 281 cells of 17 images, from January to December of 2026:

- For Córdoba in summer the limits are about the same as before (−60 and −70 °C). The others change: a storm in Entre Ríos
  on 28 July, with its top at −65 °C and 924 flashes, was only strong; it was 10 °C past the tropopause of that day.
- The rule about flashes is needed. In Patagonia, and in winter, high clouds that are not storms reach the tropopause all
  the time: of the 42 cells within 3 °C of it and with fewer than 10 flashes, 40 had none.
  None of the 26 cells seen over Patagonia in winter had a flash.
- Among those with flashes, the median was 280 flashes in 10 minutes for the intense ones and 38 for the strong ones.
- The level is steady: on the night of 2026-12-22 it changed in 63 of 438 steps between images, against 75 before.
- "Supera el techo habitual de las tormentas" needs a top 5 °C colder than the tropopause. The 13 cells that passed that limit all had 40 flashes or more.

Without the model, a table by latitude and month gives the usual tropopause. Its error was 4 °C on average, which changes
the level of one storm in four, so it is only a spare part.

## The colours and the height

The picture has three flat steps for what may be a storm, and greys for what is lower. A smooth scale does not let the eye
tell one height from another. Each step starts at a temperature, because the temperature has pixels of 2 km and the height
of NOAA has them of 10 km: painted with the height, the picture was made of blocks.

| Colour | From | Why |
|---|---|---|
| Brick | −52 °C | where a cell starts; the classic limit of the cold core of a large storm system |
| Orange | −60 °C | near the −63 °C of studies of the storms of this region |
| Cream | −68 °C | near the tropopause of the summer in the north and the centre; no study was found that uses it |

The bar over the map and the numbers beside the storms with lightning tell the kilometres:

- The same temperature is not the same height: −52 °C was at 12.5 km between 24 and 34° S and at 9.8 km between 48 and
  52° S in the same image. So `scale_km` has the heights for each 4 degrees of latitude, and the bar follows the storms in view.
- Each band has one measured number, the height of −52 °C, worked out with all its pixels from −50 to −72 °C and 7 °C per
  kilometre. Over 4 images of 2026 (28 July, 12 November, 23 and 29 December) the three limits were 0.15 km (median) away
  from the height of NOAA for the same image, and one in ten 0.7 km or more. The height of the tropopause in GFS was also
  tried for the storms: its error was 0.2 to 0.9 km (median), against 0.1 to 0.3 km.
- That is how well it agrees with NOAA, not how well it knows the real height. In thick clouds the infrared falls short by
  [some 1 km, and 2 km in the highest](https://misr.jpl.nasa.gov/media/documents/sherwood2004.pdf), or by
  [1.6 ± 1.3 km](https://prod.satcorps.smce.nasa.gov/calipso_cloudsat/pub/journal/Minnis.etal.GRL.08.pdf). Nothing is added
  for it, because those studies are of other methods: the help says that the real top can be higher. The 7 °C per kilometre
  is close to the [7.3 measured over the tops of storms](https://repository.library.noaa.gov/view/noaa/64880/noaa_64880_DS1.pdf).
- A storm is never told lower than its colour: a small top is lost in the pixels of 10 km. One of −64 °C had 11.5 km.
- The colour alone does not say that a cloud is a storm:
  [no method with only the infrared reached 75% of right answers](https://amt.copernicus.org/articles/18/2721/2025/amt-18-2721-2025.pdf).
  So only the cells with lightning have their height on the map, and only their card says cumulonimbus. The card of the
  others says that it may not be a storm.

## The sea

A storm is not measured when its centre and all its highest tops are at sea: no point, no arrow, no outline and no count.
The cloud stays in the picture. Lakes, the Río de la Plata up to the line between Punta Rasa and Punta del Este, and some
25 km from the coast count as land, so that a storm over the coast is not lost. A storm that comes in from
the sea starts as a new cell, so without lightning its arrow takes 20 minutes.

## Lightning

Each cell carries the flashes of the 10 minutes that its image takes. A flash goes to the nearest cell up to 20 km away,
because a storm grows at its edge, where the cloud is not cold yet; the rest are counted apart. Measured on 2026-12-22 22:40 to 2026-12-23 01:00 UTC:

- 82% of the flashes belong to a cell.
- About half of the cells have no flash in 10 minutes. They stay moderate (see Levels).
- "En aumento" and "en baja" need a change of 25% and 10 flashes. With that limit, 12% of the changes turned back in the
  next image; with 10%, it was 23%.

## Active cores

A violet line goes around each place where the flashes crowd together: a smoothed mean of 8 or more every 100 km² in the
10 minutes of the image. The mean spreads each flash over some 8 km, so a small spot needs many more flashes to get
a line, and some groups with 8 every 100 km² have none. A line cut by the edge of the image is left out. It tells the storm that is active now from the old cloud around it, which can be just as cold: on 2026-12-23
at 11:00 UTC a storm with more than 600 flashes near Monte Caseros had no mark of its own, because its cloud had joined
one of 360,000 km² that was all at −65 °C or colder. Measured over 8 images of that morning (10:00 to 11:10 UTC):

- 6 to 8 cores over land in each image, with 74 to 88% of the flashes over land inside.
- An outline of the cold (−75 °C) was tried first: it marked parts of the old cloud and left out active storms.

The lines were first drawn some 18 km to the north-west of their clouds, for two reasons (2026-12-23):

- The satellite takes 10 minutes for the whole disk, from north to south, and Argentina comes in the last 3. The flashes
  of the 10 minutes before the start were 13 minutes older than the cloud on average, which is 13 km at 60 km/h. Now they are those
  of the 10 minutes of the scan.
- The lightning positions of NOAA take the height of the cloud into account and those of the image do not. A top at 12 km
  over Córdoba is seen 10 km to the south-east. Now every pixel is placed as a cloud top at 12 km (`CLOUD_M`).

Over 17 images of the night of 2026-12-22, 62% of the flashes fell on cold cloud (−52 °C) before and 77% do now. The rest
are mostly at the western edge, where the storms grow and their new towers are not that cold yet. A line ends where the
cloud does (between −35 and −25 °C).

Each image has its own lines, so they move when the last 2 hours are played. Without lightning data there are no lines.

Each core of the latest image has a motion (see "Where a storm is going"), which the map does not draw: only the town search
uses it. Until 2026-12-25 it was halfway between that of the core, followed from one image to the next, and that
of its cell. Some 4 of every 10 cores could not be found again 30 minutes later, because their lines join and part.

- How strong a storm will be is not told: the best sign, the top near the core getting colder, was followed by more
  lightning only one time in three.

## Does it come to my town?

The search takes a town of `site/cities.json`, 1,187 of Argentina, 154 of Uruguay, 172 of Paraguay and 1,225 of Paraná,
Santa Catarina and Rio Grande do Sul, and answers with all the lightning of the latest image (`site/town.js`). Each
flash goes on along the course of its storm (see "Where a storm is going") for 60 minutes, and falls again every 10. Each
fall within 20 km of the town is counted, so one flash counts up to six times: with 6 or more the storm is coming, and with
fewer it may come. The town is kept in the browser and is never sent. `cells.json` brings the lightning gathered by tenth of
a degree, with its course (`carried` in `yunque/motion.py`): up to 1,200 places and 30 KB before it is compressed.

Measured with the code of the page on 327 images of eight nights of 2026, over 650 Argentine towns at least 25 km apart.
The odds of the page come from these: in the other countries they are not measured. "Lightning" is one flash or more within
15 km of the town from 10 to 60 minutes after the start of the image:

| Answer | Times | Followed by lightning |
|---|---|---|
| Here: a flash within 15 km | 12,635 | 88% |
| Coming, all of them | 7,047 | 71% |
| Coming, with 100 flashes or more | 2,224 | 88% |
| Coming, with 30 to 99 | 1,787 | 74% |
| Coming, with 6 to 29 | 3,036 | 56% |
| May come: 1 to 5 flashes | 3,239 | 38% |
| Near: a core within 60 km, and no lightning on its way | 4,237 | 17% |
| Under the cloud of a storm, and no lightning on its way | 17,913 | 10% |
| None | 167,479 | 1% |

By the time ahead, "coming" came true 80% of the times up to 20 minutes after the image, 63% at 30 and 40, and 48% at 50
and 60.

Until 2026-12-26 only the active cores moved, which leaves out the loose lightning. The arrivals are the times that lightning
came to a town that had none within 15 km:

| Nights | Arrivals | Called before | Called now | Calls that came true, before | Now |
|---|---|---|---|---|---|
| 1, 8, 13, 18 and 22 December, used to choose the rule | 7,069 | 37% | 49% | 70% | 70% |
| 7 October, 13 November and 23 December, kept apart | 2,909 | 29% | 43% | 74% | 70% |

- Another 1 of 8 arrivals came after "may come". The rest, some 4 of 10, had no sign at all: many storms are born or grow
  near the town. That is why the page never says that there is no risk, and gives the hour until which it looks.
- The nights apart had no part in the rule nor in the 20 km. The 6 flashes are the lowest number that kept the calls as true as
  before on the first five, but they were picked with the numbers of all eight in view.
- Of the "coming" answers, 21% had fewer than 6 different flashes: 54% of those came true, and 75% of the rest.
- On the 13th of November the calls came true less often than before: 67 against 78%, with twice as many arrivals called.
- Of the arrivals from 20 minutes after the image on, which leave time to do something, 44% were called, and 36% before.
- A logistic regression with everything at hand (distance, flashes, temperature, trend, wind) called 57% with the same truth,
  and decision trees no more. The count of flashes is nearly as good and can be explained.
- The hours on the page go from 20 minutes before the time of the first lightning to 30 after it: 92% of the storms that came
  did so in them.
- Not following each storm is also what did better with radar and lightning in Switzerland
  ([paper](https://arxiv.org/abs/2203.10114)).
- Moving the whole cloud instead of its cores was tried first: only 33 to 37% of its warnings came true.
- South of 52° S the satellite sees almost no lightning, so the page gives no answer there.
- On a phone the answer goes at the foot, in short, so that the mark of the town stays in view: what the alert names, how often
  the answer was right and the way to "Mi ruta" are behind "Más datos". The buttons of the zoom and a phone that turns keep in
  view what was chosen, a storm too.

### It may get strong

`cells.json` also brings the flashes of the latest 5 minutes that are already stored, newer than the image, gathered by 0.05
degrees (`recent`: `glm.latest` and `motion.crowded`): some 1,000 places and 4 KB compressed. With 40 flashes or more within 15 km
of the chosen town, the page says "Puede ponerse fuerte" for 20 minutes at most (`strongSince` in `site/town.js` of the page).

Measured on twelve nights of 2026 over 650 Argentine towns. "Strong" is 50 flashes or more within 10 km in 5 minutes, some
time in the next 40. The rule was chosen with the nights of 1, 8, 13, 18 and 22 December. These are the seven apart (7 and
31 October, 3, 13 and 16 November, 23 and 24 December), with 212 strong storms:

| Data renewed every | Notices that came true | Strong storms announced | 5 minutes before or more | 10 or more |
|---|---|---|---|---|
| 10 minutes, as now | 35% | 54% | 34% | 18% |
| 5 minutes | 40% | 68% | 42% | 23% |
| 1 minute | 43% | 80% | 54% | 30% |

- Any flash within 15 km, taken as such a notice, came true 11% of the times.
- To ask also for the count to double in a few minutes added nothing.
- Gathered by place, 96 of every 100 notices are the same as with each flash on its own. The table is with each on its own.
- It counts lightning: rain, hail and wind were not measured.

## The trip

"Mi ruta" takes two towns and an hour (`site/trip.js`, and `site/trip-panel.js` for the page). The road comes from OSRM on
the server of [FOSSGIS](https://fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/), with the data of
OpenStreetMap: one question each time that the person asks for a route, never by itself. It gets the two towns. The place
of the device is not sent: the page only proposes the nearest town.

The person may choose the average speed of the trip, 80, 90 or 100 km/h (`paceAt`): the kilometres over it are the hours of the
whole way, streets included, and each piece keeps its share of them. None is chosen beforehand, and then the hours are those of
OSRM: 77 to 83 km/h on the three roads below, and 96 on the motorway from Córdoba to Rosario. An average of 110 is not offered:
OSRM gives it to none of them.

The car is placed on the road every two minutes, and the lightning of the latest image goes on along its course, with the
rule of "Does it come to my town?": what would be within 20 km of the car is counted, each flash once for every 10 minutes
that it would be there. With 6 or more in a stretch there is a storm to meet. With fewer, lightning may come: it is told
without red and without an alarm. One flash within 15 km of where the car is now is enough. It looks until 60 minutes
after the image, which leaves some 40 for the person. A stretch that reaches that limit is told without an end (`open`):
the storm may well go on. The alerts of the SMN count only where they are in force when the car goes through, and are told
with their own hours, not those of the car.

The road on the map is solid as far as the answer goes, dashed from there on, and red where a storm is met. Beside it go the hours
(`signsOf`): when the car leaves and arrives, when it meets the storm, and from when on nobody knows. They are a layer of the map
and not of the page, so that the names of the towns make room for them, and one that has no room is left out: the list has them
all. Each one looks for the sides of the road, never the road itself. On a phone the answer goes at the foot, so that the road
stays in view. "Más datos" holds the trip hour by hour, with one line for each colour of alert (`alertsToTell`), what it names and
how often the answer was right. What nobody knows, as alerts that could not be read, is never folded.
The answer is a title and one line, and each thing is told once: that these are estimates is in the header of the page, and the
credit of the road, with its link to report an error, stays in view because the terms of FOSSGIS ask for both.

The pencil goes back to the form with the two towns written, and "Finalizar" leaves it empty. A trip is also one step of the
history of the browser, so the way back of the phone goes from the trip to its form, and only from there out of Yunque. With the
GPS on, "Finalizar" and the way back ask "¿Finalizar?" for 5 seconds and act the second time, as the page would no longer warn.

Measured with the code of the page on 39,240 invented trips (the same 327 images of eight nights of 2026, 60 to 600 km
in a straight line, 75 km/h, leaving 17 minutes after the image). "Lightning" is one flash or more within 15 km of the car:

| Answer | Times | With lightning |
|---|---|---|
| A storm where the car already is | 2,959 | 93% |
| A storm further on | 1,224 | 78% |
| It may come | 1,167 | 51% |
| None | 33,890 | 3% |

Until 2026-12-26 the trip moved only the active cores, 15 km and some more around them:

| Nights | Trips that met lightning after leaving | Told before | Told now | Storms further on that came true, before | Now |
|---|---|---|---|---|---|
| 1, 8, 13, 18 and 22 December | 1,714 | 42% | 51% | 79% | 78% |
| 7 October, 13 November and 23 December, kept apart | 915 | 34% | 48% | 86% | 78% |

- Another 1 of 6 of those trips read that lightning may come, and 1 of 3 had no sign. That is why the page tells until
  when it looks, and says that the way has no storms only when none is near, see below.
- Of the trips that met it 10 minutes or more after leaving, 44 and 42% had been told, and 40 and 31% before.
- The numbers of the rule are those of the towns, not picked for the trips. In the nights apart the storms further on came
  true less often than before.
- The hours hold: with 77% of the storms further on there was lightning within 10 minutes of the stretch that was told.
- The trips were straight lines, not roads, and all of them on nights with storms.

### A way free of storms

With nothing on the way, "Puede nacer una: conviene volver a mirar" said the same with a storm at 20 km and with none in half of
the country. These are the 16,868 trips of the same eight nights, all from 19 to 02 h, that got "None", by how far
the closest storm of the image was from the road, its cloud or 2 flashes or more within 20 km:

| Closest storm | Trips | With lightning in the first hour | At any moment, up to 5 hours |
|---|---|---|---|
| Under 50 km | 7,971 | 7.0% | 38% |
| 50 to 100 km | 2,409 | 1.2% | 14% |
| 100 to 200 km | 3,237 | 0.5% | 6.1% |
| 200 to 300 km | 1,887 | 0.1% | 0.9% |
| 300 km or more | 1,364 | 0.1% | 0.4% |

The last column counts only the trips that were still on the road one hour after the image. So from 300 km on (`freeOf`) the page
answers "Sin tormentas en el camino" for the whole trip, up to 5 hours after the image, with how far the closest storm is. It
also takes that the SMN has no alert on the way, that its alerts could be read, that both ends are in Argentina, and that the
image shows those 300 km around all the road and none of it is south of 52° S. It says "without storms", not "clear": there may
be clouds and rain. With a storm closer than that the answer is still for one hour, and tells how far it is.

- Storms are born in the afternoon, and there is only one to measure with: 25 December from 14 to 20 h, only with the
  lightning. With none within 300 km, 2.1% of 625 trips met it; from 200 to 300 km, 5.2% of 479. That is why "Más datos" says
  2 of 100 and not 0.4%.
- One flash alone does not count as a storm. All the 327 images have some, and on 27 December one at 200 km, with no cloud of a
  storm within 900, was enough to take this answer away. Counting it changed little: 0.2% at night and 2.1% in the afternoon.
- The limit was picked with these same nights, and no other was kept apart to try it.
- 4 of the 1,142 long trips of the last row met lightning: few to tell 0.4% from 1%.

### Following it

With the GPS (`placeOn` in `site/trip.js`), the car is put on the closest place of the road and the trip is told again from
there, each kilometre or each minute. Its place is not sent or stored; the servers of the map only see which part of it is
looked at. If it gets lost the car goes on with its last pace. The alarm is the one of the location: red in the
stretch and until 40 minutes after the image, orange later. A very short term notice of the SMN on the way is red too.
A place with an error of more than 5 km is not used, and the trip only ends with one that is known well.
The page has to be open on the screen, which it keeps on.

The hours of what is left follow the pace of the car (`paceOf`): what it took for the last half hour of road against the time
of OSRM. It begins with the chosen average, if there is one. Only open road counts: a stop, a city, 5 minutes without a place
or an error of more than 100 m change nothing. A stop of less than half a minute counts as slow driving: 1 km of error 40 minutes later, 5 if the car has just begun
to be followed. Before that the hours are those of OSRM or of the chosen average.

Tried with invented drivers on three real roads (Córdoba to La Rioja, Córdoba to Paraná, Bahía Blanca to Neuquén; 1,388 km).
Mean error, in km, of where the car will be 40 minutes later:

| Driver | Chosen average | Without the pace of the car | With it |
|---|---|---|---|
| 110 km/h on the open road, the cities as OSRM | none | 13.9 | 4.1 |
| The same | 100 | 2.9 | 3.2 |
| A truck at 70 km/h, the cities 1.5 times as slow | none | 10.4 | 2.4 |
| The same | 80 | 10.8 | 2.4 |
| 100 km/h, the cities twice as slow | none | 5.2 | 5.2 |
| As OSRM | none | 0.4 | 0.9 |

Nobody has measured it with a real car, nor how it changes the alarms: the trips below go exactly at the pace of OSRM.

The answer of the road counts that the car drives away from what comes from behind. So a car that has not left a circle
of 500 m for 3 minutes (wider if its place is imprecise), or that sends no more places, is also told what "Mi ciudad"
would tell the place where it is (`waitAlarmOf`), and it heads the panel unless what the road says is more urgent.
Neither the circle nor the minutes are measured, and the trips below have no stops.

Measured with 5,600 invented trips followed for their whole length over the same eight nights, 17,733 hours of driving, with
images that arrive 17 minutes late. A meeting begins with lightning within 15 km of the car after half an hour without it.
"Before" is the rule of the cores, until 2026-12-26:

| | Before | Now |
|---|---|---|
| Meetings that began on the way | 1,346 | 1,346 |
| With an alarm still up when they began | 47% | 63% |
| With 10 minutes or more of it | 40% | 50% |
| With 20 minutes or more | 31% | 38% |
| Alarms | 3,318 | 5,242 |
| Hours of driving for each alarm | 5.3 | 3.4 |
| Alarms with lightning near the car within the hour | 91% | 86% |

- In the three nights apart 60% of the meetings began with an alarm up, and 44% before.
- The price is more alarms, and one time in three the alarm is back less than half an hour after it went (one in five
  before): the lightning of an image comes and goes.

## Alerts and the alarm

The storm alerts are those of the SMN, the Argentine weather service, from its public CAP feed (`yunque/alerts.py`). Yunque
repeats them and never makes its own. The colour comes from the severity: Moderate is yellow, Severe orange, Extreme red.
They are for Argentina only: for a town or a trip abroad the page says so, not that there are none.

- Each run asks for the two lists of the feed and only for the documents that it does not have yet. The SMN allows 200
  requests every 10 minutes. The first run needs two rounds.
- If the feed fails, the last alerts stay published with the hour of their reading, and the page says when it is old.
- A document that arrives but cannot be understood is counted as not read while the feed lists it, so that the page does
  not say that there are no alerts. It is not asked for again.
- The SMN writes its hours in UTC and labels them as those of Argentina (−03:00). A document that says it was sent after
  its server saved it is read as UTC.
- The map shows a triangle for each area with an alert in force or that starts in the next 24 hours.
- An airport that expects a storm in the next 12 hours, in its TAF, gets a mark even with no cell near.
- The marks of the airports begin at zoom 5.5 (`NEAR_ZOOM` in `site/mapstyle.js`). With the whole country in view there
  are only storms and alerts; the list has all the airports.

The alarm is only for the place of the device, and only while the page is open (`alarmOf` in `site/risk.js`):

| Colour | When |
|---|---|
| Red | Lightning within 15 km, a storm that would come up to 40 minutes after the image, or a very short term notice of the SMN |
| Orange | A storm that would come later, up to 60 minutes after the image |

- The image is 12 to 22 minutes old when it arrives, so the alarm is half an hour early at best. Only one of
  three arrivals was called and came 20 minutes or more after the image. "May come" gives no alarm.
- Hail and wind are named only when the text of the SMN names them. The satellite cannot see them.
- The place is never sent nor written down: the browser keeps only that the person chose to use it.
- A closed alarm comes back if it gets worse, or after an hour. On a trip, closing the one of a storm does not silence the
  others: a storm more than 30 km away from it (not measured), even on the same stretch of the road, one more than 15 km
  farther on the road, or a notice of the SMN, calls by itself.
- With the phone locked, or with another application in front, there is no alarm. That needs a server that sends
  notifications.

## Clouds

The button with a cloud shows where it is covered, with fog and low clouds too. In the picture of the storms they cannot
be seen: in band 13 they are as warm as the ground. This view uses the cloud probability that NOAA works out from several
bands of each image, the same by day, at night and at dawn. Its pictures are read only when the button is pressed.

Compared with the reports of the airports in 12 images of June and July of 2026, picked for having fog. These are the
244 reports of fog, or of a broken or overcast layer up to 6,500 ft, without a higher cloud over it:

| | Reports | In the picture of the storms | In the one of the clouds |
|---|---|---|---|
| Night (3 images) | 59 | 41% | 71% |
| Dawn (6 images) | 123 | 29% | 69% |
| Day (3 images) | 62 | 35% | 95% |

- The fainter the tone, the less likely or the lower the cloud. Below a probability of 30% nothing is drawn.
- It was not measured how often a clear sky is drawn as covered: an airport that reports no significant cloud can still
  have some above 5,000 ft.
- The satellite cannot tell fog from a low cloud, so the page does not use this view to warn about the road.
- A low cloud is placed as if it were 1.5 km high, and a high one as in the picture of the storms.
- Without the file of NOAA that image has no clouds, and the page says so instead of showing a clear sky.

The half circle under that button fades the picture of the storms down to 20%, to see the map under it, and the page
remembers it. The points, arrows and outlines stay as they are, so a storm is never out of sight. The clouds do not fade:
there, a faint tone means an unlikely cloud.

## Around the map area

Each image also has two wide pictures, from 13 north to 70 south and from 105 to 18 west: the storms and all the clouds.
They come from the files that the map area already needs, so nothing else is downloaded from NOAA.

- They have 29 pixels per degree, half of the map area: many phones cannot draw a side of more than 4096.
- They leave out the map area, which has its own picture. The two fade into each other over some 70 km.
- Only pictures: no storm is followed there, and the error of the arrows was not measured for the tropics.
- South of 56 south the cold is drawn in grey, never as a storm. With no lightning data, 9 and 12 areas there would have
  passed for cells in two images, of 15 July and 10 August 2026.
- They fade out before the place where the satellite sees the ground so aslant that the pixels are streaks.
- If they fail, the rest of the run goes on without them.

On the night of 30 December 2026 one weighed 330 KB and its clouds 670 KB, beside 230 and 370 of the map area. A run of 12
images took 15 seconds for each one, with its downloads, and 2 GB of memory.

## Airports

Reports (METAR) and forecasts (TAF) come from NOAA's [Aviation Weather Center](https://aviationweather.gov/data/api/),
without a key, for the 52 airports of `NAMES` in `yunque/metar.py`. Measured over 8 hours of 2026-12-22 and 23:

- About 14 airports are up to 30 km from the edge of a cell in each image. Only one or none is that close to a top.
- Most airports report once an hour, so 47% have a report within 15 minutes of the image: 11 or 12 around each hour,
  2 in between. The card of a cell shows only those; touching an airport always shows its latest report.
- An airport anywhere in the country with fog, mist or less than 5 km of visibility gets a mark of its own, for 90 minutes
  after its report. There is nothing between one airport and the next.
- A wind turn is 60 degrees or more between two reports in a row, with 15 km/h before or after. A cold front makes the
  same turn as a storm, so the page tells the fact and not the cause.
- The turns are kept in `data/turns.json` with the movement of the cell, to study whether they help. The arrow does not
  use them: a storm moves mostly with the wind higher up, not with the one at the ground.

## Known limits

- A large cloud can hold several storms. Each area of it at −65 °C or colder and at least 1,000 km² is a cell of its
  own, with the part of the cloud nearest to it. Before this, a strong storm next to a huge one had no point and no arrow
  (2026-12-23, between Córdoba and Rosario). Warmer or smaller cores stay inside their cloud. Dividing them lost the
  track of a few more cells at 60 minutes: 265 against 241 on the night above.
- When the point goes from one crowd of flashes to another, the line of its path makes a zigzag.
- The point is not the place of the rain. In a cell with few flashes it is the highest top, which can be far ahead of the
  storm; a large one can have several: the point stays on the same one while it is among the coldest (3 °C).
- Of a cell without lightning, the speed is that of its centre: the one of its cold core (−65 °C, at least 1,000 km²), or of
  the whole cell when it has none. Merging cells move it without real movement. The speed is the median of the steps of the
  last hour, so one jump does not turn the arrow once the cell is in four images, but several in a row can.
- The arrow of a cell without lightning waits for its third image. With two, about one arrow in eight pointed against the
  nearest large storm; with three, one in ten.
- When clouds join, the name of the cell can still change, and with it whether it grows or weakens starts again.
- The page stops at zoom 10: the satellite pixels are 2 km wide, so a closer view would only show a blur.
- A cell slower than 5 km/h is called almost still and gets no arrow and no circles.
- A cell without flashes that seems to go over 100 km/h gets no arrow and no circles either, and the page says that its
  course is not reliable. On the five nights above, three of four arrows over 100 km/h were of clouds without flashes, and
  the cell of three of four was not found again 30 minutes later, against four of ten below 60 km/h.
- The height of a cloud is an estimate from its temperature, on pixels of 10 km. It arrives after the image, so it is
  usually the one of 10 minutes before: over 48 cells the difference was 0.3 km (median), and 1.6 km or more in one of ten.
- A cold high cloud without a storm can count as a cell. Those without flashes have a hollow point.
- The satellite sees about 70 to 90% of the flashes, cannot tell which ones reach the ground, and sees almost nothing south
  of 52° S. Flashes say nothing about rain or hail.
- In the picture of the storms the height of 12 km is the same for every cloud: a storm of 17 km is still 5 km off, and a
  low cloud up to 10 km.
- A storm whose cold core is cut by the edge of the area (longitude −76 to −47, latitude −56 to −20) gets no point and no
  arrow. Until 2026-12-23 it was enough that its cloud touched the edge, which in the north-east is common: on the five
  nights above, the active cores with an arrow went from 41 to 58%. The table of "Where the point is"
  was measured before that.
- GitHub starts schedules hours late or not at all. Each run starts the next one instead, after the wait timer of the
  environments `next-update-1` to `next-update-10` (that many minutes, free on public repositories), picked to start
  when the next image is ready, so no machine waits. All ten must exist: GitHub creates a missing one with no timer.
  The schedule only revives a broken chain, and GitHub may stop it after 60 days without activity. To stop the updates, disable the workflow.
- An email tells when the page stops being published: each publication checks in with a cron monitor of
  [Sentry](https://sentry.io), which calls after half an hour of silence. It needs the secret `SENTRY_DSN` (without it
  nothing is sent) and an alert for the monitor `yunque-publish` that acts at most once every 24 hours.
- An image that lacks more than 1% of the map area is not used: a storm inside the missing part would look like a clear sky.
  The page keeps the last whole image and shows it as late. The alerts are still updated.

## Credits

Images: NOAA GOES-19, from the [NOAA Open Data Dissemination bucket](https://registry.opendata.aws/noaa-goes/).
Tropopause and coast: [GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/) (NOAA).
Base map: OpenFreeMap, OpenMapTiles, OpenStreetMap. Relief: [Mapterhorn](https://mapterhorn.com/attribution).
Alerts: [Servicio Meteorológico Nacional](https://www.smn.gob.ar/) (CC BY 4.0; only those of storms, summarised). Cities: [GeoNames](https://www.geonames.org/) (CC BY 4.0; filtered and rounded). Map library: MapLibre GL JS (BSD-3-Clause). Typeface: B612 (OFL-1.1). Icons: Phosphor (MIT), and the car and the pencil of Lucide (ISC). Licences in `site/vendor/`.

## Contact

yunque.tormentas@gmail.com. FOSSGIS asks the sites that use its routing server to show an address of who runs them, easy to find: it is in the
sources of the map and in "Cómo leer el mapa". Keep it there while the trip uses that server.

## Rights

Copyright (c) 2026 Francisco Aucar. All rights reserved: see [LICENSE](LICENSE). The link of the page and screenshots
of the map with its signature may be shared. Third-party data, map and libraries keep their own licences.
