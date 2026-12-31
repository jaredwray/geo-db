import { landRows } from "./land.js";

/**
 * A globe that turns with CSS only. `client.ts` lets a visitor turn it by hand.
 *
 * The globe is a set of flat facets in a CSS 3D scene. A browser paints each facet one time.
 * Then the compositor turns the scene, thus the animation does no layout and no paint.
 * An arc is flat because its plane goes through the center of the globe.
 *
 * The lengths in the markup and the styles are a part of `--r`, the radius of the globe.
 */
const turnSeconds = 80;
/** The longitude at the center of the globe before the first turn. */
const startLongitude = -38;
const firstLatitude = 81;
const latitudeStep = 1.8;
const columns = 200;
const facetDegrees = 15;
/** The width of a facet has a margin, because the edge of a facet near a pole is not straight. */
const facetWidth = 0.32;
/** The number of dots that go around the equator. */
const equatorDots = 200;

type Place = readonly [latitude: number, longitude: number];
type Vector = readonly [x: number, y: number, z: number];

/** Examples only. They do not show data from a release. */
const places = {
	sanFrancisco: [37.8, -122.4],
	newYork: [40.7, -74],
	saoPaulo: [-23.6, -46.6],
	london: [51.5, -0.1],
	lagos: [6.5, 3.4],
	johannesburg: [-26.2, 28],
	mumbai: [19.1, 72.9],
	singapore: [1.4, 103.8],
	tokyo: [35.7, 139.7],
	sydney: [-33.9, 151.2],
} satisfies Record<string, Place>;

const arcs: readonly (readonly [Place, Place])[] = [
	[places.sanFrancisco, places.newYork],
	[places.newYork, places.london],
	[places.newYork, places.saoPaulo],
	[places.london, places.lagos],
	[places.london, places.mumbai],
	[places.saoPaulo, places.johannesburg],
	[places.mumbai, places.tokyo],
	[places.singapore, places.sydney],
	[places.tokyo, places.sanFrancisco],
];

const radians = (degrees: number) => (degrees * Math.PI) / 180;
const degrees = (angle: number) => (angle * 180) / Math.PI;
const short = (value: number, digits: number) => String(+value.toFixed(digits));

const vector = ([latitude, longitude]: Place): Vector => [
	Math.cos(radians(latitude)) * Math.sin(radians(longitude)),
	Math.sin(radians(latitude)),
	Math.cos(radians(latitude)) * Math.cos(radians(longitude)),
];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a: Vector, by: number): Vector => [
	a[0] * by,
	a[1] * by,
	a[2] * by,
];
const unit = (a: Vector) => scale(a, 1 / Math.hypot(...a));

function isLand(row: string, longitude: number) {
	const column = Math.round(((longitude + 180) / 360) * columns) % columns;
	const bits = Number.parseInt(row.charAt(Math.floor(column / 4)), 16);
	return ((bits >> (3 - (column % 4))) & 1) === 1;
}

/** Each facet that has land, with its center and its dots. */
function landFacets() {
	const facets = new Map<string, { center: Place; path: string }>();
	landRows.forEach((row, index) => {
		const latitude = firstLatitude - index * latitudeStep;
		const band = (Math.floor(latitude / facetDegrees) + 0.5) * facetDegrees;
		// The edge of the band that is near the equator is the widest part.
		const widest = Math.abs(band) - facetDegrees / 2;
		const bandFacets = Math.ceil(
			(360 / facetDegrees) * Math.cos(radians(widest)),
		);
		const dots = Math.round(equatorDots * Math.cos(radians(latitude)));
		for (let position = 0; position < dots; position++) {
			const longitude = (position / dots) * 360 - 180;
			if (!isLand(row, longitude)) continue;
			const facet = Math.floor((position / dots) * bandFacets);
			const center: Place = [band, ((facet + 0.5) / bandFacets) * 360 - 180];
			const key = center.join();
			const value = facets.get(key) ?? { center, path: "" };
			facets.set(key, value);
			// Project the dot from the center of the globe onto the facet.
			const point = vector([latitude, longitude]);
			const depth = dot(point, vector(center));
			const east = dot(point, vector([0, center[1] + 90]));
			const north = dot(point, vector([band + 90, center[1]]));
			value.path += `M${short((east / depth) * 1000, 0)} ${short((-north / depth) * 1000, 0)}h0`;
		}
	});
	return [...facets.values()];
}

/** An arc is a part of a circle. A dash can thus turn around the center of that circle. */
function arcGeometry(from: Place, to: Place) {
	const [a, b] = [vector(from), vector(to)];
	const angle = Math.acos(dot(a, b));
	const up = unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
	const along = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
	const half = Math.sin(angle / 2);
	const height = 1 + angle * 0.13 - Math.cos(angle / 2);
	const circle = (half ** 2 + height ** 2) / (2 * height);
	return {
		half,
		height,
		circle,
		sweep: degrees(Math.asin(half / circle)),
		base: Math.cos(angle / 2),
		along,
		up,
		longitude: degrees(Math.atan2(up[0], up[2])),
	};
}

export function renderGlobe() {
	const half = (facetWidth / 2) * 1000;
	const box = `${-half} ${-half} ${half * 2} ${half * 2}`;
	const land = landFacets()
		.map(({ path }) => `<svg viewBox="${box}"><path d="${path}"/></svg>`)
		.join("");
	const lines = arcs
		.map(([from, to], index) => {
			const { half, height, circle } = arcGeometry(from, to);
			const [x, y, r] = [half, height, circle].map((value) =>
				short(value * 1000, 0),
			);
			return `<span class="tone-${(index % 3) + 1}"><svg viewBox="0 0 ${short(half * 2000, 0)} ${y}"><path d="M0 ${y}A${r} ${r} 0 0 1 ${+(x as string) * 2} ${y}"/></svg><i></i></span>`;
		})
		.join("");
	const markers = "<b></b>".repeat(Object.keys(places).length);
	// Each group has its own scene. In one scene, the planes of the arcs cut the other parts.
	const scene = (name: string, content: string) =>
		`<div class="globe-scene"><div class="globe-turn globe-${name}">${content}</div></div>`;
	return `<div class="globe" aria-hidden="true"><div class="globe-air"></div><div class="globe-body"></div>${scene("land", land)}<div class="globe-shade"></div>${scene("arcs", lines)}${scene("places", markers)}</div>`;
}

export function globeStyle() {
	const length = (value: number) => `calc(var(--r)*${short(value, 4)})`;
	const rules = [
		`.globe-scene,.globe-turn{position:absolute;left:50%;top:50%;width:0;height:0;transform-style:preserve-3d}`,
		`.globe-scene{transform:rotateZ(12deg) rotateX(calc(-16deg + var(--tilt,0deg)))}`,
		`.globe-turn{transform:rotateY(${-startLongitude}deg);animation:globe-turn ${turnSeconds}s linear infinite}`,
		`@keyframes globe-turn{to{transform:rotateY(${360 - startLongitude}deg)}}`,
		`.globe-turn>*{position:absolute;backface-visibility:hidden}`,
		`.globe-land svg{width:${length(facetWidth)};height:${length(facetWidth)};margin:${length(-facetWidth / 2)};transform:rotateY(var(--y)) rotateX(var(--x)) translateZ(${length(0.985)})}`,
		`.globe-places b{transform:rotateY(var(--y)) rotateX(var(--x)) translateZ(${length(1)})}`,
		`.globe-arcs span{backface-visibility:visible;transform-origin:0 0;animation:globe-arc ${turnSeconds}s linear infinite}`,
		`.globe-arcs i{position:absolute;left:50%;top:0;animation:globe-dash 3.6s ease-in-out infinite}`,
		`@keyframes globe-arc{0%,14%{opacity:1}24%,76%{opacity:0}86%,to{opacity:1}}`,
		`@keyframes globe-dash{0%{transform:rotate(calc(var(--s)*-1));opacity:0}12%,60%{opacity:1}72%,to{transform:rotate(var(--s));opacity:0}}`,
	];
	const angles = ([latitude, longitude]: Place) =>
		`--x:${short(latitude, 2)}deg;--y:${short(longitude, 2)}deg`;
	landFacets().forEach(({ center }, index) => {
		rules.push(`.globe-land svg:nth-child(${index + 1}){${angles(center)}}`);
	});
	arcs.forEach(([from, to], index) => {
		const arc = arcGeometry(from, to);
		const { along, up } = arc;
		const normal: Vector = [
			along[1] * up[2] - along[2] * up[1],
			along[2] * up[0] - along[0] * up[2],
			along[0] * up[1] - along[1] * up[0],
		];
		// The y axis of CSS goes down.
		const matrix = [
			[along[0], -along[1], along[2], 0],
			[-up[0], up[1], -up[2], 0],
			[normal[0], -normal[1], normal[2], 0],
			[0, 0, 0, 1],
		].flatMap((column) => column.map((value) => short(value, 4)));
		const start = (((arc.longitude - startLongitude) % 360) + 360) % 360;
		rules.push(
			`.globe-arcs span:nth-child(${index + 1}){--s:${short(arc.sweep, 2)}deg;width:${length(arc.half * 2)};height:${length(arc.height)};transform:matrix3d(${matrix}) translate(${length(-arc.half)},${length(-arc.base - arc.height)});animation-delay:-${short((start / 360) * turnSeconds, 2)}s}`,
			`.globe-arcs span:nth-child(${index + 1}) i{transform-origin:50% ${length(arc.circle)};animation-delay:-${short((index * 1.7) % 3.6, 2)}s}`,
		);
	});
	Object.values(places).forEach((place, index) => {
		rules.push(`.globe-places b:nth-child(${index + 1}){${angles(place)}}`);
	});
	return `${rules.join("\n")}\n`;
}
