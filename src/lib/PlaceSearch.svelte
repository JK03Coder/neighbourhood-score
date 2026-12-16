<script lang="ts" module>
	export type Place = { label: string; lon: number; lat: number };
	type Photon = { properties: Record<string, string>; geometry: { coordinates: [number, number] } };

	const toPlace = ({ properties: p, geometry }: Photon): Place => {
		const street = [p.housenumber, p.street].filter(Boolean).join(' ');
		const label = [...new Set([p.name, street, p.district, p.city, p.state, p.country].filter(Boolean))].join(', ');
		return { label, lon: geometry.coordinates[0], lat: geometry.coordinates[1] };
	};

	/** A name for a spot picked on the map: the nearest address or named place, else its coordinates. */
	export async function nameAt(lat: number, lon: number) {
		const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}`).catch(() => undefined);
		const f: Photon | undefined = res?.ok ? (await res.json()).features[0] : undefined;
		return f ? `Near ${toPlace(f).label}` : `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
	}
</script>

<script lang="ts">
	type Props = {
		id: string;
		label: string; // for screen readers
		placeholder: string;
		button: string;
		near?: Place; // rank results near here first
		value?: string;
		onpick: (place: Place) => void;
	};
	let { id, label, placeholder, button, near, value = $bindable(''), onpick }: Props = $props();
	let suggestions = $state<Place[]>([]);
	let error = $state('');

	// Photon (komoot) is an open-source geocoder built for search-as-you-type.
	async function geocode(q: string, limit: number): Promise<Place[]> {
		const bias = near ? `&lat=${near.lat}&lon=${near.lon}` : '';
		const res = await fetch(`https://photon.komoot.io/api/?limit=${limit}&q=${encodeURIComponent(q)}${bias}`);
		if (!res.ok) throw new Error(`Address search failed (${res.status}). Try again in a moment.`);
		return (await res.json()).features.map(toPlace);
	}

	let timer: ReturnType<typeof setTimeout>;
	function oninput() {
		error = '';
		const picked = suggestions.find((s) => s.label === value);
		if (picked) return onpick(picked);
		clearTimeout(timer);
		if (value.trim().length < 3) return;
		const q = value;
		timer = setTimeout(async () => {
			const found = await geocode(q, 5).catch(() => []);
			if (q === value) suggestions = found;
		}, 250);
	}

	async function onsubmit(e: SubmitEvent) {
		e.preventDefault();
		if (!value.trim()) return;
		try {
			const hit = suggestions.find((s) => s.label === value) ?? (await geocode(value, 1))[0];
			if (hit) onpick(hit);
			else error = `Couldn't find “${value}”. Try adding the city.`;
		} catch (err) {
			error = (err as Error).message;
		}
	}
</script>

<form {onsubmit} role="search">
	<label for={id} class="sr-only">{label}</label>
	<input {id} type="search" list="{id}-places" {placeholder} autocomplete="off" bind:value {oninput} />
	<datalist id="{id}-places">
		{#each suggestions as s}<option value={s.label}></option>{/each}
	</datalist>
	<button>{button}</button>
</form>
{#if error}<p class="error" role="alert">{error}</p>{/if}

<style>
	form {
		display: flex;
		gap: 8px;
	}
	input {
		flex: 1;
		min-width: 0;
		font: inherit;
		padding: 9px 12px;
		border: 1px solid var(--field);
		border-radius: 8px;
		background: var(--panel);
		color: var(--ink);
	}
	button {
		font: inherit;
		font-weight: 600;
		padding: 9px 14px;
		border: 0;
		border-radius: 8px;
		background: var(--ink);
		color: var(--on-ink);
		cursor: pointer;
	}
	.error {
		margin: 8px 0 0;
		padding: 8px 10px;
		border-left: 3px solid #dc3c3d;
		background: color-mix(in srgb, #dc3c3d 12%, var(--panel));
		font-size: 13px;
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
