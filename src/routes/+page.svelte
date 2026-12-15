<script lang="ts">
	import type { Feature, FeatureCollection, Geometry } from 'geojson';
	import MapView from '#lib/MapView.svelte';
	import PlaceSearch, { type Place } from '#lib/PlaceSearch.svelte';
	import { loadFeatures, loadPlaces } from '#lib/tiles.ts';
	import { osrm, travelTimes } from '#lib/travel.ts';
	import {
		analyse, CATEGORIES, COMMUTE, commuteScore, fastest, fmtDist, fmtMin, GYM_TAGS, keep, MODES, RADIUS, total, walkMin,
		type Mode, type Result, type Shop, type Times
	} from '#lib/score.ts';

	type Walk = { shop: Shop; why: string; m: number; min: number; line: [number, number][] };
	type Trip = { place: Place; times?: Times | null }; // null: the lookup failed

	const ROWS = [COMMUTE, ...CATEGORIES];
	let query = $state('');
	let place = $state<Place>();
	let result = $state<Result>();
	let walks = $state<Walk[]>([]);
	let weights = $state(Object.fromEntries(ROWS.map((c) => [c.id, c.weight])));
	let busy = $state(false);
	let error = $state('');
	let trips = $state<Trip[]>([]);
	let tripQuery = $state('');
	let limit = $state(30); // minutes each way that still get full marks
	let use = $state<Record<Mode, boolean>>({ walk: true, bike: true, transit: true, car: true });

	const commute = $derived(commuteScore(trips.flatMap((t) => (t.times ? [t.times] : [])), use, limit));
	const scores = $derived<Record<string, number> | undefined>(result && { ...result.scores, ...(commute === undefined ? {} : { commute }) });
	const score = $derived(scores && total(scores, weights));
	const center = $derived<[number, number] | undefined>(place && [place.lon, place.lat]);
	const feature = (kind: string, geometry: Geometry, text = ''): Feature => ({ type: 'Feature', properties: { kind, text }, geometry });
	const marks = $derived<FeatureCollection>({
		type: 'FeatureCollection',
		features: place
			? [
					feature('radius', { type: 'Polygon', coordinates: [circle(place)] }),
					...(result ? [feature('trail', { type: 'MultiLineString', coordinates: result.trails.map((s) => s.map(toLonLat)) })] : []),
					...(result?.gyms.map((g) => feature('gym', { type: 'Point', coordinates: g.ll }, g.name)) ?? []),
					...walks.map((w) => feature('route', { type: 'LineString', coordinates: w.line })),
					...walks.map((w) => feature('label', { type: 'Point', coordinates: w.shop.ll }, `${w.shop.name} · ${w.min} min walk`)),
					feature('center', { type: 'Point', coordinates: [place.lon, place.lat] })
				]
			: []
	});

	// Analysis works in metres east/north of the place; the map wants lon/lat.
	function toLonLat([x, y]: [number, number]) {
		const ky = 111320, kx = ky * Math.cos((place!.lat * Math.PI) / 180);
		return [place!.lon + x / kx, place!.lat + y / ky];
	}

	function circle({ lon, lat }: Place) {
		const ky = 111320, kx = ky * Math.cos((lat * Math.PI) / 180);
		return Array.from({ length: 65 }, (_, i) => {
			const a = (i / 64) * 2 * Math.PI;
			return [lon + (RADIUS * Math.cos(a)) / kx, lat + (RADIUS * Math.sin(a)) / ky];
		});
	}

	let run = 0;
	async function go(p: Place) {
		const id = ++run;
		place = p;
		query = p.label;
		result = undefined;
		walks = [];
		error = '';
		busy = true;
		timeTrips(trips);
		try {
			const [feats, gyms] = await Promise.all([
				loadFeatures(p.lat, p.lon, RADIUS * 1.25, keep),
				loadPlaces(p.lat, p.lon, RADIUS * 1.25, GYM_TAGS)
			]);
			const r = analyse([...feats, ...gyms]);
			if (id !== run) return;
			result = r;
			busy = false;
			const nearest = r.shops[0], cheap = r.shops.find((s) => s.budget);
			const targets: [Shop, string][] = [];
			if (nearest) targets.push([nearest, nearest.budget ? 'Nearest supermarket, a budget chain' : 'Nearest supermarket']);
			if (cheap && cheap !== nearest) targets.push([cheap, 'Nearest budget supermarket']);
			const found = await Promise.all(targets.map(([shop, why]) => walk(p, shop, why).catch(() => undefined)));
			if (id === run) walks = found.filter((w) => w !== undefined);
		} catch (err) {
			if (id !== run) return;
			error = `Couldn't load map data: ${(err as Error).message}`;
			busy = false;
		}
	}

	// Real walking routes from the FOSSGIS OSRM server (OpenStreetMap footpaths).
	async function walk(from: Place, shop: Shop, why: string): Promise<Walk | undefined> {
		const { routes } = await osrm(`routed-foot/route/v1/driving/${from.lon},${from.lat};${shop.ll[0]},${shop.ll[1]}?overview=full&geometries=geojson`);
		const route = routes?.[0];
		return route && { shop, why, m: route.distance, min: Math.max(1, Math.round(route.duration / 60)), line: route.geometry.coordinates };
	}

	// Travel times from the scored place to your places; answers for an older search are dropped.
	async function timeTrips(list: Trip[]) {
		const todo = [...list]; // a place removed meanwhile must not shift the answers onto the others
		if (!place || !todo.length) return;
		const id = run;
		for (const t of todo) t.times = undefined;
		const times = await travelTimes(place, todo.map((t) => t.place));
		if (id === run) todo.forEach((t, i) => (t.times = times[i]));
	}

	function addTrip(p: Place) {
		tripQuery = '';
		trips.push({ place: p });
		timeTrips([trips[trips.length - 1]]);
	}
</script>

<svelte:head>
	<title>{place && score !== undefined ? `${score}/100 · ${place.label}` : 'Neighbourhood Score'}</title>
	<meta
		name="description"
		content="Score any address from 0 to 100 for bike paths, trains, buses, parks, running paths, cheap groceries, your commute and more, weighted by what matters to you."
	/>
</svelte:head>

<main>
	<section class="top">
		<h1>Neighbourhood Score</h1>
		<PlaceSearch id="q" label="Address" placeholder="Search an address…" button="Score" near={place} bind:value={query} onpick={go} />
		<p class="hint">…or click anywhere on the map.</p>

		<div class="hero" aria-live="polite">
			<div class="ring">
				<svg viewBox="0 0 120 120" aria-hidden="true">
					<circle class="track" cx="60" cy="60" r="52" />
					{#if score}<circle class="fill" cx="60" cy="60" r="52" pathLength="100" stroke-dasharray="{score} 100" />{/if}
				</svg>
				<p><strong>{busy ? '…' : (score ?? '–')}</strong><span>out of 100</span></p>
			</div>
			<p class="place">{place?.label ?? 'Search an address to score it.'}</p>
		</div>
		{#if error}<p class="error" role="alert">{error}</p>{/if}
	</section>

	<section class="weights" aria-labelledby="weights-title">
		<h2 id="weights-title">What matters to you</h2>
		<p class="sub">Set how much each one counts. At 0 it's left out of the score and hidden from the map.</p>
		<ul>
			{#each ROWS as c (c.id)}
				{@const s = scores?.[c.id]}
				<li class:off={weights[c.id] === 0} style:--c={c.color}>
					<span class="name">{c.name}</span>
					<span class="val">{s === undefined ? '–' : Math.round(s)}</span>
					<div class="meter" aria-hidden="true"><i style:width="{s ?? 0}%"></i></div>
					<label for="w-{c.id}">Importance</label>
					<input id="w-{c.id}" type="range" min="0" max="10" bind:value={weights[c.id]} aria-label="Importance of {c.name}" />
					<span class="w">{weights[c.id]}</span>
					{#if c.id === 'commute'}
						<div class="trips">
							<PlaceSearch id="trip" label="Add a place you go often" placeholder="Add work, school, family…" button="Add" near={place} bind:value={tripQuery} onpick={addTrip} />
							{#each trips as t, i}
								<div class="trip">
									<p class="to">
										<span title={t.place.label}>{t.place.label}</span>
										<button class="x" onclick={() => trips.splice(i, 1)} aria-label="Remove {t.place.label}">×</button>
									</p>
									{#if t.times}
										{@const best = fastest(t.times, use)}
										<p class="modes">
											{#each MODES as m}<span class:best={m.id === best} class:unused={!use[m.id]}>{m.name} {fmtMin(t.times[m.id])}</span>{/each}
										</p>
									{:else}
										<p class="modes">
											{t.times === null
												? "Couldn't get travel times. Try scoring the address again."
												: place
													? 'Working out travel times…'
													: 'Score an address to see travel times.'}
										</p>
									{/if}
								</div>
							{/each}
							<label for="limit">Happy with up to <b>{limit} min</b> each way</label>
							<input id="limit" type="range" min="5" max="120" step="5" bind:value={limit} />
							<p class="hint">Full marks up to this, falling to zero at {fmtMin(limit * 2)}.</p>
							<fieldset>
								<legend>Ways you'd travel</legend>
								{#each MODES as m}<label><input type="checkbox" bind:checked={use[m.id]} /> {m.name}</label>{/each}
							</fieldset>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
		<details>
			<summary>How the score works</summary>
			<p>
				Each category gets 0–100 from what's within {fmtDist(RADIUS)} (about a 15-minute walk). Closer and more is better, with full
				marks for things a few minutes away. The big number is the average of the categories, weighted by your sliders.
			</p>
			<p>
				Everything comes from OpenStreetMap, so it's only as complete as the local map. "Protected" bike paths are ones mapped as
				separate cycleways. Running paths are footpaths through parks and woods. Budget supermarkets are spotted by chain name (Aldi,
				Lidl and similar), since there's no open price data.
			</p>
			<p>
				Each place you go often is timed by the quickest way you'd travel: walking, cycling or driving on OpenStreetMap roads and
				paths (driving assumes no traffic), or public transport leaving at 8 am on the next weekday. A trip gets full marks up to your
				limit and zero at double it, and the category averages your trips.
			</p>
		</details>
	</section>

	<div class="map">
		<MapView {center} {weights} {marks} onpick={(lon, lat) => go({ label: `Pin at ${lat.toFixed(5)}, ${lon.toFixed(5)}`, lon, lat })} />
	</div>

	<section class="stats" aria-labelledby="stats-title">
		<h2 id="stats-title">Within {fmtDist(RADIUS)}</h2>
		{#if result}
			{#each CATEGORIES as c (c.id)}
				<div class="stat" class:off={weights[c.id] === 0} style:--c={c.color}>
					<h3>{c.name}</h3>
					<ul>
						{#each result.facts[c.id] as fact}<li>{fact}</li>{/each}
					</ul>
					{#if c.id === 'groceries'}
						{#each walks as w (w.shop)}
							<p class="walk"><b>{w.why}:</b> {w.shop.name || 'Unnamed'}, {w.min} min walk ({fmtDist(w.m)})</p>
						{/each}
						<ol class="shops">
							{#each result.shops.filter((s) => s.d <= RADIUS * 1.25).slice(0, 6) as s (s)}
								<li>
									<span>{s.name || 'Supermarket'}</span>
									{#if s.budget}<em class="badge">budget</em>{/if}
									<span class="d">{fmtDist(s.d)} · ~{walkMin(s.d)} min</span>
								</li>
							{/each}
						</ol>
					{/if}
				</div>
			{/each}
		{:else}
			<p class="empty">{busy ? 'Reading the map…' : 'Search an address to see what is within a 15-minute walk.'}</p>
		{/if}
		<footer>
			Data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors
			(<a href="https://www.openstreetmap.org/fixthemap">fix the map</a>). Map tiles by <a href="https://openfreemap.org">OpenFreeMap</a>,
			search by <a href="https://photon.komoot.io">Photon</a>, walking routes by <a href="https://routing.openstreetmap.de">FOSSGIS OSRM</a>,
			travel times by <a href="https://transitous.org">Transitous</a> (<a href="https://transitous.org/sources/">sources</a>).
			<br />Contact: <a href="mailto:launchniche.apps@gmail.com">launchniche.apps@gmail.com</a>
		</footer>
	</section>
</main>

<style>
	:global(body) {
		margin: 0;
	}
	main {
		--ink: #191919;
		--ink-2: #666666;
		--line: rgba(11, 11, 11, 0.1);
		display: grid;
		grid-template-columns: 340px 1fr 320px;
		grid-template-rows: auto 1fr;
		grid-template-areas: 'top map stats' 'weights map stats';
		height: 100dvh;
		color-scheme: light;
		color: var(--ink);
		background: #f9f9f9;
		font: 14px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif;
	}
	section {
		background: #fff;
		padding: 16px 20px;
		min-height: 0;
	}
	.top {
		grid-area: top;
		border-right: 1px solid var(--line);
		border-bottom: 1px solid var(--line);
	}
	.weights {
		grid-area: weights;
		overflow-y: auto;
		border-right: 1px solid var(--line);
	}
	.map {
		grid-area: map;
		min-height: 0;
	}
	.stats {
		grid-area: stats;
		overflow-y: auto;
		border-left: 1px solid var(--line);
	}
	h1 {
		font-size: 18px;
		margin: 0 0 12px;
	}
	h2 {
		font-size: 15px;
		margin: 0 0 4px;
	}
	a {
		color: inherit;
	}
	.hint,
	.sub,
	.place,
	details,
	footer {
		color: var(--ink-2);
		font-size: 12px;
	}
	.hint {
		margin: 6px 0 0;
	}
	.hero {
		display: flex;
		align-items: center;
		gap: 16px;
		margin-top: 16px;
	}
	.ring {
		position: relative;
		flex: none;
		width: 120px;
		height: 120px;
	}
	.ring svg {
		transform: rotate(-90deg);
	}
	.ring circle {
		fill: none;
		stroke-width: 10;
	}
	.track {
		stroke: #e7e7e7;
	}
	.fill {
		stroke: var(--ink);
		stroke-linecap: round;
		transition: stroke-dasharray 0.4s;
	}
	.ring p {
		position: absolute;
		inset: 0;
		margin: 0;
		display: grid;
		place-content: center;
		text-align: center;
	}
	.ring strong {
		font-size: 48px;
		font-weight: 600;
		line-height: 1;
	}
	.ring span {
		font-size: 11px;
		color: var(--ink-2);
	}
	.place {
		font-size: 13px;
		color: var(--ink);
		margin: 0;
	}
	.error {
		margin: 12px 0 0;
		padding: 8px 10px;
		border-left: 3px solid #dc3c3d;
		background: #fdf0f0;
		font-size: 13px;
	}
	.sub {
		margin: 0 0 14px;
	}
	.weights ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 16px;
	}
	.weights li {
		display: grid;
		grid-template-columns: auto 1fr auto;
		align-items: center;
		gap: 4px 8px;
	}
	.off {
		opacity: 0.45;
	}
	.name {
		grid-column: 1 / 3;
		font-weight: 600;
	}
	.val,
	.w {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.val {
		font-weight: 600;
	}
	.meter {
		grid-column: 1 / -1;
		height: 8px;
		border-radius: 4px;
		background: color-mix(in srgb, var(--c) 18%, #fff);
		overflow: hidden;
	}
	.meter i {
		display: block;
		height: 100%;
		border-radius: 4px;
		background: var(--c);
		transition: width 0.4s;
	}
	.weights label,
	.w {
		font-size: 12px;
		color: var(--ink-2);
	}
	input[type='range'] {
		width: 100%;
		margin: 0;
		accent-color: var(--ink);
	}
	details {
		margin-top: 20px;
	}
	summary {
		cursor: pointer;
		color: var(--ink);
	}
	.stat {
		padding: 12px 0;
		border-top: 1px solid var(--line);
	}
	.stat h3 {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 0 4px;
		font-size: 14px;
	}
	.stat h3::before {
		content: '';
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--c);
	}
	.stat ul,
	.shops {
		list-style: none;
		margin: 0;
		padding: 0;
		font-size: 13px;
		color: var(--ink-2);
	}
	.walk {
		margin: 6px 0;
		font-size: 13px;
	}
	.shops li {
		display: flex;
		align-items: baseline;
		gap: 6px;
		padding: 4px 0;
		border-bottom: 1px dashed var(--line);
	}
	.shops .d {
		margin-left: auto;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.badge {
		font-style: normal;
		font-size: 11px;
		font-weight: 600;
		padding: 0 6px;
		border-radius: 999px;
		color: var(--ink);
		background: color-mix(in srgb, #f2a600 30%, #fff);
	}
	.empty {
		color: var(--ink-2);
	}
	footer {
		margin-top: 16px;
	}
	.trips {
		grid-column: 1 / -1;
		min-width: 0; /* long place names truncate instead of widening the column */
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 8px;
		margin-top: 8px;
		padding: 12px;
		border-radius: 8px;
		background: #f5f5f5;
	}
	.trips .hint,
	.trip p {
		margin: 0;
	}
	.to {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
		font-weight: 600;
	}
	.to span {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.x {
		border: 0;
		padding: 0 4px;
		background: none;
		font: inherit;
		font-size: 18px;
		line-height: 1;
		color: var(--ink-2);
		cursor: pointer;
	}
	.modes {
		display: flex;
		flex-wrap: wrap;
		gap: 0 10px;
		font-size: 12px;
		color: var(--ink-2);
	}
	.best {
		color: var(--ink);
		font-weight: 600;
	}
	.unused {
		text-decoration: line-through;
	}
	fieldset {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		margin: 0;
		padding: 0;
		border: 0;
	}
	legend {
		padding: 0;
		margin-bottom: 4px;
		font-size: 12px;
		color: var(--ink-2);
	}
	fieldset input {
		accent-color: var(--ink);
	}
	@media (max-width: 960px) {
		main {
			height: auto;
			grid-template-columns: 1fr;
			grid-template-rows: auto 60vh auto auto;
			grid-template-areas: 'top' 'map' 'weights' 'stats';
		}
		section {
			border: 0 !important;
		}
	}
</style>
