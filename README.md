# Neighbourhood Score

Type an address (or click the map) and get a 0–100 score for how good the location is. The map shows what's within 1 km, which is about a 15-minute walk. The side panels show the stats, and sliders let you set how much each thing matters to you.

| Category | What's measured |
| --- | --- |
| Commute & regular trips | time to the places you add (work, school…) by the quickest way you'd travel. Full marks up to your limit (30 min each way to start), zero at double it |
| Protected bike paths | km of separately mapped cycleways |
| Trains & trams | distance to the nearest station or stop, and how many there are |
| Buses | distance to the nearest stop, and how many there are |
| Parks & green space | share of the area that is parks or woods, and distance to the nearest one |
| Running paths | km of paths through parks and woods |
| Gyms & sports centres | distance to the nearest gym, sports centre or outdoor gym, and how many there are |
| Cheap groceries | walk to the nearest supermarket and the nearest budget chain (with real walking routes) |
| Cafés & restaurants, Healthcare, Schools & childcare | distance to the nearest, and how many there are |

The total is the average of the categories, weighted by the sliders. A weight of 0 leaves a category out and hides it from the map.

## Stack

Everything is open source:

- [SvelteKit](https://svelte.dev/docs/kit) 3 and Svelte 5, deployed with `@sveltejs/adapter-cloudflare` to Cloudflare Workers. The page is prerendered.
- [MapLibre GL JS](https://maplibre.org) 6 for the map.
- [OpenFreeMap](https://openfreemap.org) vector tiles (OpenStreetMap data) serve as both the basemap and the scoring data. They are decoded in the browser with `@mapbox/vector-tile`.
- [Photon](https://photon.komoot.io) for address search, and for gyms, which the vector tiles leave out.
- [FOSSGIS OSRM](https://routing.openstreetmap.de) for walking routes to supermarkets.
- [Transitous](https://transitous.org) (open-source MOTIS) for commute times by public transport, walking, cycling and driving.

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

To deploy from GitHub on every push, connect the repository in the Cloudflare dashboard (**Workers & Pages** > **Create** > **Import a repository**) and set:

- **Build command:** `npm run build`
- **Deploy command:** `npx cf deploy --prebuilt`

`cf` 1.1 can't set up SvelteKit projects itself, so it deploys the build output the SvelteKit adapter writes. Plain `cf deploy` and `wrangler deploy` don't work for this project.

The free services have terms; this is how the site meets them:

- **Contact email:** launchniche.apps@gmail.com is in the page footer, as both [FOSSGIS](https://www.fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/) and [Transitous](https://transitous.org/api/) require. Update it there if it changes.
- **Open source and non-commercial:** the code is public under the MIT licence and the site is non-commercial, as [Transitous](https://transitous.org/api/) requires. Contact them before going over about 720 trip lookups a day; each place you go often costs one lookup per scored address.
- **FOSSGIS** allows one request a second (the site spaces its requests) and isn't for high-traffic websites.

## Code

- `src/lib/score.ts`: the categories, their tile selectors (one definition is used for both scoring and drawing), and the scoring.
- `src/lib/tiles.ts`: fetches and decodes the vector tiles around a point, and looks up gyms in Photon.
- `src/lib/travel.ts`: commute times (Transitous) and walking routes (FOSSGIS OSRM, one request a second).
- `src/lib/PlaceSearch.svelte`: the address search box, used for the address and for places you go often.
- `src/lib/MapView.svelte`: the map.
- `src/routes/+page.svelte`: search, score, sliders and stats.

## Known limits

- **Strava isn't used.** Since November 2024, Strava's API terms only allow showing an athlete's data to that athlete. Running routes come from OpenStreetMap paths through parks and woods instead.
- **Cheap supermarkets** are recognised by discount-chain name (Aldi, Lidl, Pak'nSave…), because there is no open price data. Edit `BUDGET` in `src/lib/score.ts` for your area.
- **Bus route lines and painted (unprotected) bike lanes** are not in the vector tiles. Bus stops and separated cycleways are. Adding them would need the Overpass API, whose public servers were overloaded during development (15–46 s responses and frequent 502 errors).
- **Gyms** are looked up in Photon by OpenStreetMap tag, because the vector tiles leave them out. Photon returns at most 50 per lookup, which only matters in the very densest areas.
- **Commute times** assume leaving at 8 am on the next weekday, in your own time zone, so the hour is off when you score places abroad. Driving times assume no traffic. Walking, cycling or driving trips over two hours show as "–".
- **Your places and preferences** reset when you reload the page.
- **Shared public services:** Photon, OSRM and OpenFreeMap are free under fair-use policies. That's fine for a personal or low-traffic site. For real traffic, self-host Photon and OSRM (both open source) or add caching.
- **Map data quality:** scores are only as complete as OpenStreetMap is in that area.

## Licence

[MIT](LICENSE). Map data © OpenStreetMap contributors, under the [ODbL](https://www.openstreetmap.org/copyright).
