<script lang="ts">
	import 'maplibre-gl/dist/maplibre-gl.css';
	// MapLibre 6 finds its worker next to its own file, which a bundler moves; point it at the emitted copy.
	import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
	import type { GeoJSONSource, Map } from 'maplibre-gl';
	import type { ExpressionSpecification, FilterSpecification } from '@maplibre/maplibre-gl-style-spec';
	import type { FeatureCollection } from 'geojson';
	import { onMount } from 'svelte';
	import { Eye, EyeOff, LocateFixed } from 'lucide-static';
	import { CATEGORIES, COMMUTE, RADIUS, toFilter, type Mark, type Where } from '#lib/score.ts';
	import { inLondon } from '#lib/zones.ts';

	type Props = {
		center: [number, number] | undefined; // lon, lat
		fit?: [number, number][]; // zoom out to show these points, e.g. a route to one of your places
		weights: Record<string, number>;
		marks: FeatureCollection; // overlay drawn from the analysis: radius, trails, walking routes, labels
		onpick: (lon: number, lat: number) => void;
		dark?: boolean;
		zones?: FeatureCollection; // London fare zones, loaded by the page for places in London
	};
	let { center, fit, weights, marks, onpick, dark = false, zones }: Props = $props();
	const NONE: FeatureCollection = { type: 'FeatureCollection', features: [] };

	let el: HTMLDivElement;
	let map = $state<Map>();
	let wide = $state(false); // the prerendered page can't know the screen size
	// Hidden from the map only: unlike an importance of 0, the category still counts towards the score.
	let hidden = $state<string[]>([]);
	function toggle(id: string) {
		hidden = hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id];
		try { localStorage.setItem('hidden', JSON.stringify(hidden)); } catch { /* storage blocked: not remembered */ }
	}
	// OpenFreeMap's dark style, recoloured like the light one: blue water, our ink and haloes flipped.
	const THEMES = {
		light: { style: 'positron', ink: '#191919', halo: '#fff', water: '#aad3df', band: '#cdcdcd' },
		dark: { style: 'dark', ink: '#e8e8e8', halo: '#111', water: '#1d3b4f', band: '#3a3a3a' }
	};
	const look = (d: boolean) => THEMES[d ? 'dark' : 'light'];
	const styleUrl = (d: boolean) => `https://tiles.openfreemap.org/styles/${look(d).style}`;
	let styleDark = false; // the theme of the style on the map now
	let styled = $state(0); // bumped each time a style finishes loading and our layers are back on it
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
	const SHAPES: Record<Mark['shape'], string> = {
		circle: '<circle cx="20" cy="20" r="17"/>',
		square: '<rect x="3.5" y="3.5" width="33" height="33" rx="8"/>',
		hex: '<path d="M20 3 34.7 11.5v17L20 37 5.3 28.5v-17z"/>',
		pin: '<path d="M20 37C14.5 31 6 26 6 16.5a14 14 0 0 1 28 0c0 9.5-8.5 14.5-14 20.5z"/>'
	};
	/**
	 * A Lucide icon on the category's shape, `px` across: map markers and the key share it. A white ring and a thin dark
	 * edge keep it clear of both the light and the dark map, whatever the fill.
	 */
	const badge = (c: { color: string; icon: string; mark?: Mark }, px: number) => {
		const { shape, fill = c.color, ink = '#fff' } = c.mark ?? { shape: 'circle' as const };
		const ring = fill === '#ffffff' ? ink : '#fff';
		const [cy, size] = shape === 'pin' ? [16.5, 18] : [20, 22];
		return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 40 40" stroke-linejoin="round">` +
			`<g fill="${fill}" stroke="rgba(0,0,0,.55)" stroke-width="5">${SHAPES[shape]}</g><g fill="none" stroke="${ring}" stroke-width="2.5">${SHAPES[shape]}</g>` +
			`<g transform="translate(${20 - size / 2} ${cy - size / 2}) scale(${size / 24})" fill="none" stroke="${ink}" color="${ink}" stroke-width="2.5" stroke-linecap="round">` +
			`${c.icon.replace(/^[^>]*>|<\/svg>\s*$/g, '')}</g></svg>`;
	};
	const icons = (id: string) => ({
		minzoom: 12,
		layout: {
			'icon-image': `ns-${id}`, // prefixed: the base style's sprite already has a 'bus'
			'icon-size': zoomed(0.6, 1),
			// Zoomed out, markers that would overlap give way, so the ones shown can be read; from street level, every one shows.
			'icon-allow-overlap': ['step', ['zoom'], false, 15, true] as ExpressionSpecification,
			'icon-padding': 1
		}
	});
	const label = (font: string, size: number) => ({
		'text-font': [font],
		'text-size': size,
		'text-anchor': 'top' as const,
		'text-offset': [0, 1.1] as [number, number] // clear of the icon
	});
	const halo = (t: (typeof THEMES)['light']) => ({ 'text-color': t.ink, 'text-halo-color': t.halo, 'text-halo-width': 1.5 });

	onMount(() => {
		wide = matchMedia('(min-width: 961px)').matches;
		try { hidden = JSON.parse(localStorage.getItem('hidden') ?? '[]'); } catch { /* start with everything shown */ }
		styleDark = document.documentElement.dataset.theme === 'dark'; // set before first paint by app.html
		let m: Map | undefined;
		import('maplibre-gl').then((ml) => {
			ml.setWorkerUrl(workerUrl);
			m = new ml.Map({
				container: el,
				style: styleUrl(styleDark),
				center: [10, 30],
				zoom: 1.3,
				cooperativeGestures: matchMedia('(max-width: 960px)').matches // on phones the page scrolls past the map; two fingers move it
			});
			// The compass shows the map's rotation and tilt (right-drag or two fingers change them); a click puts both back.
			m.addControl(new ml.NavigationControl({ visualizePitch: true }));
			m.addControl({
				onAdd: () => {
					const box = document.createElement('div');
					box.className = 'maplibregl-ctrl maplibregl-ctrl-group';
					homeBtn = document.createElement('button');
					homeBtn.type = 'button';
					homeBtn.title = homeBtn.ariaLabel = 'Back to your spot';
					homeBtn.innerHTML = LocateFixed;
					homeBtn.className = 'home';
					homeBtn.onclick = home;
					homeBtn.disabled = !center;
					box.append(homeBtn);
					return box;
				},
				onRemove: () => {}
			});
			m.addControl(new ml.FullscreenControl({ container: wrap })); // the key goes full screen with the map
			m.addControl(new ml.ScaleControl(), 'bottom-left');
			const tip = new ml.Popup({ closeButton: false, closeOnClick: false, offset: 10 });
			const pois = CATEGORIES.filter((c) => c.layer === 'poi').map((c) => c.id);

			// On every style load, the first and each theme switch: a new style comes without our icons, layers and overlay.
			m.on('style.load', async () => {
				const mm = m!;
				const t = look(styleDark);
				// Icons are drawn at 3× and shown at 24 px, so they stay sharp on high-density screens.
				await Promise.all([...CATEGORIES.filter((c) => c.layer === 'poi'), COMMUTE].map(async (c) => {
					const img = new Image();
					img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(badge(c, 72))}`;
					await img.decode();
					if (!mm.hasImage(`ns-${c.id}`)) mm.addImage(`ns-${c.id}`, img, { pixelRatio: 3 });
				}));
				mm.addSource('marks', { type: 'geojson', data: marks });
				mm.addSource('zones', { type: 'geojson', data: zones ?? NONE });
				// Positron's water is grey; OpenStreetMap's light blue reads as water and stays paler than the bike paths.
				mm.setPaintProperty('water', 'fill-color', t.water);
				mm.setPaintProperty('waterway', 'line-color', t.water);
				// Keep street names on top: the first labels after the last road or railway (the dark style puts water names under the roads).
				const all = mm.getStyle().layers;
				const lastRoad = all.findLastIndex((l) => l.type !== 'symbol' && 'source-layer' in l && l['source-layer'] === 'transportation');
				const below = all.find((l, i) => i > lastRoad && l.type === 'symbol')?.id;
				const roads = mm.getStyle().layers.find((l) => 'source-layer' in l && l['source-layer'] === 'transportation')?.id;
				// Areas and lines go under the base labels; points, labels and the overlay go on top.
				const rank = (c: (typeof CATEGORIES)[number]) => (c.layer === 'landcover' || c.id === 'quiet' ? 0 : c.id === 'running' ? 1 : c.id === 'food' ? 2 : 3);
				for (const c of [...CATEGORIES].sort((a, b) => rank(a) - rank(b))) {
					if (c.layer === 'elevation' || c.layer === 'away') continue; // hills, airports and stations have no map layer
					if (c.id === 'running') mm.addLayer({ id: c.id, type: 'line', ...mark('trail'), ...line(c.color, 2) }, below);
					else if (c.id === 'quiet') // a band under the roads and railways that cost it points; an opaque tint of its ink, so overlaps don't darken
						mm.addLayer({ id: c.id, type: 'line', ...tiles(c.layer, c.where), layout: { 'line-cap': 'round' },
							paint: { 'line-color': t.band, 'line-width': zoomed(8, 28) } }, roads);
					else if (c.id === 'gyms') mm.addLayer({ id: c.id, type: 'symbol', ...mark('gym'), ...icons(c.id) }); // from Photon, not the tiles
					else if (c.layer === 'landcover')
						mm.addLayer({ id: c.id, type: 'fill', ...tiles(c.layer, c.where), paint: { 'fill-color': c.color, 'fill-opacity': 0.22 } }, below);
					else if (c.layer === 'transportation') mm.addLayer({ id: c.id, type: 'line', ...tiles(c.layer, c.where), ...line(c.color, 2.5) }, below);
					else mm.addLayer({ id: c.id, type: 'symbol', ...tiles(c.layer, c.where), ...icons(c.id) });
					if (c.lines) mm.addLayer({ id: `${c.id}-lines`, type: 'line', ...tiles('transportation', c.lines), ...line(c.color, 2.5) }, below);
				}
				for (const [id, where] of [['rail', STATIONS], ['groceries', CATEGORIES.find((c) => c.id === 'groceries')!.where]] as const)
					mm.addLayer({ id: `${id}-labels`, type: 'symbol', ...tiles('poi', where), minzoom: 14,
						layout: { 'text-field': ['get', 'name'], 'text-optional': true, ...label('Noto Sans Regular', 11) }, paint: halo(t) });
				mm.addLayer({ id: 'spot-radius', type: 'line', ...mark('radius'),
					paint: { 'line-color': t.ink, 'line-width': 1.5, 'line-opacity': 0.5, 'line-dasharray': [3, 3] } });
				mm.addLayer({ id: 'walks', type: 'line', ...mark('route'), layout: { 'line-cap': 'round' },
					paint: { 'line-color': t.ink, 'line-width': 3, 'line-dasharray': [0.1, 2] } });
				// Routes to your places, named after the commute category so they show and hide with it.
				mm.addLayer({ id: 'commute', type: 'line', ...mark('trip-ride'), layout: { 'line-cap': 'round', 'line-join': 'round' },
					paint: { 'line-color': t.ink, 'line-width': 4 } });
				mm.addLayer({ id: 'commute-lines', type: 'line', ...mark('trip-walk'), layout: { 'line-cap': 'round' },
					paint: { 'line-color': t.ink, 'line-width': 3, 'line-dasharray': [0.1, 2] } });
				mm.addLayer({ id: 'commute-labels', type: 'symbol', ...mark('trip'),
					layout: { 'icon-image': 'ns-commute', 'icon-anchor': 'bottom', 'icon-allow-overlap': true, 'text-field': ['get', 'text'],
						'text-allow-overlap': true, ...label('Noto Sans Bold', 12) },
					paint: { ...halo(t), 'text-halo-width': 2 } });
				// Fare zones: odd zones lightly shaded, dashed boundaries, names inside each band (over the markers, which give way).
				const bands = ['!', ['has', 'label']] as FilterSpecification;
				mm.addLayer({ id: 'zones', type: 'fill', source: 'zones', filter: bands,
					paint: { 'fill-color': t.ink, 'fill-opacity': ['case', ['==', ['%', ['get', 'zone'], 2], 1], 0.09, 0] } }, roads);
				mm.addLayer({ id: 'zones-lines', type: 'line', source: 'zones', filter: bands,
					paint: { 'line-color': t.ink, 'line-opacity': 0.5, 'line-width': 1.5, 'line-dasharray': [4, 3] } }, below);
				mm.addLayer({ id: 'zones-labels', type: 'symbol', source: 'zones', filter: ['has', 'label'],
					layout: { 'text-field': ['concat', 'Zone ', ['to-string', ['get', 'zone']]], 'text-font': ['Noto Sans Bold'], 'text-size': 13 },
					paint: { ...halo(t), 'text-opacity': 0.75 } });
				mm.addLayer({ id: 'spot', type: 'circle', ...mark('center'),
					paint: { 'circle-color': t.ink, 'circle-radius': 7, 'circle-stroke-color': t.halo, 'circle-stroke-width': 3 } });
				mm.addLayer({ id: 'walks-labels', type: 'symbol', ...mark('label'),
					layout: { 'text-field': ['get', 'text'], 'text-allow-overlap': true, ...label('Noto Sans Bold', 12), 'text-anchor': 'bottom', 'text-offset': [0, -1.1] },
					paint: { ...halo(t), 'text-halo-width': 2 } });
				map = mm;
				styled++;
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

	/** Map layers each key entry shows and hides. */
	const layersOf = (id: string) => (id === 'spot' ? ['spot', 'spot-radius'] : [id, `${id}-lines`, `${id}-labels`]);
	$effect(() => {
		if (!map || dark === styleDark) return;
		styleDark = dark;
		map.setStyle(styleUrl(dark), { diff: false }); // a full reload, so 'style.load' fires and puts our layers back
	});

	$effect(() => {
		if (!map || !styled) return;
		// A category at importance 0 is off the map whatever the key says; the supermarket walks go with groceries.
		const scored: [string, boolean][] = [
			...[...CATEGORIES, COMMUTE].map((c): [string, boolean] => [c.id, weights[c.id] > 0]),
			['walks', weights.groceries > 0],
			['spot', true],
			['zones', true]
		];
		for (const [id, on] of scored)
			for (const l of layersOf(id))
				if (map.getLayer(l)) map.setLayoutProperty(l, 'visibility', on && !hidden.includes(id) ? 'visible' : 'none');
	});

	// Everything drawn on the map has a row in the key: a swatch drawn like it, a name and a show/hide switch.
	const sw = (kind: string, color: string) => `<i class="${kind}" style="--c:${color}"></i>`;
	const has = (kind: string) => marks.features.some((f) => f.properties?.kind === kind);
	const keyRows = $derived([
		...CATEGORIES.filter((c) => c.layer !== 'elevation' && c.layer !== 'away' && weights[c.id] > 0).map((c) => ({
			id: c.id,
			label: c.id === 'quiet' ? 'Noisy roads and railways' : c.name,
			swatch:
				c.layer === 'poi' ? badge(c, 20) + (c.lines ? sw('line short', c.color) : '')
				: c.id === 'quiet' ? sw('band', look(dark).band)
				: sw(c.layer === 'landcover' ? 'area' : 'line', c.color)
		})),
		...(weights.groceries > 0 && has('route') ? [{ id: 'walks', label: 'Walks to the nearest supermarkets', swatch: sw('dots', look(dark).ink) }] : []),
		...(weights.commute > 0 && has('trip') ? [{ id: 'commute', label: 'Your places, and the way there', swatch: badge(COMMUTE, 20) }] : []),
		...(has('center') ? [{ id: 'spot', label: 'Your spot, and 1 km around it', swatch: sw('ring', look(dark).ink) }] : []),
		...(zones && center && inLondon(...center) ? [{ id: 'zones', label: 'London fare zones (approximate)', swatch: sw('dashes', look(dark).ink) }] : [])
	]);

	$effect(() => {
		(map?.getSource('marks') as GeoJSONSource | undefined)?.setData(marks);
	});

	$effect(() => {
		if (styled) (map?.getSource('zones') as GeoJSONSource | undefined)?.setData(zones ?? NONE);
	});

	$effect(() => {
		if (!map || !fit?.length) return;
		const lons = fit.map((p) => p[0]), lats = fit.map((p) => p[1]);
		map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
			padding: { top: 50, right: 60, bottom: 100, left: wide ? 280 : 50 }, // clear of the key (open on wide screens) and the credits
			maxZoom: 16
		});
	});

	let wrap: HTMLDivElement;
	let homeBtn: HTMLButtonElement | undefined;
	/** Frame the scored spot and its 1 km circle, facing north and flat. */
	function home() {
		if (!map || !center) return;
		const [lon, lat] = center;
		const dLat = RADIUS / 111320, dLon = dLat / Math.cos((lat * Math.PI) / 180);
		const cam = map.cameraForBounds([[lon - dLon, lat - dLat], [lon + dLon, lat + dLat]], { padding: 24, bearing: 0 });
		if (cam) map.easeTo({ ...cam, bearing: 0, pitch: 0 });
	}
	$effect(() => {
		if (homeBtn) homeBtn.disabled = !center;
		if (map && center) home();
	});
</script>

<div class="wrap" bind:this={wrap}>
	<div class="map" bind:this={el} role="region" aria-label="Map. Click anywhere to score that spot."></div>
	<!-- Open on wide screens; on phones it would cover much of the map. -->
	<details class="key" open={wide}>
		<summary>Key <span>· tap to show or hide</span></summary>
		<ul>
			{#each keyRows as row (row.id)}
				{@const shown = !hidden.includes(row.id)}
				<li>
					<button aria-pressed={shown} onclick={() => toggle(row.id)} title={shown ? 'Hide from the map' : 'Show on the map'}>
						<span class="sw" aria-hidden="true">{@html row.swatch}</span>
						<span class="label">{row.label}</span>
						<span class="eye" aria-hidden="true">{@html shown ? Eye : EyeOff}</span>
					</button>
				</li>
			{/each}
		</ul>
		<p class="note">Zoomed out, places close together hide behind each other; zoom in to see every one.</p>
	</details>
</div>

<style>
	.wrap,
	.map {
		position: relative;
		width: 100%;
		height: 100%;
	}
	:global(.maplibregl-ctrl button.home) {
		display: grid;
		place-items: center;
	}
	:global(.maplibregl-ctrl button.home svg) {
		width: 17px;
		height: 17px;
	}
	.key {
		position: absolute;
		left: 10px;
		top: 10px; /* the credits take the bottom, and wrap onto several lines on phones */
		max-width: calc(100% - 20px);
		padding: 6px 10px;
		border-radius: 8px;
		background: color-mix(in srgb, var(--panel) 94%, transparent);
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.2);
		max-height: calc(100% - 20px);
		overflow-y: auto; /* on short maps the key scrolls rather than running off the bottom */
		box-sizing: border-box;
		font: 12px/1.3 system-ui, -apple-system, 'Segoe UI', sans-serif;
		color: var(--ink);
	}
	summary {
		cursor: pointer;
		font-weight: 600;
	}
	summary span {
		font-weight: normal;
		color: var(--ink-2);
	}
	.key ul {
		list-style: none;
		margin: 6px 0 0;
		padding: 0;
		display: grid;
		gap: 4px;
	}
	.key button {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		margin: 0;
		padding: 2px 0;
		border: 0;
		background: none;
		font: inherit;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}
	.key [aria-pressed='false'] > :not(.eye) {
		opacity: 0.4;
	}
	.label {
		flex: 1;
	}
	.eye {
		display: inline-flex;
		color: var(--ink-2);
	}
	.eye :global(svg) {
		width: 14px;
		height: 14px;
	}
	.sw {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		gap: 2px;
		width: 34px;
	}
	.sw :global(svg) {
		width: 20px;
		height: 20px;
	}
	.note {
		max-width: 240px;
		margin: 6px 0 0;
		color: var(--ink-2);
	}
	.sw :global(i) {
		flex: none;
		width: 18px;
		height: 4px;
		border-radius: 2px;
		background: var(--c);
	}
	.sw :global(i.short) {
		width: 12px;
	}
	.sw :global(i.band) {
		height: 9px;
	}
	.sw :global(i.area) {
		height: 12px;
		border-radius: 3px;
		background: color-mix(in srgb, var(--c) 30%, var(--panel));
	}
	.sw :global(i.dashes) {
		height: 0;
		border-top: 2px dashed var(--c);
		border-radius: 0;
		background: none;
	}
	.sw :global(i.dots) {
		height: 0;
		border-top: 3px dotted var(--c);
		border-radius: 0;
		background: none;
	}
	.sw :global(i.ring) {
		width: 14px;
		height: 14px;
		box-sizing: border-box;
		border: 1.5px dashed var(--c);
		border-radius: 50%;
		background: radial-gradient(var(--c) 0 2.5px, transparent 3px);
	}
	/* MapLibre's own controls, credits and tips are white; match them to the theme. */
	:global([data-theme='dark'] .maplibregl-ctrl-group) {
		filter: invert(0.9) hue-rotate(180deg);
	}
	:global([data-theme='dark'] .maplibregl-ctrl-attrib),
	:global([data-theme='dark'] .maplibregl-popup-content) {
		background: var(--panel);
		color: var(--ink);
	}
	:global([data-theme='dark'] .maplibregl-ctrl-attrib a) {
		color: var(--ink-2);
	}
	:global([data-theme='dark'] .maplibregl-popup-tip) {
		border-top-color: var(--panel);
		border-bottom-color: var(--panel);
	}
</style>
