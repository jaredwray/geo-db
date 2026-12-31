import { expect, it } from "vitest";
import { globeStyle, renderGlobe } from "../src/globe.js";

const markup = renderGlobe();
const style = globeStyle();
const count = (text: string, pattern: RegExp) =>
	[...text.matchAll(pattern)].length;
/** The markup and the style sheet are different files. The order of the parts connects them. */
const rules = (selector: string) =>
	count(style, new RegExp(`\\.${selector}:nth-child\\(\\d+\\)\\{`, "g"));
const group = (name: string) =>
	markup.split(`globe-${name}">`)[1]?.split("</div>")[0] as string;

it("gives a position to each part of the globe", () => {
	const facets = count(group("land"), /<svg/g);
	expect(facets).toBeGreaterThan(80);
	expect(rules("globe-land svg")).toBe(facets);
	expect(rules("globe-arcs span")).toBe(count(group("arcs"), /<span/g));
	expect(rules("globe-places b")).toBe(count(group("places"), /<b>/g));
	expect(markup + style).not.toMatch(/NaN|undefined|Infinity/);
});

it("keeps each dot in the box of its facet, thus no dot is cut", () => {
	const [, edge] = markup.match(/viewBox="-(\d+) /) as RegExpMatchArray;
	const positions = [...group("land").matchAll(/M(-?\d+) (-?\d+)h0/g)].flatMap(
		([, x, y]) => [Math.abs(Number(x)), Math.abs(Number(y))],
	);
	expect(positions.length).toBeGreaterThan(4000);
	expect(Math.max(...positions)).toBeLessThan(Number(edge));
});

it("puts the ends of each arc on the surface of the globe", () => {
	const arcs = [
		...style.matchAll(
			/width:calc\(var\(--r\)\*([\d.]+)\);height:calc\(var\(--r\)\*([\d.]+)\);transform:matrix3d\(([^)]+)\) translate\(calc\(var\(--r\)\*(-[\d.]+)\),calc\(var\(--r\)\*(-[\d.]+)\)\)/g,
		),
	];
	expect(arcs.length).toBe(rules("globe-arcs span"));
	for (const [, width, height, matrix, left, top] of arcs) {
		const m = (matrix as string).split(",").map(Number) as number[];
		const y = Number(top) + Number(height);
		for (const x of [Number(left), Number(left) + Number(width)])
			expect(
				Math.hypot(
					...[0, 1, 2].map(
						(axis) => (m[axis] as number) * x + (m[axis + 4] as number) * y,
					),
				),
			).toBeCloseTo(1, 2);
	}
});

it("needs no script and no inline style, because the content policy refuses them", () => {
	expect(markup).not.toMatch(/<script|<style| style=| on\w+=/);
});
