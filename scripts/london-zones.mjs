// Builds static/london-zones.geojson: approximate London fare zones, from the zone OpenStreetMap gives each station.
// Zones belong to stations, not land, so there is no official map of them. Every spot takes the zone of its nearest
// station, smoothed so a boundary runs midway between stations of different zones; a two-zone station (2;3) counts as
// 2.5, so the boundary passes through it. Land over 2.5 km from any station is left out.
// Run: node scripts/london-zones.mjs [stations.json]   (an Overpass response; fetched when not given)
import { contours } from 'd3-contour';
import { readFileSync, writeFileSync } from 'node:fs';

const BOX = [51.2, -0.8, 51.85, 0.45]; // south, west, north, east: Greater London and the zones 7–9 lines beyond it
const query = `[out:json][timeout:90];(nwr["railway"~"station|halt"]["fare_zone"](${BOX});nwr["public_transport"="station"]["fare_zone"](${BOX}););out center tags;`;
const raw = process.argv[2]
	? JSON.parse(readFileSync(process.argv[2], 'utf8'))
	: await (await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: query }), headers: { 'User-Agent': 'neighbourhood-score-build' } })).json();

const seen = new Set();
const stations = [];
for (const e of raw.elements) {
	const zones = e.tags.fare_zone.split(';').map(Number);
	const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
	if (lat == null || zones.some((z) => !(z >= 1 && z <= 9))) continue;
	const key = `${lat.toFixed(3)},${lon.toFixed(3)},${zones}`;
	if (seen.has(key)) continue;
	seen.add(key);
	stations.push({ lat, lon, v: zones.reduce((a, b) => a + b) / zones.length });
}

const STEP = 150, BLUR = 500, REACH = 2500; // metres
const kx = 111320 * Math.cos((51.5 * Math.PI) / 180), ky = 110540;
const [s, w, n, e] = BOX;
const W = Math.ceil(((e - w) * kx) / STEP), H = Math.ceil(((n - s) * ky) / STEP);
const pts = stations.map((p) => [((p.lon - w) * kx) / STEP, ((p.lat - s) * ky) / STEP, p.v]);
const field = new Float64Array(W * H), near = new Float64Array(W * H);
for (let y = 0; y < H; y++)
	for (let x = 0; x < W; x++) {
		let best = Infinity, v = 0;
		for (const [px, py, pv] of pts) {
			const d = (px - x) ** 2 + (py - y) ** 2;
			if (d < best) (best = d), (v = pv);
		}
		field[y * W + x] = v;
		near[y * W + x] = Math.sqrt(best) * STEP;
	}
// Gaussian blur, rows then columns
const r = Math.ceil((3 * BLUR) / STEP), kern = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-(((i - r) * STEP) ** 2) / (2 * BLUR ** 2)));
const blur = (src, along) => {
	const out = new Float64Array(W * H);
	for (let y = 0; y < H; y++)
		for (let x = 0; x < W; x++) {
			let t = 0, k = 0;
			for (let i = -r; i <= r; i++) {
				const xx = along ? x + i : x, yy = along ? y : y + i;
				if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
				t += src[yy * W + xx] * kern[i + r];
				k += kern[i + r];
			}
			out[y * W + x] = t / k;
		}
	return out;
};
const smooth = blur(blur(field, true), false);

const toLL = ([x, y]) => [+(w + (x * STEP) / kx).toFixed(5), +(s + (y * STEP) / ky).toFixed(5)];
const features = [];
for (let z = 1; z <= 9; z++) {
	// Positive inside zone z's band; contouring at 0 gives the band with its holes.
	const inside = Array.from(smooth, (v, i) => (near[i] > REACH ? -1 : 0.5 - Math.abs(v - z)));
	const [poly] = contours().size([W, H]).thresholds([0])(inside);
	if (!poly.coordinates.length) continue;
	features.push({ type: 'Feature', properties: { zone: z }, geometry: { type: 'MultiPolygon', coordinates: poly.coordinates.map((p) => p.map((ring) => ring.map(toLL))) } });
}
// Labels inside each band: along 16 rays from Charing Cross, the middle of each stretch of one zone.
const at = (x, y) => (x < 0 || y < 0 || x >= W - 1 || y >= H - 1 || near[Math.round(y) * W + Math.round(x)] > REACH ? 0 : Math.round(smooth[Math.round(y) * W + Math.round(x)]));
const cx = ((-0.1276 - w) * kx) / STEP, cy = ((51.5073 - s) * ky) / STEP;
features.push({ type: 'Feature', properties: { zone: 1, label: true }, geometry: { type: 'Point', coordinates: toLL([cx, cy]) } });
for (let a = 0; a < 16; a++) {
	const dx = Math.cos((a * Math.PI) / 8), dy = Math.sin((a * Math.PI) / 8);
	let from = 0, cur = at(cx, cy);
	for (let t = 1; t <= 45000 / STEP + 1; t++) {
		const z = at(cx + dx * t, cy + dy * t);
		if (z === cur) continue;
		if (cur > 1 && (t - from) * STEP >= 800) {
			const m = (from + t) / 2;
			features.push({ type: 'Feature', properties: { zone: cur, label: true }, geometry: { type: 'Point', coordinates: toLL([cx + dx * m, cy + dy * m]) } });
		}
		(from = t), (cur = z);
	}
}
writeFileSync(new URL('../static/london-zones.geojson', import.meta.url), JSON.stringify({ type: 'FeatureCollection', features }));
console.log(`${stations.length} stations, ${features.length} features`);
