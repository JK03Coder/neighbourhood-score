import type { FeatureCollection, MultiPolygon, Position } from 'geojson';

/** Around London's fare zones (south, west, north, east): only places in it load the zones. */
export const LONDON = [51.25, -0.65, 51.8, 0.35];
export const inLondon = (lon: number, lat: number) => lat > LONDON[0] && lon > LONDON[1] && lat < LONDON[2] && lon < LONDON[3];

let zones: Promise<FeatureCollection> | undefined;
/** Approximate fare zones, built by scripts/london-zones.mjs; fetched once. */
export const loadZones = () =>
	(zones ??= fetch('/london-zones.geojson').then((r) => (r.ok ? r.json() : Promise.reject(r.status))).catch((e) => ((zones = undefined), Promise.reject(e))));

const inRing = (ring: Position[], x: number, y: number) => {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [xi, yi] = ring[i], [xj, yj] = ring[j];
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
};
/** The fare zone of a spot, or undefined beyond the zones. */
export function zoneAt(fc: FeatureCollection, lon: number, lat: number): number | undefined {
	for (const f of fc.features)
		if (f.geometry.type === 'MultiPolygon' && (f.geometry as MultiPolygon).coordinates.some(([outer, ...holes]) => inRing(outer, lon, lat) && !holes.some((h) => inRing(h, lon, lat))))
			return f.properties?.zone;
}
