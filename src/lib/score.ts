import { Bike, Briefcase, Bus, Cross, Dumbbell, Footprints, Mountain, Plane, Route, School, ShoppingCart, TrainFront, Trees, Trophy, Utensils, VolumeX } from 'lucide-static';
import type { Feat, P } from './tiles.ts';

export const RADIUS = 1000; // metres: about a 15-minute walk
const DETOUR = 1.3; // walking routes run ~30% longer than a straight line
export const walkMin = (m: number) => Math.max(1, Math.round((m * DETOUR) / 80)); // 80 m a minute
export const fmtDist = (m: number) =>
	m < 950 ? `${Math.round(m / 10) * 10} m` : `${+(m / 1000).toFixed(1)} km`;
export const fmtMin = (min: number | undefined) =>
	min === undefined ? '–' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;

/** Tile-property selector: matches when every key of any one entry has a listed value (null = key absent). */
export type Where = Record<string, (string | null)[]>[];
export const matches = (p: Record<string, unknown>, where: Where) =>
	where.some((w) => Object.entries(w).every(([k, vs]) => vs.includes((p[k] ?? null) as string | null)));
/** The same selector as a MapLibre filter, so the map draws exactly what is scored. */
export const toFilter = (where: Where) => [
	'any',
	...where.map((w) => [
		'all',
		...Object.entries(w).map(([k, vs]) => {
			const listed = ['in', ['get', k], ['literal', vs.filter((v) => v !== null)]];
			return vs.includes(null) ? ['any', ['!', ['has', k]], listed] : listed;
		})
	])
];

export type Category = {
	id: string;
	name: string;
	color: string;
	icon: string; // Lucide SVG markup
	weight: number; // default importance, 0–10
	layer: 'poi' | 'transportation' | 'landcover' | 'elevation' | 'away'; // OpenMapTiles layer the selector applies to, ground heights, or airports and stations
	where: Where;
	lines?: Where; // extra lines drawn on the map only
	mark?: Mark; // how its points look on the map
};

/**
 * A map marker: a shape per family (transport square, everyday circle, sport hexagon, your places a pin), so colour is never
 * the only cue. The fill defaults to the category colour; the glyph is white unless given. `color` stays dark enough for text
 * and bars on a white panel, so light fills (yellow food, lime docks) are set here.
 */
export type Mark = { shape: 'circle' | 'square' | 'hex' | 'pin'; fill?: string; ink?: string };

/** Noise sources and roughly how far their noise carries, in metres; tunnels don't count. */
const LOUD: { name: string; reach: number; where: Where[number] }[] = [
	{ name: 'Motorway', reach: 300, where: { class: ['motorway'] } },
	{ name: 'Major road', reach: 150, where: { class: ['trunk'] } }, // includes busy city arterials, with buildings to soften them
	{ name: 'Main road', reach: 100, where: { class: ['primary'] } },
	{ name: 'Busy street', reach: 50, where: { class: ['secondary'] } },
	{ name: 'Railway line', reach: 150, where: { class: ['rail'], service: [null] } }
];

/** Bike share stations, in the tiles and, around your places, in Photon. */
export const DOCKS = { class: ['bicycle_rental'] };
export const DOCK_TAGS = { amenity: ['bicycle_rental'] };

/** Looked up in Photon, not the tiles: OpenMapTiles leaves gyms (leisure=fitness_centre) out. */
export const GYM_TAGS = { leisure: ['fitness_centre', 'sports_centre', 'fitness_station'] };

// Each hue carries a white icon on the map, so all are dark enough for 3:1 contrast with white (score.test.ts checks).
// Quiet streets, scored on what's absent, and hills, which have no map layer, take ink.
export const CATEGORIES: Category[] = [
	{ id: 'cycling', name: 'Protected bike paths', color: '#1c6fd1', icon: Route, weight: 5, layer: 'transportation',
		where: [{ class: ['path'], subclass: ['cycleway'] }, { class: ['path'], bicycle: ['designated'] }] },
	{ id: 'rail', name: 'Trains & trams', color: '#6741d9', icon: TrainFront, weight: 5, layer: 'poi', mark: { shape: 'square' },
		where: [{ class: ['railway'], subclass: ['station', 'halt', 'subway', 'tram_stop'] }],
		lines: [{ class: ['rail', 'transit'], service: [null] }] },
	// Docking stations; OpenStreetMap tags the odd dockless drop-off point the same way.
	{ id: 'bikeshare', name: 'Bike share docks', color: '#4f7d0b', icon: Bike, weight: 2, layer: 'poi', where: [DOCKS],
		mark: { shape: 'square', fill: '#82c91e', ink: '#191919' } },
	{ id: 'bus', name: 'Buses', color: '#c92a2a', icon: Bus, weight: 4, layer: 'poi', mark: { shape: 'square' }, where: [{ class: ['bus'] }] },
	{ id: 'parks', name: 'Parks & green space', color: '#2b8a3e', icon: Trees, weight: 5, layer: 'landcover',
		where: [{ subclass: ['park', 'recreation_ground', 'village_green'] }, { class: ['wood'] }] },
	{ id: 'quiet', name: 'Quiet streets', color: '#191919', icon: VolumeX, weight: 3, layer: 'transportation',
		where: LOUD.map((l) => ({ ...l.where, brunnel: [null, 'bridge', 'ford'] })) },
	{ id: 'hills', name: 'Few hills', color: '#191919', icon: Mountain, weight: 2, layer: 'elevation', where: [] },
	{ id: 'running', name: 'Running paths', color: '#e8590c', icon: Footprints, weight: 4, layer: 'transportation',
		where: [{ class: ['path'], subclass: ['footway', 'path', 'cycleway', 'bridleway'] }, { class: ['track'] }] },
	{ id: 'gyms', name: 'Gyms & sports centres', color: '#212529', icon: Dumbbell, weight: 3, layer: 'poi', mark: { shape: 'hex' }, where: [GYM_TAGS] },
	// Pitches and courts by sport, golf courses and stadiums. Private courts in gardens count too: the tiles don't say which are private.
	{ id: 'sport', name: 'Sports grounds', color: '#0c8599', icon: Trophy, weight: 2, layer: 'poi', mark: { shape: 'hex' },
		where: [{ class: ['pitch', 'golf', 'stadium', 'tennis'] }] },
	{ id: 'groceries', name: 'Cheap groceries', color: '#c2255c', icon: ShoppingCart, weight: 5, layer: 'poi', mark: { shape: 'circle' },
		where: [{ subclass: ['supermarket'] }] },
	{ id: 'food', name: 'Cafés & restaurants', color: '#b06a00', icon: Utensils, weight: 3, layer: 'poi',
		mark: { shape: 'circle', fill: '#fab005', ink: '#191919' },
		where: [{ class: ['cafe', 'restaurant', 'fast_food', 'bar', 'beer', 'ice_cream'] }] },
	{ id: 'health', name: 'Healthcare', color: '#e03131', icon: Cross, weight: 3, layer: 'poi',
		mark: { shape: 'circle', fill: '#ffffff', ink: '#e03131' }, // a red cross on white reads as medical
		where: [{ class: ['pharmacy', 'doctors', 'dentist', 'hospital'] }] },
	{ id: 'schools', name: 'Schools & childcare', color: '#8c5a2b', icon: School, weight: 2, layer: 'poi', mark: { shape: 'circle' },
		where: [{ class: ['school'] }] },
	// Beyond the map data: looked up separately, so it has no map layer and takes ink.
	{ id: 'away', name: 'Airports & intercity trains', color: '#191919', icon: Plane, weight: 1, layer: 'away', where: [] }
];
const PARK_NAMES: Where = [{ class: ['park'] }];

const STEP = 250; // metres between ground-height samples
const steps = Array.from({ length: (2 * RADIUS) / STEP + 1 }, (_, i) => i * STEP - RADIUS);
/** Where ground height is sampled: 49 points across the radius. Open-Meteo counts each point as a call (600 a minute, 10,000 a day). */
export const GRID: P[] = steps.flatMap((x) => steps.map((y): P => [x, y])).filter(([x, y]) => Math.hypot(x, y) <= RADIUS);

// shortcut: price tier guessed from discount-chain names (no open price data exists); swap in real prices if you get a source
export const BUDGET =
	/\b(aldi|lidl|penny|netto|norma|hofer|dia|biedronka|eurospin|pak ?'?n ?save|no frills|freshco|food basics|maxi|super c|giant tiger|winco|grocery outlet|save[- ]?a[- ]?lot|food 4 less|iceland|rema 1000|kiwi|willys|dirk|leader price|walmart|asda|kaufland)\b/i;

/** Which tile features are worth decoding. */
export const keep = (layer: string, p: Record<string, unknown>) =>
	(layer === 'poi' && matches(p, PARK_NAMES)) ||
	CATEGORIES.some((c) => c.layer === layer && matches(p, c.where));

export type Poi = { name: string; d: number; ll: [number, number]; sub: string };
export type Shop = Poi & { budget: boolean };
/** `trails` are the path segments that earned the running score, in local metres. */
/** International airports (from the coarse tiles) and stations with long-distance trains, `reach` metres round; `sub` is the kind of train. */
export type Away = { airports: Feat[]; stations: Poi[]; reach: number };
const SPORTS: Record<string, string> = { soccer: 'football', multi: 'multi-sport', golf_course: 'golf', cricket_nets: 'cricket nets' };

export type Result = { scores: Record<string, number>; facts: Record<string, string[]>; shops: Shop[]; trails: P[][]; gyms: Poi[] };

const dist = (p: P) => Math.hypot(p[0], p[1]);
const mid = ([a, b]: P[]): P => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
// Full marks within a ~5-minute walk, nothing past ~20 minutes.
const near = (m: number) => Math.min(1, Math.max(0, (1600 - m * DETOUR) / 1200));
const sat = (x: number, k: number) => 1 - Math.exp(-x / k);

/** Distance from the origin to segment ab. */
function segDist([a, b]: P[]) {
	const dx = b[0] - a[0], dy = b[1] - a[1];
	const t = Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / (dx * dx + dy * dy || 1)));
	return Math.hypot(a[0] + t * dx, a[1] + t * dy);
}

/** Even-odd rule over all rings, so holes and multipolygons need no special case. */
function inside([x, y]: P, rings: P[][]) {
	let odd = false;
	for (const r of rings)
		for (let i = 0, j = r.length - 1; i < r.length; j = i++)
			if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0])
				odd = !odd;
	return odd;
}

/** Scores every category 0–100 for features around the origin, hills from ground heights at GRID, and airports and stations, if given. */
export function analyse(feats: Feat[], heights?: number[], away?: Away): Result {
	const of = (layer: string, where: Where) => feats.filter((f) => f.layer === layer && matches(f.p, where));
	const cat = (id: string) => {
		const c = CATEGORIES.find((c) => c.id === id)!;
		return of(c.layer, c.where);
	};
	const pois = (fs: Feat[], unique = false): Poi[] => {
		const list = fs
			.map((f) => ({ name: String(f.p.name ?? ''), d: dist(f.geom[0][0]), ll: f.ll!, sub: String(f.p.subclass ?? '') }))
			.sort((a, b) => a.d - b.d);
		// Stops and stations appear once per platform: keep the nearest of each name.
		return unique ? list.filter((x, i) => !x.name || list.findIndex((y) => y.name === x.name) === i) : list;
	};
	const within = (list: Poi[]) => list.filter((x) => x.d <= RADIUS).length;
	const poiScore = (list: Poi[], target: number) =>
		100 * (0.6 * near(list[0]?.d ?? Infinity) + 0.4 * Math.min(1, list.reduce((s, x) => s + near(x.d), 0) / target));
	const at = (x: Poi) => `${x.name || 'Unnamed'} · ${fmtDist(x.d)}, ~${walkMin(x.d)} min walk`;
	const segsIn = (fs: Feat[]) => fs.flatMap((f) => f.geom).filter((s) => dist(mid(s)) <= RADIUS);
	const km = (segs: P[][]) => segs.reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0) / 1000;
	const scores: Record<string, number> = {};
	const facts: Record<string, string[]> = {};

	const bike = cat('cycling');
	const bikeKm = km(segsIn(bike));
	const bikeNear = bike.reduce((m, f) => Math.min(m, ...f.geom.map(segDist)), Infinity);
	scores.cycling = 100 * sat(bikeKm, 3);
	facts.cycling = [
		`${bikeKm.toFixed(1)} km of protected bike paths within 1 km`,
		bikeNear < Infinity ? `Nearest one ${fmtDist(bikeNear)} away` : 'None nearby'
	];

	const rail = pois(cat('rail'), true);
	scores.rail = poiScore(rail, 3);
	facts.rail = [rail[0] ? `Nearest: ${at(rail[0])}` : 'No stations nearby', `Stations and stops within 1 km: ${within(rail)}`];

	const bus = pois(cat('bus'), true);
	scores.bus = poiScore(bus, 6);
	facts.bus = [bus[0] ? `Nearest stop: ${at(bus[0])}` : 'No bus stops nearby', `Bus stops within 1 km: ${within(bus)}`];

	const parks = cat('parks');
	const green = (pt: P) => parks.some((f) => inside(pt, f.geom));
	let cells = 0, greenCells = 0;
	for (let x = -RADIUS; x <= RADIUS; x += 50)
		for (let y = -RADIUS; y <= RADIUS; y += 50)
			if (Math.hypot(x, y) <= RADIUS) {
				cells++;
				if (green([x, y])) greenCells++;
			}
	const share = greenCells / cells;
	const parkNear = green([0, 0])
		? 0
		: parks.reduce((m, f) => Math.min(m, ...f.geom.flatMap((r) => r.slice(1).map((b, i) => segDist([r[i], b])))), Infinity);
	const named = pois(of('poi', PARK_NAMES), true).filter((x) => x.name && x.d <= RADIUS);
	scores.parks = 100 * (0.5 * near(parkNear) + 0.5 * Math.min(1, share / 0.2));
	facts.parks = [
		`${Math.round(share * 100)}% of the area within 1 km is parks or woods`,
		parkNear === 0 ? 'You are in a park' : parkNear < Infinity ? `Nearest green space ${fmtDist(parkNear)} away` : 'No parks nearby',
		named.length ? `Including ${named.slice(0, 3).map((x) => x.name).join(', ')}` : ''
	];

	// The nearest noise source, against how far its noise carries, sets the score: you hear the loudest thing.
	const loud = cat('quiet');
	const noise = LOUD.map((l) => ({
		...l,
		d: loud.filter((f) => matches(f.p, [l.where])).reduce((m, f) => Math.min(m, ...f.geom.map(segDist)), Infinity)
	})).sort((a, b) => a.d / a.reach - b.d / b.reach);
	scores.quiet = 100 * Math.min(1, noise[0].d / noise[0].reach);
	facts.quiet = noise.filter((l) => l.d <= RADIUS).map((l) => `${l.name} ${fmtDist(l.d)} away`);
	if (!facts.quiet.length) facts.quiet = ['No main roads or railways within 1 km'];

	if (heights) {
		// The slope between neighbouring samples is what you'd climb walking or cycling around.
		const h = new Map(GRID.map((p, i) => [`${p}`, heights[i]]));
		const slopes = GRID.flatMap(([x, y], i) =>
			[[x + STEP, y], [x, y + STEP]].flatMap((q) => (h.has(`${q}`) ? [Math.abs(h.get(`${q}`)! - heights[i]) / STEP] : []))
		);
		const slope = (100 * slopes.reduce((s, x) => s + x, 0)) / slopes.length;
		scores.hills = 100 * Math.min(1, Math.max(0, (7 - slope) / 5)); // full marks up to a 2% average, none from 7%
		facts.hills = [
			`Mostly ${['flat', 'gently sloping', 'hilly', 'steep'][Math.min(3, Math.floor(slope / 2))]}: average slope ${slope.toFixed(1)}%`,
			`Ground rises and falls ${Math.round(Math.max(...heights) - Math.min(...heights))} m within 1 km`
		];
	} else facts.hills = ["Couldn't get ground heights, so hills are left out"];

	const paths = segsIn(cat('running'));
	const runKm = km(paths);
	const trails = paths.filter((s) => green(mid(s)));
	const greenKm = km(trails);
	// Sidewalks are mapped as footpaths too, so only paths through green space count.
	scores.running = 100 * sat(greenKm, 4);
	facts.running = [
		`${greenKm.toFixed(1)} km of paths through parks or woods within 1 km`,
		`${runKm.toFixed(1)} km of footpaths and trails in total`
	];

	const docks = pois(cat('bikeshare'), true);
	scores.bikeshare = poiScore(docks, 3);
	facts.bikeshare = [docks[0] ? `Nearest: ${at(docks[0])}` : 'No bike share docks nearby', `Docks within 1 km: ${within(docks)}`];

	const gyms = pois(cat('gyms')); // not unique by name: chains often have two branches a short walk apart
	scores.gyms = poiScore(gyms, 3);
	facts.gyms = [gyms[0] ? `Nearest: ${at(gyms[0])}` : 'No gyms nearby', `Gyms and sports centres within 1 km: ${within(gyms)}`];

	const shops: Shop[] = pois(cat('groceries')).map((x) => ({ ...x, budget: BUDGET.test(x.name) }));
	const cheap = shops.find((x) => x.budget);
	scores.groceries = 100 * (0.5 * near(shops[0]?.d ?? Infinity) + 0.5 * near(cheap?.d ?? Infinity));
	facts.groceries = [
		`Supermarkets within 1 km: ${within(shops)}`,
		cheap ? '' : 'No budget chain (Aldi, Lidl…) nearby'
	];

	const food = pois(cat('food'));
	scores.food = poiScore(food, 20);
	facts.food = [`Cafés, restaurants and bars within 1 km: ${within(food)}`, food[0] ? `Nearest: ${at(food[0])}` : ''];

	const health = pois(cat('health'));
	const pharmacy = health.find((x) => x.sub === 'pharmacy');
	const doctor = health.find((x) => x.sub !== 'pharmacy' && x.sub !== 'dentist');
	scores.health = poiScore(health, 5);
	facts.health = [
		pharmacy ? `Pharmacy: ${at(pharmacy)}` : 'No pharmacy nearby',
		doctor ? `Doctor or clinic: ${at(doctor)}` : 'No doctor or clinic nearby'
	];

	const schools = pois(cat('schools'), true);
	scores.schools = poiScore(schools, 3);
	facts.schools = [schools[0] ? `Nearest: ${at(schools[0])}` : 'No schools nearby', `Schools and childcare within 1 km: ${within(schools)}`];

	const sport = pois(cat('sport'), true);
	const kinds: Record<string, number> = {};
	for (const x of sport.filter((x) => x.d <= RADIUS))
		for (const k of x.sub.split(';')) {
			const name = SPORTS[k] ?? (k ? k.replaceAll('_', ' ') : 'other'); // a pitch with no sport mapped
			kinds[name] = (kinds[name] ?? 0) + 1;
		}
	const top = Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${n} ${k}`);
	const golf = sport.find((x) => x.sub === 'golf_course'), stadium = sport.find((x) => x.sub === 'stadium');
	scores.sport = poiScore(sport, 10);
	facts.sport = [
		top.length ? `Within 1 km: ${top.join(', ')}` : 'No pitches, courts or sports grounds within 1 km',
		golf ? `Golf: ${at(golf)}` : '',
		stadium ? `Stadium: ${at(stadium)}` : ''
	];

	if (away) {
		const air = away.airports
			.map((f) => ({ name: `${f.p.name}${f.p.iata ? ` (${f.p.iata})` : ''}`, d: dist(f.geom[0][0]) }))
			.sort((a, b) => a.d - b.d)[0];
		const rail = away.stations[0];
		const a = air ? Math.min(1, Math.max(0, (50000 - air.d) / 40000)) : 0; // full marks within 10 km, none from 50 km
		const t = rail ? Math.min(1, Math.max(0, (5000 - rail.d) / 3500)) : 0; // full marks within 1.5 km, none from 5 km
		scores.away = 100 * (0.7 * Math.max(a, t) + 0.3 * Math.min(a, t)); // either one gets you away; both is better
		facts.away = [
			air ? `Airport: ${air.name} · ${fmtDist(air.d)} away` : 'No international airport within 80 km',
			rail ? `${rail.sub[0].toUpperCase()}${rail.sub.slice(1)} trains: ${rail.name} · ${fmtDist(rail.d)}` : `No long-distance trains within ${fmtDist(away.reach)}`
		];
	} else facts.away = ["Couldn't look up airports and stations, so they're left out"];

	for (const id in facts) facts[id] = facts[id].filter(Boolean);
	return { scores, facts, shops, trails, gyms };
}

/** Weighted average of the scores given, so a category with no score yet (commute, before any places) is left out; weights are 0–10. */
export function total(scores: Record<string, number>, weights: Record<string, number>) {
	const ids = Object.keys(scores).filter((id) => id in weights); // a shortlist saved by an older version may have retired ones
	const sum = ids.reduce((s, id) => s + weights[id], 0);
	return sum ? Math.round(ids.reduce((s, id) => s + weights[id] * scores[id], 0) / sum) : 0;
}

/** Starting points for the sliders; anything not listed keeps its default. */
export const PRESETS: Record<string, Record<string, number>> = {
	Balanced: {},
	'Car-free': { commute: 8, cycling: 8, bikeshare: 6, away: 4, rail: 9, bus: 7, groceries: 7, health: 5, hills: 4, quiet: 2, gyms: 2, schools: 1 },
	Family: { sport: 4, schools: 9, parks: 9, quiet: 7, health: 6, groceries: 6, hills: 3, cycling: 3, food: 2, gyms: 1 },
	Active: { running: 9, gyms: 8, sport: 7, cycling: 8, bikeshare: 4, parks: 8, groceries: 4, bus: 3, schools: 1 }
};

/** Scored from travel times to your own places, not the map, so it has no map layer and takes ink rather than a map hue. */
export const COMMUTE = { id: 'commute', name: 'Commute & regular trips', color: '#191919', icon: Briefcase, weight: 5, mark: { shape: 'pin' } as Mark };
export const MODES = [
	{ id: 'walk', name: 'Walk', after: 'walk' }, // `after` follows a time: "25 min walk"
	{ id: 'bike', name: 'Bike', after: 'by bike' },
	{ id: 'transit', name: 'Public transport', after: 'by public transport' },
	{ id: 'car', name: 'Drive', after: 'drive' }
] as const;
export type Mode = (typeof MODES)[number]['id'];
/** One-way minutes by each mode; a mode with no route is missing. */
export type Times = Partial<Record<Mode, number>>;

/** The quickest of the ways you'd travel that has a route. */
export const fastest = (t: Times, use: Record<Mode, boolean>): Mode | undefined =>
	MODES.map((m) => m.id)
		.filter((m) => use[m] && t[m] !== undefined)
		.sort((a, b) => t[a]! - t[b]!)[0];

/** Each trip gets full marks up to `limit` minutes each way, falling to 0 at twice that; the score is their average. */
export function commuteScore(trips: Times[], use: Record<Mode, boolean>, limit: number) {
	if (!trips.length) return undefined;
	const one = (t: Times) => {
		const m = fastest(t, use);
		return m ? 100 * Math.min(1, Math.max(0, 2 - t[m]! / limit)) : 0;
	};
	return trips.reduce((s, t) => s + one(t), 0) / trips.length;
}
