// Run with `npm test` (Node's built-in runner; no extra dependencies).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyse, BUDGET, CATEGORIES, COMMUTE, GRID, commuteScore, fastest, fmtDist, fmtMin, GYM_TAGS, matches, toFilter, total, walkMin } from './score.ts';
import { loadPlaces, type Feat } from './tiles.ts';

const where = (id: string) => CATEGORIES.find((c) => c.id === id)!;

test('selectors match tile properties, including absent keys', () => {
	assert.ok(matches({ class: 'path', subclass: 'cycleway' }, where('cycling').where));
	assert.ok(matches({ class: 'path', subclass: 'footway', bicycle: 'designated' }, where('cycling').where));
	assert.ok(!matches({ class: 'minor' }, where('cycling').where));
	assert.ok(matches({ class: 'rail' }, where('rail').lines!));
	assert.ok(!matches({ class: 'rail', service: 'siding' }, where('rail').lines!));
	assert.deepEqual(toFilter([{ class: ['rail'], service: [null] }]), [
		'any',
		['all', ['in', ['get', 'class'], ['literal', ['rail']]], ['any', ['!', ['has', 'service']], ['in', ['get', 'service'], ['literal', []]]]]
	]);
});

test('budget chains are recognised by name', () => {
	for (const n of ['ALDI Süd', 'Lidl', "PAK'nSAVE", 'Save-A-Lot', 'Netto Marken-Discount']) assert.ok(BUDGET.test(n), n);
	for (const n of ['Coles', 'Woolworths Metro', 'Albert Heijn', 'Diamond Grocery']) assert.ok(!BUDGET.test(n), n);
});

test('analyse scores a synthetic neighbourhood', () => {
	const poi = (p: Record<string, string>, x: number, y: number): Feat => ({ layer: 'poi', p, type: 1, geom: [[[x, y]]], ll: [0, 0] });
	const r = analyse([
		poi({ class: 'grocery', subclass: 'supermarket', name: 'Coles' }, 100, 0),
		poi({ class: 'grocery', subclass: 'supermarket', name: 'ALDI' }, 0, 300),
		poi({ class: 'railway', subclass: 'station', name: 'Central' }, 200, 0),
		poi({ class: 'railway', subclass: 'station', name: 'Central' }, 210, 0), // second platform of the same station
		// 1 km of cycleway in 100 m segments, crossing a 400 m park square around the origin
		{ layer: 'transportation', p: { class: 'path', subclass: 'cycleway' }, type: 2,
			geom: Array.from({ length: 10 }, (_, i) => [[i * 100 - 500, 50], [i * 100 - 400, 50]]) },
		{ layer: 'landcover', p: { class: 'grass', subclass: 'park' }, type: 3,
			geom: [[[-200, -200], [200, -200], [200, 200], [-200, 200], [-200, -200]]] },
		{ layer: 'transportation', p: { class: 'primary' }, type: 2, geom: [[[-100, -50], [100, -50]]] },
		{ layer: 'transportation', p: { class: 'motorway', brunnel: 'tunnel' }, type: 2, geom: [[[-100, 10], [100, 10]]] },
		{ layer: 'transportation', p: { class: 'rail', service: 'siding' }, type: 2, geom: [[[-100, 20], [100, 20]]] }
	]);
	assert.equal(r.shops[1].budget, true);
	assert.equal(r.scores.groceries, 100); // both within a 5-minute walk
	assert.match(r.facts.rail[1], /: 1$/); // platforms collapse into one station
	assert.match(r.facts.cycling[0], /^1\.0 km/);
	assert.match(r.facts.parks[0], /^5%/);
	assert.match(r.facts.parks[1], /in a park/);
	assert.match(r.facts.running[0], /^0\.4 km/); // only the stretch inside the park
	assert.equal(r.scores.bus, 0);
	assert.equal(r.scores.quiet, 50); // halfway into a main road's reach; the tunnel and the siding are silent
	assert.deepEqual(r.facts.quiet, ['Main road 50 m away']);
	assert.equal(r.scores.hills, undefined); // no heights, no hills score
});

test('hills: the average slope between neighbouring height samples', () => {
	assert.equal(GRID.length, 49);
	const r = analyse([], GRID.map(([, y]) => y * 0.05)); // 5% uphill going north, level going east
	assert.match(r.facts.hills[0], /^Mostly gently sloping: average slope 2\.5%$/);
	assert.equal(Math.round(r.scores.hills), 90);
	assert.match(r.facts.hills[1], / 100 m /);
});

test('gyms come from Photon and are counted once', async (t) => {
	t.mock.method(globalThis, 'fetch', async (url: string) => {
		assert.match(url, /radius=1\.25&limit=50&osm_tag=leisure:fitness_centre&osm_tag=leisure:sports_centre/);
		const gym = { properties: { osm_key: 'leisure', osm_value: 'fitness_centre', name: 'Gym' }, geometry: { coordinates: [0, 0.00135] } };
		return Response.json({ features: [gym] });
	});
	const tileCopy: Feat = { layer: 'poi', p: { class: 'sports_centre', subclass: 'sports_centre', name: 'Gym' }, type: 1, geom: [[[0, 150]]] };
	const r = analyse([...(await loadPlaces(0, 0, 1250, GYM_TAGS)), tileCopy]);
	assert.deepEqual(r.facts.gyms, ['Nearest: Gym · 150 m, ~2 min walk', 'Gyms and sports centres within 1 km: 1']);
	assert.deepEqual(r.gyms[0].ll, [0, 0.00135]);
});

test('total is a weighted average that skips zero weights', () => {
	const scores = Object.fromEntries(CATEGORIES.map((c) => [c.id, 0]));
	const weights = Object.fromEntries(CATEGORIES.map((c) => [c.id, 0]));
	scores.cycling = 80;
	scores.parks = 40;
	assert.equal(total(scores, weights), 0);
	weights.cycling = 3;
	weights.parks = 1;
	assert.equal(total(scores, weights), 70);
	assert.equal(total({ ...scores, commute: 0 }, { ...weights, commute: 4 }), 35); // counted once it has a score
});

test('commute: the quickest way you would travel, judged against your limit', () => {
	const all = { walk: true, bike: true, transit: true, car: true };
	const noCar = { ...all, car: false };
	const work = { walk: 38, bike: 18, transit: 17, car: 8 };
	assert.equal(fastest(work, all), 'car');
	assert.equal(fastest(work, noCar), 'transit');
	assert.equal(fastest({ walk: 40 }, { ...all, walk: false }), undefined); // no route by the ways you'd travel
	assert.equal(commuteScore([work], noCar, 30), 100); // within the limit: full marks
	assert.equal(commuteScore([{ transit: 45 }], all, 30), 50); // halfway to double the limit
	assert.equal(commuteScore([{ transit: 60 }], all, 30), 0); // double the limit
	assert.equal(commuteScore([{ walk: 10 }, { transit: 45 }, { car: 5 }], { ...noCar, walk: true }, 30), 50); // averaged; the drive doesn't count
	assert.equal(commuteScore([], all, 30), undefined);
});

test('distances read naturally', () => {
	assert.equal(fmtDist(347), '350 m');
	assert.equal(fmtDist(1234), '1.2 km');
	assert.equal(fmtDist(1000), '1 km');
	assert.equal(walkMin(400), 7);
	assert.equal(fmtMin(17), '17 min');
	assert.equal(fmtMin(60), '1 h');
	assert.equal(fmtMin(205), '3 h 25 min');
	assert.equal(fmtMin(undefined), '–');
});

test('colours meet WCAG non-text contrast, and no two markers of one shape look alike', () => {
	const lin = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
	const lum = (hex: string) => { const [r, g, b] = lin(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
	const contrast = (a: string, b: string) => { const [lo, hi] = [lum(a), lum(b)].sort((x, y) => x - y); return (hi + 0.05) / (lo + 0.05); };
	const lab = (hex: string) => {
		const [r, g, b] = lin(hex);
		const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
		const [x, y, z] = [(0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, 0.2126 * r + 0.7152 * g + 0.0722 * b, (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883].map(f);
		return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
	};
	const marked = [...CATEGORIES.filter((c) => c.layer === 'poi'), COMMUTE];
	for (const c of CATEGORIES) {
		assert.match(c.icon, /<svg/, c.id);
		assert.ok(contrast(c.color, '#ffffff') >= 3, `${c.id} ${c.color} on the white panel`);
	}
	for (const c of marked) {
		assert.ok(c.mark, `${c.id} has a marker`);
		const { fill = c.color, ink = '#ffffff' } = c.mark!;
		assert.ok(contrast(fill, ink) >= 3, `${c.id} glyph on its fill`);
	}
	for (const a of marked)
		for (const b of marked) {
			if (a === b || a.mark!.shape !== b.mark!.shape) continue;
			const [p, q] = [a, b].map((c) => lab(c.mark!.fill ?? c.color));
			assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) >= 30, `${a.id} and ${b.id} look alike`);
		}
});

test('decodes encoded polylines', async () => {
	const { decode } = await import('./travel.ts');
	// Google's documented example, at precision 5
	assert.deepEqual(decode('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5), [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]]);
});

test('sports grounds and getting away', () => {
	const poi = (p: Record<string, string>, x: number, y: number): Feat => ({ layer: 'poi', p, type: 1, geom: [[[x, y]]], ll: [0, 0] });
	const r = analyse(
		[
			poi({ class: 'pitch', subclass: 'soccer;basketball' }, 100, 0),
			poi({ class: 'pitch', subclass: 'basketball' }, 300, 0),
			poi({ class: 'pitch', subclass: '' }, 400, 0),
			poi({ class: 'golf', subclass: 'golf_course', name: 'Links' }, 0, 800)
		],
		undefined,
		{
			airports: [poi({ class: 'international', name: 'Far Airport', iata: 'FAR' }, 30000, 0)],
			stations: [{ name: 'Central', d: 1000, ll: [0, 0], sub: 'high-speed' }],
			reach: 5000
		}
	);
	assert.deepEqual(r.facts.sport, ['Within 1 km: 2 basketball, 1 football, 1 other, 1 golf', 'Golf: Links · 800 m, ~13 min walk']);
	assert.deepEqual(r.facts.away, ['Airport: Far Airport (FAR) · 30 km away', 'High-speed trains: Central · 1 km']);
	assert.equal(Math.round(r.scores.away), 85); // the station gets full marks, the airport half
	assert.equal(analyse([]).scores.away, undefined); // lookup failed: left out of the total
});

test('London fare zones put stations in their zones', async () => {
	const { readFileSync } = await import('node:fs');
	const { zoneAt } = await import('./zones.ts');
	const fc = JSON.parse(readFileSync(new URL('../../static/london-zones.geojson', import.meta.url), 'utf8'));
	const cases: [string, number, number, number | undefined][] = [
		['Oxford Circus', -0.1419, 51.5152, 1],
		['Camden Town', -0.1426, 51.5392, 2],
		['Wimbledon', -0.2064, 51.4214, 3],
		['Richmond', -0.3013, 51.4633, 4],
		['East Croydon', -0.0928, 51.3755, 5],
		['Heathrow Terminals 2 & 3', -0.4543, 51.4713, 6],
		['Brighton', -0.1410, 50.8290, undefined]
	];
	for (const [name, lon, lat, zone] of cases) assert.equal(zoneAt(fc, lon, lat), zone, name);
});
