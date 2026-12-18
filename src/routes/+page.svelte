<script lang="ts">
	import type { Feature, FeatureCollection, Geometry } from 'geojson';
	import { ChevronDown, ChevronUp, Moon, StickyNote, Sun } from 'lucide-static';
	import { onMount } from 'svelte';
	import { replaceState } from '$app/navigation';
	import MapView from '#lib/MapView.svelte';
	import PlaceSearch, { nameAt, type Place } from '#lib/PlaceSearch.svelte';
	import { loadFeatures, loadHeights, loadPlaces } from '#lib/tiles.ts';
	import { loadAway, osrm, travelTimes, type Routes } from '#lib/travel.ts';
	import { inLondon, loadZones, zoneAt } from '#lib/zones.ts';
	import {
		analyse, CATEGORIES, COMMUTE, commuteScore, DOCK_TAGS, fastest, fmtDist, fmtMin, GRID, GYM_TAGS, keep, MODES, PRESETS, RADIUS, total, walkMin,
		type Mode, type Result, type Shop, type Times
	} from '#lib/score.ts';

	type Walk = { shop: Shop; why: string; m: number; min: number; line: [number, number][] };
	type Trip = { place: Place; times?: Times | null; routes?: Routes; show?: Mode }; // null: the lookup failed; show: the route on the map
	type Saved = {
		place: Place;
		scores: Record<string, number>;
		times: Record<string, Times | null | undefined>; // by trip, keyed by ll(); undefined: looking
		rent?: number | null; // as typed, per the list's `per`; no currency, it's the number on the listing
		note?: string;
		beds?: number | null; // 0 is a studio
	};
	const SORTS = { score: 'Score', value: 'Best value', rent: 'Cheapest rent', mine: 'My order' };
	type Sort = keyof typeof SORTS;
	type List = { name: string; places: Saved[]; per?: 'month' | 'week'; sort?: Sort }; // in 'mine' order, places are as you arranged them
	const BEDS = ['Studio', '1 bed', '2 beds', '3 beds', '4 beds', '5+ beds'];
	const rentOf = (s: Saved) => (s.rent && s.rent > 0 ? s.rent : undefined);
	/** Score points per 100 of rent: higher is better value. */
	const value = (total: number, s: Saved) => (rentOf(s) ? Math.round((total / rentOf(s)!) * 1000) / 10 : undefined);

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
	let ready = $state(false); // settings read from the link or storage
	let lists = $state<List[]>([{ name: 'Shortlist', places: [] }]);
	let active = $state(0); // the list shown, and the one the score's button adds to
	let comparing = $state(false);
	let zones = $state<FeatureCollection>(); // London fare zones, loaded once a London place is on screen
	const zoneOf = (p?: { lon: number; lat: number }) => (zones && p && inLondon(p.lon, p.lat) ? zoneAt(zones, p.lon, p.lat) : undefined);
	const ZONE_NOTE = 'Approximate: fare zones belong to stations, so this is the zone of the nearest stations (OpenStreetMap).';
	const list = $derived(lists[active] ?? lists[0]);
	let copied = $state(false);
	let fit = $state<[number, number][]>(); // points the map zooms out to show
	let docks = $state<Record<string, { d: number; name: string } | null | undefined>>({}); // nearest bike share dock to each of your places, by ll(); null: none; undefined: looking

	/** Map scores plus a commute score from these trip times, once there are any. */
	function withCommute(map: Record<string, number>, times: (Times | null | undefined)[]): Record<string, number> {
		const commute = commuteScore(times.filter((t): t is Times => !!t), use, limit);
		return commute === undefined ? map : { ...map, commute };
	}
	const scores = $derived(result && withCommute(result.scores, trips.map((t) => t.times)));
	// The shortlist re-ranks live as you change the sliders, your places or your limit.
	const ranked = $derived(
		list.places
			.map((s) => {
				const all = withCommute(s.scores, trips.map((t) => s.times[ll(t.place)]));
				return { ...s, src: s, all, total: total(all, weights) }; // src: the saved place itself, for editing its rent
			})
			.sort((a, b) => {
				const by = list.sort ?? 'score', score = b.total - a.total;
				if (by === 'mine') return 0; // a stable sort keeps the list's own order
				if (by === 'value') return (value(b.total, b.src) ?? -1) - (value(a.total, a.src) ?? -1) || score;
				if (by === 'rent') return (rentOf(a.src) ?? Infinity) - (rentOf(b.src) ?? Infinity) || score; // no rent: last, by score
				return score;
			})
	);
	let noting = $state<string>(); // the place whose note is open for editing, by ll()
	const cheapest = $derived(Math.min(...ranked.map((s) => rentOf(s.src) ?? Infinity)));
	const bestValue = $derived(Math.max(...ranked.map((s) => value(s.total, s.src) ?? -1)));
	const isSaved = $derived(!!place && list.places.some((s) => ll(s.place) === ll(place!)));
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
					...trips.flatMap((t) => {
						const m = shown(t), name = t.place.label.split(',')[0];
						const at = feature('trip', { type: 'Point', coordinates: [t.place.lon, t.place.lat] },
							m ? `${name} · ${fmtMin(t.times![m])} ${MODES.find((x) => x.id === m)!.after}` : name);
						return [...(m ? t.routes![m]!.map((l) => feature(l.walk ? 'trip-walk' : 'trip-ride', { type: 'LineString', coordinates: l.line })) : []), at];
					}),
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
		if (!p.label) nameAt(p.lat, p.lon).then((name) => { if (id === run) place!.label = query = name; });
		try {
			const [feats, gyms, heights, away] = await Promise.all([
				loadFeatures(p.lat, p.lon, RADIUS * 1.25, keep),
				loadPlaces(p.lat, p.lon, RADIUS * 1.25, GYM_TAGS),
				loadHeights(p.lat, p.lon, GRID).catch(() => undefined), // without heights the rest still scores
				loadAway(p).catch(() => undefined)
			]);
			const r = analyse([...feats, ...gyms], heights, away);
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

	// The commute row's details: the quickest way to each place.
	const commuteFacts = $derived(
		trips.length
			? trips.map((t) => {
					const m = t.times ? fastest(t.times, use) : undefined, name = t.place.label.split(',')[0];
					return m ? `${name} · ${fmtMin(t.times![m])} ${MODES.find((x) => x.id === m)!.after}` : `${name} · ${t.times === null ? 'no travel times' : 'working out…'}`;
				})
			: ['Add the places you go often, under "Places you go often", to score your commute.']
	);

	const factsFor = (id: string) => (id === 'commute' ? commuteFacts : (result?.facts[id] ?? ['Search an address to see what is nearby.']));

	/** The mode whose route a trip shows: the one picked, else the quickest way you'd travel. */
	const shown = (t: Trip) => (t.show && t.routes?.[t.show] ? t.show : t.times ? fastest(t.times, use) : undefined);
	function showRoute(t: Trip, m = shown(t)) {
		t.show = m;
		if (place && m && t.routes?.[m]) fit = [[place.lon, place.lat], ...t.routes[m]!.flatMap((l) => l.line)];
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
		for (const t of todo) t.times = t.routes = undefined;
		const found = await travelTimes(place, todo.map((t) => t.place));
		if (id === run) todo.forEach((t, i) => ((t.times = found[i]?.times ?? null), (t.routes = found[i]?.routes)));
	}

	function locate() {
		error = '';
		if (!navigator.geolocation) {
			error = "This browser can't share your location.";
			return;
		}
		navigator.geolocation.getCurrentPosition(
			(pos) => go({ label: '', lat: pos.coords.latitude, lon: pos.coords.longitude }),
			(e) => (error = `Couldn't get your location: ${e.message}`)
		);
	}

	// The address and your settings live in the link, so it can be shared and a reload keeps them.
	const ll = (p: Place) => `${+p.lat.toFixed(5)},${+p.lon.toFixed(5)}`;
	function toQuery() {
		const q = new URLSearchParams();
		if (place) {
			if (place.label) q.set('q', place.label);
			q.set('ll', ll(place));
		}
		for (const c of ROWS) if (weights[c.id] !== c.weight) q.set(c.id, String(weights[c.id]));
		for (const t of trips) q.append('to', `${ll(t.place)},${t.place.label}`);
		if (limit !== 30) q.set('limit', String(limit));
		const by = MODES.filter((m) => use[m.id]).map((m) => m.id);
		if (by.length < MODES.length) q.set('by', by.join(','));
		return q.toString().replaceAll('%2C', ',');
	}

	/** Reads a link made by toQuery; anything malformed is left at its default. */
	function fromQuery(search: string) {
		const q = new URLSearchParams(search);
		const num = (v: string | null | undefined, lo: number, hi: number) => (v && +v >= lo && +v <= hi ? +v : undefined);
		const at = (v: string): Place | undefined => {
			const [lat, lon, ...label] = v.split(',');
			const p = { lat: num(lat, -90, 90), lon: num(lon, -180, 180), label: label.join(',') };
			return p.lat === undefined || p.lon === undefined ? undefined : (p as Place);
		};
		for (const c of ROWS) weights[c.id] = Math.round(num(q.get(c.id), 0, 10) ?? c.weight);
		trips = q.getAll('to').flatMap((v) => at(v) ?? []).map((p) => ({ place: p }));
		limit = Math.round(num(q.get('limit'), 5, 120) ?? 30);
		if (q.has('by')) for (const m of MODES) use[m.id] = q.get('by')!.split(',').includes(m.id);
		const p = at(`${q.get('ll')},${q.get('q') ?? ''}`);
		if (p) go(p);
	}

	// Storage can be blocked (private browsing, strict cookie settings); the site works without it.
	const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
	const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* not kept */ } };

	let dark = $state(false); // app.html sets the theme before first paint; this follows it
	function toggleTheme() {
		dark = !dark;
		document.documentElement.dataset.theme = dark ? 'dark' : 'light';
		store('theme', dark ? 'dark' : 'light');
	}

	onMount(() => {
		dark = document.documentElement.dataset.theme === 'dark';
		try {
			const valid = (ps: Saved[] = []) => ps.filter((s) => s?.place && s.scores && s.times);
			const kept = JSON.parse(stored('lists') ?? 'null');
			if (kept?.lists?.length) {
				lists = kept.lists.map((l: List) => ({ name: String(l.name || 'List'), places: valid(l.places), per: l.per === 'week' ? 'week' : 'month', sort: l.sort && l.sort in SORTS ? l.sort : 'score' }));
				active = Math.min(Math.max(0, kept.active | 0), lists.length - 1);
			} else lists[0].places = valid(JSON.parse(stored('saved') ?? '[]')); // the single shortlist of earlier versions
		} catch { /* unreadable: start a new shortlist */ }
		fromQuery(location.search || (stored('setup') ?? '')); // a visit without a link picks up where you left off
		ready = true;
	});

	$effect(() => {
		const near = [place, ...(comparing ? ranked.map((s) => s.place) : [])];
		if (!zones && near.some((p) => p && inLondon(p.lon, p.lat))) loadZones().then((z) => (zones = z), () => { /* no zones shown */ });
	});

	$effect(() => {
		const json = JSON.stringify({ lists, active });
		if (ready) store('lists', json);
	});

	$effect(() => {
		const q = toQuery();
		if (!ready) return;
		const t = setTimeout(() => {
			replaceState(q ? `?${q}` : location.pathname, {});
			store('setup', q);
		}, 400); // browsers throttle history updates, and a slider changes on every step
		return () => clearTimeout(t);
	});

	function toggleSave() {
		if (isSaved) list.places = list.places.filter((s) => ll(s.place) !== ll(place!));
		else
			list.places.push({
				place: { ...place! },
				scores: result!.scores,
				times: Object.fromEntries(trips.filter((t) => t.times !== undefined).map((t) => [ll(t.place), t.times ?? null]))
			});
	}

	// Saved places need times to your places too, including ones you add later.
	$effect(() => {
		for (const s of lists.flatMap((l) => l.places))
			for (const t of trips) {
				const k = ll(t.place);
				if (k in s.times) continue;
				s.times[k] = undefined; // asked; not kept, so a lookup cut short by leaving is asked again next visit
				travelTimes(s.place, [t.place]).then(([x]) => (s.times[k] = x?.times ?? null));
			}
	});

	/** Names a new list, or renames `l`. */
	function nameList(l?: List) {
		const name = prompt('Name this list', l?.name ?? `List ${lists.length + 1}`)?.trim();
		if (!name) return;
		if (l) l.name = name;
		else {
			lists.push({ name, places: [] });
			active = lists.length - 1;
		}
	}
	/** Switching to your own order starts from the order on screen. */
	function sortBy(by: Sort) {
		const shown = ranked.map((r) => r.src);
		list.sort = by;
		if (by === 'mine') list.places = shown;
	}
	function move(s: Saved, by: -1 | 1) {
		const ps = list.places, i = ps.indexOf(s), j = i + by;
		if (i >= 0 && j >= 0 && j < ps.length) [ps[i], ps[j]] = [ps[j], ps[i]];
	}

	function deleteList() {
		if (list.places.length && !confirm(`Delete "${list.name}" and the ${list.places.length} places on it?`)) return;
		lists.splice(active, 1);
		if (!lists.length) lists.push({ name: 'Shortlist', places: [] });
		active = Math.min(active, lists.length - 1);
		comparing = false;
	}

	// Whether you could take a share bike: the nearest dock to each place you go, once per place.
	const DOCK_REACH = 500; // metres: about a 6-minute walk
	$effect(() => {
		for (const t of trips) {
			const k = ll(t.place);
			if (k in docks) continue;
			docks[k] = undefined;
			loadPlaces(t.place.lat, t.place.lon, DOCK_REACH, DOCK_TAGS)
				.then((fs) => {
					const near = fs.map((f) => ({ d: Math.hypot(...f.geom[0][0]), name: f.p.name as string })).sort((a, b) => a.d - b.d)[0];
					docks[k] = near && near.d <= DOCK_REACH ? near : null;
				})
				.catch(() => delete docks[k]); // try again next time
		}
	});

	async function copyLink() {
		try {
			await navigator.clipboard.writeText(`${location.origin}${location.pathname}?${toQuery()}`);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			error = "Couldn't copy the link. Copy it from the address bar instead.";
		}
	}

	const isPreset = (name: string) => ROWS.every((c) => weights[c.id] === (PRESETS[name][c.id] ?? c.weight));

	function addTrip(p: Place) {
		tripQuery = '';
		trips.push({ place: p });
		const t = trips[trips.length - 1];
		timeTrips([t]).then(() => showRoute(t)); // zoom out to show the new place and the way there
	}
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && (comparing = false)} />

<svelte:head>
	<title>{place && score !== undefined ? `${score}/100 · ${place.label}` : 'Neighbourhood Score'}</title>
	<meta
		name="description"
		content="Score any address from 0 to 100 for bike paths, trains, buses, parks, quiet streets, hills, cheap groceries, your commute and more, weighted by what matters to you. Shortlist and compare places."
	/>
</svelte:head>

<main>
	<section class="top">
		<div class="title">
			<h1>Neighbourhood Score</h1>
			<button class="icon" onclick={toggleTheme} aria-label={dark ? 'Use light mode' : 'Use dark mode'} title={dark ? 'Light mode' : 'Dark mode'}>
				{@html dark ? Sun : Moon}
			</button>
		</div>
		<PlaceSearch id="q" label="Address" placeholder="Search an address…" button="Score" near={place} bind:value={query} onpick={go} />
		<p class="hint">…or click anywhere on the map, or <button class="link" onclick={locate}>use where you are</button>.</p>

		<div class="hero" aria-live="polite">
			<div class="ring">
				<svg viewBox="0 0 120 120" aria-hidden="true">
					<circle class="track" cx="60" cy="60" r="52" />
					{#if score}<circle class="fill" cx="60" cy="60" r="52" pathLength="100" stroke-dasharray="{score} 100" />{/if}
				</svg>
				<p><strong>{busy ? '…' : (score ?? '–')}</strong><span>out of 100</span></p>
			</div>
			<div>
				<p class="place">{place ? place.label || 'Finding a name for this spot…' : 'Search an address to score it.'}</p>
				{#if zoneOf(place)}<p class="zone" title={ZONE_NOTE}>London fare zone {zoneOf(place)}</p>{/if}
				{#if result}
					<p class="actions">
						<button class="link" aria-pressed={isSaved} onclick={toggleSave}>{isSaved ? `★ In ${list.name}` : `☆ Add to ${list.name}`}</button>
						<button class="link" onclick={copyLink}>{copied ? 'Link copied' : 'Copy link'}</button>
					</p>
				{/if}
			</div>
		</div>
		{#if error}<p class="error" role="alert">{error}</p>{/if}
	</section>

	<section class="weights" aria-labelledby="weights-title">
		<div class="head">
			<h2 id="weights-title">Breakdown</h2>
			<div class="presets" role="group" aria-label="Start from">
				{#each Object.keys(PRESETS) as name}
					<button aria-pressed={isPreset(name)} onclick={() => ROWS.forEach((c) => (weights[c.id] = PRESETS[name][c.id] ?? c.weight))}>{name}</button>
				{/each}
			</div>
		</div>
		<p class="sub">Tap a category for details and to set how much it counts.</p>
		<ul class="cats">
			{#each ROWS as c (c.id)}
				{@const s = scores?.[c.id]}
				<li class:off={weights[c.id] === 0} style:--c={c.color}>
					<details>
						<summary>
							<span class="ico" aria-hidden="true">{@html c.icon}</span>
							<span class="name">{c.name}</span>
							<span class="meter" aria-hidden="true"><i style:width="{s ?? 0}%"></i></span>
							<span class="val">{s === undefined ? '–' : Math.round(s)}</span>
						</summary>
						<div class="body">
							<ul class="facts">
								{#each factsFor(c.id) as fact}<li>{fact}</li>{/each}
							</ul>
							{#if result && c.id === 'groceries'}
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
							{#if result && c.id === 'hills'}
								<p class="credit">
									Heights by <a href="https://open-meteo.com/">Open-Meteo.com</a> from the Copernicus programme's GLO-90 model
									(<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>)
								</p>
							{/if}
							<label class="imp" for="w-{c.id}">How much it counts <b>{weights[c.id]}</b></label>
							<input id="w-{c.id}" type="range" min="0" max="10" bind:value={weights[c.id]} />
							<p class="hint">At 0 it's left out of the score and hidden from the map.</p>
						</div>
					</details>
				</li>
			{/each}
		</ul>
	</section>

	<div class="map">
		<MapView {center} {fit} {weights} {marks} {dark} {zones} onpick={(lon, lat) => go({ label: '', lon, lat })} />
		{#if comparing && ranked.length}
			<div class="compare" role="dialog" aria-labelledby="compare-title">
				<div class="compare-head">
					<h2 id="compare-title">{list.name}</h2>
					<button class="x" onclick={() => (comparing = false)} aria-label="Close the comparison">×</button>
				</div>
				<div class="scroll">
					<table>
						<thead>
							<tr>
								<td></td>
								{#each ranked as s (ll(s.place))}
									<th scope="col">
										<button class="link" title="Score {s.place.label}" onclick={() => ((comparing = false), go({ ...s.place }))}>{s.place.label.split(',')[0]}</button>
										<b>{s.total}</b>
									</th>
								{/each}
							</tr>
						</thead>
						<tbody>
							<tr class="money">
								<th scope="row">
									<label for="per">Rent per</label>
									<select id="per" bind:value={list.per}><option value="month">month</option><option value="week">week</option></select>
								</th>
								{#each ranked as s (ll(s.place))}
									<td class:best={ranked.length > 1 && rentOf(s.src) === cheapest}>
										<input type="number" min="0" step="10" placeholder="Add" bind:value={s.src.rent} aria-label="Rent for {s.place.label}" />
									</td>
								{/each}
							</tr>
							<tr class="money">
								<th scope="row">Bedrooms</th>
								{#each ranked as s (ll(s.place))}
									<td>
										<select bind:value={s.src.beds} aria-label="Bedrooms at {s.place.label}">
											<option value={null}>–</option>
											{#each BEDS as b, i}<option value={i}>{b}</option>{/each}
										</select>
									</td>
								{/each}
							</tr>
							{#if ranked.some((s) => zoneOf(s.place))}
								<tr class="money">
									<th scope="row" title={ZONE_NOTE}>Fare zone</th>
									{#each ranked as s (ll(s.place))}<td>{zoneOf(s.place) ?? '–'}</td>{/each}
								</tr>
							{/if}
							<tr class="money value" class:sep={!ranked.some((s) => s.src.note)}>
								<th scope="row" title="Total score for each 100 of rent">Score per 100 of rent</th>
								{#each ranked as s (ll(s.place))}
									{@const v = value(s.total, s.src)}
									<td class:best={ranked.length > 1 && v !== undefined && v === bestValue}>{v ?? '–'}</td>
								{/each}
							</tr>
							{#if ranked.some((s) => s.src.note)}
								<tr class="money sep">
									<th scope="row">Notes</th>
									{#each ranked as s (ll(s.place))}<td class="note">{s.src.note ?? ''}</td>{/each}
								</tr>
							{/if}
							{#each ROWS as c (c.id)}
								{@const best = Math.max(...ranked.map((s) => s.all[c.id] ?? -1))}
								<tr class:off={weights[c.id] === 0} style:--c={c.color}>
									<th scope="row"><span class="ico" aria-hidden="true">{@html c.icon}</span>{c.name}</th>
									{#each ranked as s (ll(s.place))}
										{@const v = s.all[c.id]}
										<td class:best={v === best && ranked.length > 1}>{v === undefined ? '–' : Math.round(v)}</td>
									{/each}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<p class="hint">
					Type the rent from each listing to see value for money: score per 100 of rent, where higher is better. Best in each row is
					highlighted; faded rows count for nothing in your score. Rents stay in this browser.
				</p>
			</div>
		{/if}
	</div>

	<section class="side">
		<div class="block" role="region" aria-labelledby="trips-title" style:--c={COMMUTE.color}>
			<h2 id="trips-title"><span class="ico" aria-hidden="true">{@html COMMUTE.icon}</span>Places you go often</h2>
			<p class="sub">Work, school, family… They're timed from the scored address for the commute score.</p>
			<div class="trips">
				<PlaceSearch id="trip" label="Add a place you go often" placeholder="Add a place…" button="Add" near={place} bind:value={tripQuery} onpick={addTrip} />
				{#each trips as t, i}
					<div class="trip">
						<p class="to">
							<span title={t.place.label}>{t.place.label}</span>
							<button class="x" onclick={() => trips.splice(i, 1)} aria-label="Remove {t.place.label}">×</button>
						</p>
						{#if t.times}
							{@const best = fastest(t.times, use)}
							<p class="modes">
								{#each MODES as m}
									<button class:best={m.id === best} class:unused={!use[m.id]} aria-pressed={m.id === shown(t)}
										disabled={!t.routes?.[m.id]} title="Show this route on the map" onclick={() => showRoute(t, m.id)}>{m.name} {fmtMin(t.times[m.id])}</button>
								{/each}
							</p>
							{#if weights.bikeshare > 0 && docks[ll(t.place)] !== undefined}
								{@const dock = docks[ll(t.place)]}
								<p class="dock">
									{dock ? `Bike share dock ${fmtDist(dock.d)} away${dock.name ? ` (${dock.name})` : ''}` : `No bike share dock within ${fmtDist(DOCK_REACH)}`}
								</p>
							{/if}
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
				{#if trips.length}
					<details class="settings">
						<summary>Up to {limit} min each way · {MODES.filter((m) => use[m.id]).map((m) => m.name.toLowerCase()).join(', ') || 'no ways to travel'}</summary>
						<label for="limit">Happy with up to <b>{limit} min</b> each way</label>
						<input id="limit" type="range" min="5" max="120" step="5" bind:value={limit} />
						<p class="hint">Full marks up to this, falling to zero at {fmtMin(limit * 2)}.</p>
						<fieldset>
							<legend>Ways you'd travel</legend>
							{#each MODES as m}<label><input type="checkbox" bind:checked={use[m.id]} /> {m.name}</label>{/each}
						</fieldset>
					</details>
				{/if}
			</div>
		</div>

		<div class="block shortlist" role="region" aria-labelledby="lists-title">
			<h2 id="lists-title">Your lists</h2>
			<div class="listbar">
				<select aria-label="Show list" bind:value={active} onchange={() => (comparing = false)}>
					{#each lists as l, i}<option value={i}>{l.name} ({l.places.length})</option>{/each}
				</select>
				<button class="link" onclick={() => nameList()}>New</button>
				<button class="link" onclick={() => nameList(list)}>Rename</button>
				<button class="link" onclick={deleteList}>Delete</button>
			</div>
			{#if list.places.length}
				{#if list.places.length > 1}
					<label class="sortby">
						Sort by
						<select value={list.sort ?? 'score'} onchange={(e) => sortBy(e.currentTarget.value as Sort)}>
							{#each Object.entries(SORTS) as [id, name]}<option value={id}>{name}</option>{/each}
						</select>
					</label>
				{/if}
				<ol>
					{#each ranked as s, i (ll(s.place))}
						{@const k = ll(s.place)}
						{@const name = s.place.label.split(',')[0]}
						<li class:here={place && k === ll(place)}>
							<div class="row">
								<b>{s.total}</b>
								<button class="link" title={s.place.label} onclick={() => go({ ...s.place })}>{s.place.label}</button>
								{#if rentOf(s)}<span class="rent">{rentOf(s)!.toLocaleString()}/{list.per === 'week' ? 'wk' : 'mo'}</span>{/if}
								<button class="icon" class:on={!!s.src.note} aria-expanded={noting === k} onclick={() => (noting = noting === k ? undefined : k)}
									aria-label="{s.src.note ? 'Edit the' : 'Add a'} note on {name}" title={s.src.note ? 'Edit note' : 'Add a note'}>{@html StickyNote}</button>
								{#if list.sort === 'mine'}
									<button class="icon" disabled={i === 0} onclick={() => move(s.src, -1)} aria-label="Move {name} up">{@html ChevronUp}</button>
									<button class="icon" disabled={i === ranked.length - 1} onclick={() => move(s.src, 1)} aria-label="Move {name} down">{@html ChevronDown}</button>
								{/if}
								<button class="x" aria-label="Remove {s.place.label} from {list.name}"
									onclick={() => (list.places = list.places.filter((x) => ll(x.place) !== k))}>×</button>
							</div>
							{#if noting === k}
								<textarea bind:value={s.src.note} rows="3" maxlength="500" aria-label="Note on {name}"
									placeholder="What you liked, what to check on a visit…"></textarea>
							{:else if s.src.note}
								<p class="note">{s.src.note}</p>
							{/if}
						</li>
					{/each}
				</ol>
				<button class="compare-open" onclick={() => (comparing = true)}>{list.places.length > 1 ? 'Compare & add rents' : 'Add rent & details'}</button>
			{:else}
				<p class="sub">Score an address, then tap “☆ Add to {list.name}” under the score. Lists rank their places by your sliders.</p>
			{/if}
		</div>

		<details class="block">
			<summary>How the score works</summary>
			<p>
				Each category gets 0–100 from what's within {fmtDist(RADIUS)} (about a 15-minute walk). Closer and more is better, with full
				marks for things a few minutes away. The big number is the average of the categories, weighted by your sliders.
			</p>
			<p>
				Everything comes from OpenStreetMap, so it's only as complete as the local map. "Protected" bike paths are ones mapped as
				separate cycleways. Running paths are footpaths through parks and woods. Budget supermarkets are spotted by chain name (Aldi,
				Lidl and similar), since there's no open price data. Bike share docks are mapped docking stations, such as Santander
				Cycles in London; each place you go often also shows its nearest dock, within {fmtDist(DOCK_REACH)}.
			</p>
			<p>
				Quiet streets looks at the nearest motorway, major or main road, busy street and railway line, and how far each one's noise
				carries (about 300 m for a motorway, 50 m for a busy street). Tunnels don't count, and it can't see walls, traffic levels or
				nightlife. Few hills is the average slope across the area, from a 90 m terrain model, so a single steep street can be missed.
				Sports grounds counts mapped pitches, courts, golf courses and stadiums, including private ones in gardens. Airports &
				intercity trains is the straight-line distance to the nearest international airport and to the nearest station with
				high-speed, night or other long-distance trains.
			</p>
			<p>
				Each place you go often is timed by the quickest way you'd travel: walking, cycling or driving on OpenStreetMap roads and
				paths (driving assumes no traffic), or public transport leaving at 8 am on the next weekday. A trip gets full marks up to your
				limit and zero at double it, and the category averages your trips.
			</p>
		</details>
		<footer>
			Data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors
			(<a href="https://www.openstreetmap.org/fixthemap">fix the map</a>). Map tiles by <a href="https://openfreemap.org">OpenFreeMap</a>,
			search by <a href="https://photon.komoot.io">Photon</a>, walking routes by <a href="https://routing.openstreetmap.de">FOSSGIS OSRM</a>,
			travel times by <a href="https://transitous.org">Transitous</a> (<a href="https://transitous.org/sources/">sources</a>),
			ground heights by <a href="https://open-meteo.com/">Open-Meteo</a> (Copernicus GLO-90).
			<br />Contact: <a href="mailto:launchniche.apps@gmail.com">launchniche.apps@gmail.com</a>
		</footer>
	</section>
</main>

<style>
	:global(body) {
		margin: 0;
	}
	main {
		display: grid;
		grid-template-columns: 360px 1fr 320px;
		grid-template-rows: auto 1fr;
		grid-template-areas: 'top map side' 'weights map side';
		height: 100dvh;
		color: var(--ink);
		background: var(--page);
		font: 14px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif;
	}
	section {
		background: var(--panel);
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
		position: relative;
		min-height: 0;
	}
	.compare {
		position: absolute;
		inset: 12px 12px auto;
		max-height: calc(100% - 24px);
		z-index: 2; /* over the map's key and controls */
		display: flex;
		flex-direction: column;
		padding: 14px 16px;
		border-radius: 10px;
		background: var(--panel);
		box-shadow: 0 2px 12px rgba(0, 0, 0, 0.25);
	}
	.compare-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.compare .scroll {
		flex: 1;
		overflow: auto;
	}
	.compare table {
		font-size: 13px;
	}
	.compare thead th {
		min-width: 90px;
		max-width: 160px;
		vertical-align: bottom;
	}
	.compare thead .link {
		display: block;
		margin-left: auto;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 100%;
		font-weight: 600;
	}
	.compare thead b {
		font-size: 20px;
	}
	.compare .hint {
		margin: 8px 0 0;
	}
	.listbar {
		display: flex;
		align-items: center;
		gap: 10px;
		margin: 6px 0 0;
		font-size: 12px;
	}
	.listbar select {
		flex: 1;
		min-width: 0;
		padding: 4px 6px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--panel);
		font: inherit;
		font-size: 13px;
		color: var(--ink);
	}
	.money {
		--c: var(--ink);
	}
	.money input,
	.money select {
		width: 100%;
		max-width: 110px;
		box-sizing: border-box;
		padding: 3px 6px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--panel);
		font: inherit;
		text-align: right;
	}
	.money th select {
		width: auto;
		margin-left: 4px;
		text-align: left;
	}
	.money.value td {
		font-weight: 600;
	}
	td.note {
		max-width: 160px;
		text-align: left;
		vertical-align: top;
		white-space: pre-line;
		font-size: 12px;
		color: var(--ink-2);
	}
	.money.sep th,
	.money.sep td {
		border-bottom: 2px solid var(--line); /* money above, scores below */
	}
	.shortlist .rent {
		flex: none;
		margin: 0 4px;
		font-size: 12px;
		color: var(--ink-2);
		font-variant-numeric: tabular-nums;
	}
	.icon {
		display: inline-flex;
		flex: none;
		padding: 2px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--ink-3);
		cursor: pointer;
	}
	.icon.on,
	.icon:hover:not(:disabled),
	.icon[aria-expanded='true'] {
		color: var(--ink);
	}
	.icon:disabled {
		opacity: 0.3;
		cursor: default;
	}
	.icon :global(svg) {
		width: 15px;
		height: 15px;
	}
	.shortlist .note {
		margin: 2px 0 4px 2.2em;
		font-size: 12px;
		color: var(--ink-2);
		white-space: pre-line;
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	.shortlist textarea {
		display: block;
		box-sizing: border-box;
		width: calc(100% - 2.2em);
		margin: 4px 0 6px 2.2em;
		padding: 6px 8px;
		border: 1px solid var(--line);
		border-radius: 6px;
		font: inherit;
		font-size: 12px;
		resize: vertical;
	}
	.sortby {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: 8px;
		font-size: 12px;
		color: var(--ink-2);
	}
	.sortby select {
		padding: 2px 4px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--panel);
		font: inherit;
		color: var(--ink);
	}
	.compare-open {
		margin-top: 10px;
		padding: 6px 12px;
		border: 0;
		border-radius: 999px;
		background: var(--ink);
		font: inherit;
		font-size: 13px;
		color: var(--on-ink);
		cursor: pointer;
	}
	.side {
		grid-area: side;
		overflow-y: auto;
		border-left: 1px solid var(--line);
	}
	.block {
		padding-bottom: 16px;
		margin-bottom: 16px;
		border-bottom: 1px solid var(--line);
	}
	h2 .ico {
		margin-right: 8px;
		vertical-align: -3px;
	}
	h1 {
		font-size: 18px;
		margin: 0;
	}
	.title {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin: 0 0 12px;
	}
	.title .icon :global(svg) {
		width: 18px;
		height: 18px;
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
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 12px;
		margin: 6px 0 0;
		font-size: 12px;
	}
	.actions button {
		white-space: nowrap;
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}
	.head h2 {
		margin: 0;
	}
	.presets {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.presets button {
		padding: 2px 8px;
		border: 1px solid var(--line);
		border-radius: 999px;
		background: var(--panel);
		font: inherit;
		font-size: 12px;
		color: var(--ink);
		cursor: pointer;
	}
	.presets [aria-pressed='true'] {
		border-color: var(--ink);
		background: var(--ink);
		color: var(--on-ink);
	}
	.shortlist ol {
		margin: 8px 0 0;
		padding: 0 0 0 20px;
		font-size: 13px;
	}
	.shortlist li {
		padding: 3px 0;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 2px;
	}
	.shortlist li b {
		flex: none;
		width: 2.2em;
		font-variant-numeric: tabular-nums;
	}
	.row .link {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-align: left;
	}
	.here .link {
		font-weight: 600;
	}
	.scroll {
		overflow-x: auto;
	}
	table {
		margin-top: 8px;
		border-collapse: collapse;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}
	th,
	td {
		padding: 3px 6px;
		text-align: right;
		border-bottom: 1px solid var(--line);
	}
	tbody th {
		text-align: left;
		font-weight: normal;
		white-space: nowrap;
		border-left: 3px solid color-mix(in oklab, var(--c), #fff var(--lift));
	}
	td.best {
		font-weight: 700;
		background: color-mix(in srgb, var(--c) 14%, var(--panel));
	}
	.link {
		border: 0;
		padding: 0;
		background: none;
		font: inherit;
		color: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
	.hero {
		display: flex;
		align-items: center;
		gap: 16px;
		margin-top: 12px;
	}
	.ring {
		position: relative;
		flex: none;
		width: 96px;
		height: 96px;
	}
	.ring svg {
		transform: rotate(-90deg);
	}
	.ring circle {
		fill: none;
		stroke-width: 10;
	}
	.track {
		stroke: var(--track);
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
		font-size: 38px;
		font-weight: 600;
		line-height: 1;
	}
	.ring span {
		font-size: 11px;
		color: var(--ink-2);
	}
	.zone {
		margin: 2px 0 0;
		font-size: 12px;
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
		background: color-mix(in srgb, #dc3c3d 12%, var(--panel));
		font-size: 13px;
	}
	.sub {
		margin: 6px 0 10px;
	}
	.cats {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.cats > li {
		border-top: 1px solid var(--line);
	}
	.cats summary {
		display: grid;
		grid-template-columns: 18px 1fr 64px 28px;
		align-items: center;
		gap: 10px;
		padding: 5px 0;
		list-style: none;
	}
	.cats summary::-webkit-details-marker {
		display: none;
	}
	.cats summary:hover .name {
		text-decoration: underline;
	}
	.cats details[open] summary .name {
		font-weight: 600;
	}
	.body {
		display: grid;
		gap: 6px;
		padding: 0 0 12px 28px;
	}
	.off {
		opacity: 0.45;
	}
	.ico {
		display: inline-flex;
		flex: none;
		color: color-mix(in oklab, var(--c), #fff var(--lift));
	}
	.ico :global(svg) {
		width: 18px;
		height: 18px;
	}
	tbody .ico {
		margin-right: 6px;
		vertical-align: -3px;
	}
	tbody .ico :global(svg) {
		width: 14px;
		height: 14px;
	}
	.name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.val {
		text-align: right;
		font-variant-numeric: tabular-nums;
		font-weight: 600;
	}
	.meter {
		height: 6px;
		border-radius: 4px;
		background: color-mix(in srgb, var(--c) 18%, var(--panel));
		overflow: hidden;
	}
	.meter i {
		display: block;
		height: 100%;
		border-radius: 4px;
		background: color-mix(in oklab, var(--c), #fff var(--lift));
		transition: width 0.4s;
	}
	.imp {
		font-size: 12px;
		color: var(--ink-2);
	}
	.imp b {
		float: right;
		color: var(--ink);
	}
	.body .hint {
		margin: 0;
	}
	input[type='range'] {
		width: 100%;
		margin: 0;
		accent-color: var(--ink);
	}
	summary {
		cursor: pointer;
		color: var(--ink);
	}
	.facts,
	.shops {
		list-style: none;
		margin: 0;
		padding: 0;
		font-size: 13px;
		color: var(--ink-2);
	}
	.credit {
		margin: 4px 0 0;
		font-size: 11px;
		color: var(--ink-2);
	}
	.walk {
		margin: 0;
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
		background: color-mix(in srgb, var(--c) 18%, var(--panel));
	}
	footer {
		margin-top: 16px;
	}
	.trips {
		min-width: 0; /* long place names truncate instead of widening the column */
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 8px;
	}
	.trip {
		padding: 8px 10px;
		border-radius: 8px;
		background: var(--soft);
	}
	.settings {
		display: grid;
		gap: 6px;
	}
	.settings[open] {
		padding-bottom: 4px;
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
		gap: 2px 4px;
		font-size: 12px;
		color: var(--ink-2);
	}
	.modes button {
		padding: 1px 6px;
		border: 1px solid transparent;
		border-radius: 999px;
		background: none;
		font: inherit;
		color: inherit;
		cursor: pointer;
	}
	.modes button:disabled {
		cursor: default;
	}
	.modes [aria-pressed='true'] {
		border-color: var(--ink);
		background: var(--panel);
	}
	.trip .modes {
		margin: 4px 0 0 -6px; /* line the first time up with the name */
	}
	.best {
		color: var(--ink);
		font-weight: 600;
	}
	.dock {
		font-size: 12px;
		color: var(--ink-2);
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
			grid-template-areas: 'top' 'map' 'weights' 'side';
		}
		section {
			border: 0 !important;
		}
	}
</style>
