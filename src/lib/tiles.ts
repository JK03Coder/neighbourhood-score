import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

/** Metres east and north of the searched point. */
export type P = [number, number];
type Props = Record<string, string | number | boolean>;
/**
 * One map feature in local metres. Points: [[pt]]. Polygons: their rings.
 * Lines: one entry per segment, so a line split across tiles is never counted twice.
 */
export type Feat = { layer: string; p: Props; type: number; geom: P[][]; ll?: [number, number] };

const Z = 14; // OpenMapTiles' most detailed zoom: every POI and path is in it
let template: Promise<string> | undefined;

/** Fetches and decodes the OpenFreeMap vector tiles covering `radius` metres around a point, at zoom `z`. */
export async function loadFeatures(
	lat: number,
	lon: number,
	radius: number,
	keep: (layer: string, p: Props) => boolean,
	z = Z
): Promise<Feat[]> {
	template ??= fetch('https://tiles.openfreemap.org/planet')
		.then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Tile index failed (${r.status})`))))
		.then((j) => j.tiles[0] as string);
	const url = await template.catch((e) => {
		template = undefined; // retry next time
		throw e;
	});

	const n = 2 ** z;
	const kx = 111320 * Math.cos((lat * Math.PI) / 180); // metres per degree of longitude here
	const ky = 111320;
	const tileX = (lo: number) => Math.floor(((lo + 180) / 360) * n);
	const tileY = (la: number) =>
		Math.floor(((1 - Math.asinh(Math.tan((la * Math.PI) / 180)) / Math.PI) / 2) * n);

	async function tile(x: number, y: number): Promise<Feat[]> {
		const res = await fetch(url.replace('{z}', `${z}`).replace('{x}', `${x}`).replace('{y}', `${y}`));
		if (!res.ok) throw new Error(`Map tile failed (${res.status})`);
		const vt = new VectorTile(new PbfReader(new Uint8Array(await res.arrayBuffer())));
		const out: Feat[] = [];
		for (const [name, layer] of Object.entries(vt.layers)) {
			const E = layer.extent;
			// Tiles overlap by a small buffer; only keep what lies inside this tile.
			const own = (px: number, py: number) => px >= 0 && px < E && py >= 0 && py < E;
			const toLL = (q: { x: number; y: number }): [number, number] => [
				((x + q.x / E) / n) * 360 - 180,
				(Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + q.y / E)) / n))) * 180) / Math.PI
			];
			const local = (q: { x: number; y: number }): P => {
				const [lo, la] = toLL(q);
				return [(lo - lon) * kx, (la - lat) * ky];
			};
			for (let i = 0; i < layer.length; i++) {
				const f = layer.feature(i);
				if (!keep(name, f.properties)) continue;
				const g = f.loadGeometry();
				if (f.type === 1) {
					const q = g[0][0];
					if (own(q.x, q.y)) out.push({ layer: name, p: f.properties, type: 1, geom: [[local(q)]], ll: toLL(q) });
				} else if (f.type === 2) {
					const segs = g.flatMap((line) =>
						line
							.slice(1)
							.map((b, j) => [line[j], b])
							.filter(([a, b]) => own((a.x + b.x) / 2, (a.y + b.y) / 2))
							.map((s) => s.map(local))
					);
					if (segs.length) out.push({ layer: name, p: f.properties, type: 2, geom: segs });
				} else if (f.type === 3) {
					out.push({ layer: name, p: f.properties, type: 3, geom: g.map((ring) => ring.map(local)) });
				}
			}
		}
		return out;
	}

	const jobs: Promise<Feat[]>[] = [];
	for (let x = tileX(lon - radius / kx); x <= tileX(lon + radius / kx); x++)
		for (let y = tileY(lat + radius / ky); y <= tileY(lat - radius / ky); y++) jobs.push(tile(x, y));
	return (await Promise.all(jobs)).flat();
}

/** Ground height in metres at points given in metres east and north of a place, from Open-Meteo (the Copernicus 90 m terrain model). */
export async function loadHeights(lat: number, lon: number, pts: P[]): Promise<number[]> {
	const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 111320;
	const lats = pts.map(([, y]) => (lat + y / ky).toFixed(5)), lons = pts.map(([x]) => (lon + x / kx).toFixed(5));
	const res = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`);
	if (!res.ok) throw new Error(`Height lookup failed (${res.status})`);
	return (await res.json()).elevation;
}

/**
 * Named places with any of these OSM tags within `radius` metres, as 'poi' features with the tag as a property.
 * For what OpenMapTiles leaves out of its tiles: Photon (the address search) can look places up by tag.
 */
export async function loadPlaces(lat: number, lon: number, radius: number, tags: Record<string, string[]>): Promise<Feat[]> {
	const filter = Object.entries(tags).flatMap(([k, vs]) => vs.map((v) => `&osm_tag=${k}:${v}`)).join('');
	// shortcut: Photon returns at most 50 places, so counts top out there; self-host Photon if the densest areas matter
	const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&radius=${radius / 1000}&limit=50${filter}`);
	if (!res.ok) throw new Error(`Place search failed (${res.status})`);
	const { features } = await res.json();
	const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 111320;
	return features.map((f: { properties: Record<string, string>; geometry: { coordinates: [number, number] } }): Feat => {
		const { osm_key, osm_value, name = '' } = f.properties;
		const [lo, la] = f.geometry.coordinates;
		return { layer: 'poi', p: { [osm_key]: osm_value, name }, type: 1, geom: [[[(lo - lon) * kx, (la - lat) * ky]]], ll: [lo, la] };
	});
}
