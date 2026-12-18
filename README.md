# Neighbourhood Score

Type an address (or click the map, or use where you are) and get a 0–100 score for how good the location is. The map shows what's within 1 km, which is about a 15-minute walk. The side panels show the stats, and sliders let you set how much each thing matters to you, or start from a preset (Car-free, Family, Active).

Add the places you're considering to a shortlist to rank and compare them side by side; the ranking updates as you change the sliders. The link in the address bar holds the address and your settings, so you can share it, and the site remembers your settings and shortlist in your browser.

| Category | What's measured |
| --- | --- |
| Commute & regular trips | time to the places you add (work, school…) by the quickest way you'd travel. Full marks up to your limit (30 min each way to start), zero at double it |
| Protected bike paths | km of separately mapped cycleways |
| Trains & trams | distance to the nearest station or stop, and how many there are |
| Buses | distance to the nearest stop, and how many there are |
| Parks & green space | share of the area that is parks or woods, and distance to the nearest one |
| Quiet streets | distance to the nearest motorway, major or main road, busy street and railway line, against how far each one's noise carries |
| Few hills | average slope across the area, from ground heights 250 m apart |
| Running paths | km of paths through parks and woods |
| Bike share docks | distance to the nearest docking station and how many there are; each place you go often also shows its nearest dock |
| Gyms & sports centres | distance to the nearest gym, sports centre or outdoor gym, and how many there are |
| Sports grounds | distance to the nearest pitch, court, golf course or stadium, and how many there are, by sport |
| Cheap groceries | walk to the nearest supermarket and the nearest budget chain (with real walking routes) |
| Cafés & restaurants, Healthcare, Schools & childcare | distance to the nearest, and how many there are |
| Airports & intercity trains | straight-line distance to the nearest international airport (full marks within 10 km, none from 50 km) and to the nearest station with high-speed, night or other long-distance trains (full marks within 1.5 km, none from 5 km) |

The total is the average of the categories, weighted by the sliders. A weight of 0 leaves a category out and hides it from the map.

## Stack

Everything is open source:

- [SvelteKit](https://svelte.dev/docs/kit) 3 and Svelte 5, deployed with `@sveltejs/adapter-cloudflare` to Cloudflare Workers. The page is prerendered.
- [MapLibre GL JS](https://maplibre.org) 6 for the map.
- [Lucide](https://lucide.dev) icons (ISC licence) for the categories, on the map and in the side panels.
- [OpenFreeMap](https://openfreemap.org) vector tiles (OpenStreetMap data) serve as both the basemap and the scoring data. They are decoded in the browser with `@mapbox/vector-tile`.
- [Photon](https://photon.komoot.io) for address search, and for gyms, which the vector tiles leave out.
- [FOSSGIS OSRM](https://routing.openstreetmap.de) for walking routes to supermarkets.
- [Transitous](https://transitous.org) (open-source MOTIS) for commute times by public transport, walking, cycling and driving, and for which stations have long-distance trains. International airports come from the coarse zoom-8 OpenFreeMap tiles, which label them.
- [Open-Meteo](https://open-meteo.com) (open source) for ground heights, from the Copernicus GLO-90 terrain model.
- London fare zones are built once from the `fare_zone` tag OpenStreetMap gives each station, by `node scripts/london-zones.mjs` (via the Overpass API, drawn with d3-contour), into `static/london-zones.geojson`. Rerun it if zones change.

No API keys are needed.

## Develop

```sh
npm install
npm run dev      # http://localhost:5173
npm test         # scoring tests (Node's built-in runner)
npm run check    # type check
```

## Deploy

The site runs on Cloudflare Workers. To deploy from your machine:

```sh
npx cf auth login   # once
npm run deploy      # builds, then deploys with Cloudflare's CLI
```

Every push to `main` deploys itself. The Cloudflare Worker is connected to this repository through Workers Builds, with:

- **Build command:** `npm run build`
- **Deploy command:** `npx cf deploy --prebuilt`

Cloudflare doesn't receive this repository's pushes directly, so `.github/workflows/deploy.yml` starts each build through a Workers Builds deploy hook, kept in the `CLOUDFLARE_DEPLOY_HOOK` repository secret. Build logs are in the Cloudflare dashboard under **Workers & Pages** > **neighbourhood-score** > **Deployments**.

`cf` 1.1 can't set up SvelteKit projects itself, so it deploys the build output the SvelteKit adapter writes. Plain `cf deploy` and `wrangler deploy` don't work for this project.

The free services have terms; this is how the site meets them:

- **Contact email:** launchniche.apps@gmail.com is in the page footer, as both [FOSSGIS](https://www.fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/) and [Transitous](https://transitous.org/api/) require. Update it there if it changes.
- **Open source and non-commercial:** the code is public under the MIT licence and the site is non-commercial, as [Transitous](https://transitous.org/api/) requires. Contact them before going over about 720 trip lookups a day; each scored address costs one stop lookup, plus one trip lookup per place you go often.
- **FOSSGIS** allows one request a second (the site spaces its requests) and isn't for high-traffic websites.
- **Open-Meteo** is free for non-commercial use with credit to it and the Copernicus programme, which sits next to the hills stats and in the footer. It counts each of the 49 height samples as a call (600 a minute, 10,000 a day, per visitor), so someone scoring more than about a dozen places a minute gets scores without hills until the limit resets.

## Code

- `src/lib/score.ts`: the categories, their tile selectors (one definition is used for both scoring and drawing), and the scoring.
- `src/lib/tiles.ts`: fetches and decodes the vector tiles around a point, looks up gyms in Photon and ground heights in Open-Meteo.
- `src/lib/travel.ts`: commute times (Transitous) and walking routes (FOSSGIS OSRM, one request a second).
- `src/lib/PlaceSearch.svelte`: the address search box, used for the address and for places you go often.
- `src/lib/zones.ts`: London fare zones: loads them for places in London and finds the zone of a spot.
- `src/lib/MapView.svelte`: the map.
- `src/routes/+page.svelte`: search, score, sliders, stats, the shortlist, and the settings kept in the link and in browser storage.

## Known limits

- **Strava isn't used.** Since November 2024, Strava's API terms only allow showing an athlete's data to that athlete. Running routes come from OpenStreetMap paths through parks and woods instead.
- **Cheap supermarkets** are recognised by discount-chain name (Aldi, Lidl, Pak'nSave…), because there is no open price data. Edit `BUDGET` in `src/lib/score.ts` for your area.
- **Bus route lines and painted (unprotected) bike lanes** are not in the vector tiles. Bus stops and separated cycleways are. Adding them would need the Overpass API, whose public servers were overloaded during development (15–46 s responses and frequent 502 errors).
- **Gyms** are looked up in Photon by OpenStreetMap tag, because the vector tiles leave them out. Photon returns at most 50 per lookup, which only matters in the very densest areas.
- **Commute times** assume leaving at 8 am on the next weekday, in your own time zone, so the hour is off when you score places abroad. Driving times assume no traffic. Walking, cycling or driving trips over two hours show as "–".
- **Your shortlist** is kept in this browser only. Shared links carry the address and settings, not the shortlist.
- **Quiet streets** goes by distance alone. It can't see noise walls, buildings in between, traffic levels, flight paths or nightlife.
- **Hills** come from a 90 m terrain model sampled every 250 m, so a short steep street can be missed. The model includes some buildings and trees, which is why flat cities still show a small average slope.
- **Shared public services:** Photon, OSRM and OpenFreeMap are free under fair-use policies. That's fine for a personal or low-traffic site. For real traffic, self-host Photon and OSRM (both open source) or add caching.
- **London fare zones are approximate.** Zones belong to stations, not land, so there is no official map. Each spot takes the zone of its nearest stations, with a boundary midway between stations of different zones. Land more than 2.5 km from a station has no zone. Only London is covered.
- **Map data quality:** scores are only as complete as OpenStreetMap is in that area.

## Licence

[MIT](LICENSE). Map data © OpenStreetMap contributors, under the [ODbL](https://www.openstreetmap.org/copyright).
