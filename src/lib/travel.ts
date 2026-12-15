import type { Times } from './score.ts';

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

type Plan = { duration: number; legs: { mode: string }[] };
const quickest = (plans: Plan[]) => (plans.length ? Math.round(Math.min(...plans.map((p) => p.duration)) / 60) : undefined);

/**
 * One-way minutes to a place from a single Transitous (open-source MOTIS) query: public transport leaving 8 am on the
 * next weekday, plus walking, cycling and driving straight there. A mode with no route, or over two hours, is missing.
 */
async function times(from: LL, to: LL): Promise<Times> {
	const res = await fetch(
		`https://api.transitous.org/api/v6/plan?fromPlace=${from.lat},${from.lon}&toPlace=${to.lat},${to.lon}` +
			`&time=${nextWeekdayMorning().toISOString()}&directModes=WALK,BIKE,CAR&maxDirectTime=7200`
	);
	if (!res.ok) throw new Error(`Travel times failed (${res.status})`);
	const { itineraries, direct }: { itineraries: Plan[]; direct: Plan[] } = await res.json();
	const only = (mode: string) => quickest(direct.filter((p) => p.legs.every((l) => l.mode === mode)));
	return { walk: only('WALK'), bike: only('BIKE'), car: only('CAR'), transit: quickest(itineraries) };
}

/** Travel times to each place; null where the lookup failed. */
export const travelTimes = (from: LL, to: LL[]) => Promise.all(to.map((t) => times(from, t).catch(() => null)));
