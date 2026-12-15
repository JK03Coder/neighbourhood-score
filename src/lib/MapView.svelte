<script lang="ts">
	import 'maplibre-gl/dist/maplibre-gl.css';
	// MapLibre 6 finds its worker next to its own file, which a bundler moves; point it at the emitted copy.
	import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
	import type { GeoJSONSource, Map } from 'maplibre-gl';
	import type { ExpressionSpecification, FilterSpecification } from '@maplibre/maplibre-gl-style-spec';
	import type { FeatureCollection } from 'geojson';
	import { onMount } from 'svelte';
	import { CATEGORIES, RADIUS, toFilter, type Where } from '#lib/score.ts';

	type Props = {
		center: [number, number] | undefined; // lon, lat
		weights: Record<string, number>;
		marks: FeatureCollection; // overlay drawn from the analysis: radius, trails, walking routes, labels
		onpick: (lon: number, lat: number) => void;
	};
	let { center, weights, marks, onpick }: Props = $props();

	let el: HTMLDivElement;
	let map = $state<Map>();
	const INK = '#191919';
	const STATIONS: Where = [{ class: ['railway'], subclass: ['station', 'halt', 'subway'] }];
	const zoomed = (lo: number, hi: number): ExpressionSpecification => ['interpolate', ['linear'], ['zoom'], 12, lo, 16, hi];
	const tiles = (layer: string, where: Where) => ({
		source: 'openmaptiles',
		'source-layer': layer,
		filter: toFilter(where) as FilterSpecification
	});
	const mark = (kind: string) => ({ source: 'marks', filter: ['==', ['get', 'kind'], kind] as FilterSpecification });
	const line = (color: string, width: number) => ({
		layout: { 'line-cap': 'round' as const },
		paint: { 'line-color': color, 'line-width': zoomed(width / 2, width * 1.5) }
	});
	const dot = (color: string) => ({
		minzoom: 12,
		paint: { 'circle-color': color, 'circle-radius': zoomed(2.5, 6), 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 }
	});
	const label = (font: string, size: number) => ({
		'text-font': [font],
		'text-size': size,
		'text-anchor': 'top' as const,
		'text-offset': [0, 0.7] as [number, number]
	});
	const halo = { 'text-color': INK, 'text-halo-color': '#fff', 'text-halo-width': 1.5 };

	onMount(() => {
		let m: Map | undefined;
		import('maplibre-gl').then((ml) => {
			ml.setWorkerUrl(workerUrl);
			m = new ml.Map({
				container: el,
				style: 'https://tiles.openfreemap.org/styles/positron',
				center: [10, 30],
				zoom: 1.3,
				cooperativeGestures: matchMedia('(max-width: 960px)').matches // on phones the page scrolls past the map; two fingers move it
			});
			m.addControl(new ml.NavigationControl({ showCompass: false }));
			const tip = new ml.Popup({ closeButton: false, closeOnClick: false, offset: 10 });
			const pois = CATEGORIES.filter((c) => c.layer === 'poi').map((c) => c.id);

			m.on('load', () => {
				const mm = m!;
				mm.addSource('marks', { type: 'geojson', data: marks });
				const below = mm.getStyle().layers.find((l) => l.type === 'symbol')?.id; // keep street names on top
				const roads = mm.getStyle().layers.find((l) => 'source-layer' in l && l['source-layer'] === 'transportation')?.id;
				// Areas and lines go under the base labels; points, labels and the overlay go on top.
				const rank = (c: (typeof CATEGORIES)[number]) => (c.layer === 'landcover' || c.id === 'quiet' ? 0 : c.id === 'running' ? 1 : c.id === 'food' ? 2 : 3);
				for (const c of [...CATEGORIES].sort((a, b) => rank(a) - rank(b))) {
					if (c.layer === 'elevation') continue; // hills have no map layer
					if (c.id === 'running') mm.addLayer({ id: c.id, type: 'line', ...mark('trail'), ...line(c.color, 2) }, below);
					else if (c.id === 'quiet') // a band under the roads and railways that cost it points; an opaque tint of its ink, so overlaps don't darken
						mm.addLayer({ id: c.id, type: 'line', ...tiles(c.layer, c.where), layout: { 'line-cap': 'round' },
							paint: { 'line-color': '#cdcdcd', 'line-width': zoomed(8, 28) } }, roads);
					else if (c.id === 'gyms') mm.addLayer({ id: c.id, type: 'circle', ...mark('gym'), ...dot(c.color) }); // from Photon, not the tiles
					else if (c.layer === 'landcover')
						mm.addLayer({ id: c.id, type: 'fill', ...tiles(c.layer, c.where), paint: { 'fill-color': c.color, 'fill-opacity': 0.22 } }, below);
					else if (c.layer === 'transportation') mm.addLayer({ id: c.id, type: 'line', ...tiles(c.layer, c.where), ...line(c.color, 2.5) }, below);
					else mm.addLayer({ id: c.id, type: 'circle', ...tiles(c.layer, c.where), ...dot(c.color) });
					if (c.lines) mm.addLayer({ id: `${c.id}-lines`, type: 'line', ...tiles('transportation', c.lines), ...line(c.color, 2.5) }, below);
				}
				for (const [id, where] of [['rail', STATIONS], ['groceries', CATEGORIES.find((c) => c.id === 'groceries')!.where]] as const)
					mm.addLayer({ id: `${id}-labels`, type: 'symbol', ...tiles('poi', where), minzoom: 14,
						layout: { 'text-field': ['get', 'name'], 'text-optional': true, ...label('Noto Sans Regular', 11) }, paint: halo });
				mm.addLayer({ id: 'marks-radius', type: 'line', ...mark('radius'),
					paint: { 'line-color': INK, 'line-width': 1.5, 'line-opacity': 0.5, 'line-dasharray': [3, 3] } });
				mm.addLayer({ id: 'marks-route', type: 'line', ...mark('route'), layout: { 'line-cap': 'round' },
					paint: { 'line-color': INK, 'line-width': 3, 'line-dasharray': [0.1, 2] } });
				mm.addLayer({ id: 'marks-center', type: 'circle', ...mark('center'),
					paint: { 'circle-color': INK, 'circle-radius': 7, 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
				mm.addLayer({ id: 'marks-label', type: 'symbol', ...mark('label'),
					layout: { 'text-field': ['get', 'text'], 'text-allow-overlap': true, ...label('Noto Sans Bold', 12), 'text-anchor': 'bottom', 'text-offset': [0, -0.8] },
					paint: { ...halo, 'text-halo-width': 2 } });
				map = mm;
			});

			m.on('mousemove', pois, (e) => {
				const f = e.features?.[0];
				const name = f?.properties.name || f?.properties.text || CATEGORIES.find((c) => c.id === f?.layer.id)?.name;
				tip.setLngLat(e.lngLat).setText(String(name)).addTo(m!);
			});
			m.on('mouseleave', pois, () => tip.remove());
			m.on('click', (e) => onpick(e.lngLat.lng, e.lngLat.lat));
		});
		return () => m?.remove();
	});

	$effect(() => {
		if (!map) return;
		for (const c of CATEGORIES)
			for (const id of [c.id, `${c.id}-lines`, `${c.id}-labels`])
				if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', weights[c.id] > 0 ? 'visible' : 'none');
	});

	$effect(() => {
		(map?.getSource('marks') as GeoJSONSource | undefined)?.setData(marks);
	});

	$effect(() => {
		if (!map || !center) return;
		const [lon, lat] = center;
		const dLat = RADIUS / 111320, dLon = dLat / Math.cos((lat * Math.PI) / 180);
		map.fitBounds([[lon - dLon, lat - dLat], [lon + dLon, lat + dLat]], { padding: 24 });
	});
</script>

<div class="map" bind:this={el} role="region" aria-label="Map. Click anywhere to score that spot."></div>

<style>
	.map {
		width: 100%;
		height: 100%;
	}
</style>
