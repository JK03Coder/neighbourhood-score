import type { Mode, Times } from './score.ts';

export type LL = { lon: number; lat: number };

// FOSSGIS allows one request a second at most, so OSRM requests take turns (with slack for network jitter).
let turn: Promise<unknown> = Promise.resolve();
/** GET from the FOSSGIS OSRM servers (OpenStreetMap roads and paths), e.g. `routed-foot/route/v1/driving/…`. */
export function osrm(path: string) {
	const mine = turn;
	turn = turn.then(() => new Promise((r) => setTimeout(r, 1100)));
	return mine
		.then(() => fetch(`https://routing.openstreetmap.de/${path}`))
		.then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Routing failed (${r.status})`))));
}

// shortcut: 8 am in your own time zone, so the hour is off for places abroad; look up the place's zone if that matters
function nextWeekdayMorning() {
	const d = new Date();
	do d.setDate(d.getDate() + 1);
	while (d.getDay() === 0 || d.getDay() === 6);
	d.setHours(8, 0, 0, 0);
	return d;
}

export type Line = [number, number][]; // lon, lat
/** One stretch of a route; stretches on foot (to, from and between stops) are drawn dotted. */
export type Leg = { walk: boolean; line: Line };
export type Routes = Partial<Record<Mode, Leg[]>>;

/** Decodes a Google-style encoded polyline, as Transitous sends route shapes (precision 6). */
export function decode(s: string, precision: number): Line {
	const k = 10 ** precision, out: Line = [];
	let i = 0, lat = 0, lon = 0;
	const next = () => {
		let r = 0, shift = 0, b;
		do {
			b = s.charCodeAt(i++) - 63;
			r |= (b & 31) << shift;
			shift += 5;
		} while (b >= 32);
		return r & 1 ? ~(r >> 1) : r >> 1;
	};
	while (i < s.length) {
		lat += next();
		lon += next();
		out.push([lon / k, lat / k]);
	}
	return out;
}

type Plan = { duration: number; legs: { mode: string; legGeometry: { points: string; precision: number } }[] };
const quickest = (plans: Plan[]) => plans.reduce<Plan | undefined>((b, p) => (!b || p.duration < b.duration ? p : b), undefined);
const legs = (p: Plan) => p.legs.map((l) => ({ walk: l.mode === 'WALK', line: decode(l.legGeometry.points, l.legGeometry.precision) }));

/**
 * One-way minutes to a place, and the route, from a single Transitous (open-source MOTIS) query: public transport leaving
 * 8 am on the next weekday, plus walking, cycling and driving straight there. A mode with no route, or over two hours, is missing.
 */
async function trip(from: LL, to: LL): Promise<{ times: Times; routes: Routes }> {
	const res = await fetch(
		`https://api.transitous.org/api/v6/plan?fromPlace=${from.lat},${from.lon}&toPlace=${to.lat},${to.lon}` +
			`&time=${nextWeekdayMorning().toISOString()}&directModes=WALK,BIKE,CAR&maxDirectTime=7200`
	);
	if (!res.ok) throw new Error(`Travel times failed (${res.status})`);
	const { itineraries, direct }: { itineraries: Plan[]; direct: Plan[] } = await res.json();
	const best: Partial<Record<Mode, Plan>> = {
		walk: quickest(direct.filter((p) => p.legs.every((l) => l.mode === 'WALK'))),
		bike: quickest(direct.filter((p) => p.legs.every((l) => l.mode === 'BIKE'))),
		car: quickest(direct.filter((p) => p.legs.every((l) => l.mode === 'CAR'))),
		transit: quickest(itineraries)
	};
	const times: Times = {}, routes: Routes = {};
	for (const [m, p] of Object.entries(best) as [Mode, Plan | undefined][])
		if (p) {
			times[m] = Math.round(p.duration / 60);
			routes[m] = legs(p);
		}
	return { times, routes };
}

/** Travel times and routes to each place; null where the lookup failed. */
export const travelTimes = (from: LL, to: LL[]) => Promise.all(to.map((t) => trip(from, t).catch(() => null)));
