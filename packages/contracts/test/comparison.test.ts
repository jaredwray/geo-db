import { expect, it } from "vitest";
import published from "../../geo-db-site/results/comparison.json";
import { comparisonSchema } from "../src/index";

const change = (edit: (value: typeof published) => void) => {
	const value = structuredClone(published);
	edit(value);
	return comparisonSchema.safeParse(value).success;
};

it("accepts the published comparison", () => {
	expect(comparisonSchema.parse(published)).toEqual(published);
});
it.each<[string, (value: typeof published) => void]>([
	[
		"more correct results than addresses",
		({ databases: [{ segments }] }) => {
			segments[0].metrics.country.correct = segments[0].samples + 1;
		},
	],
	["a list that does not start with Geo DB", (v) => v.databases.reverse()],
	["the same database two times", (v) => v.databases.push(v.databases[1])],
	["one database only", (v) => v.databases.splice(1)],
	[
		"a database with different addresses",
		({ databases: [{ segments }] }) => {
			segments[0].samples += 1;
		},
	],
	[
		"a database without one group",
		({ databases: [{ segments }] }) => segments.pop(),
	],
	[
		"a private address",
		(v) => Object.assign(v.databases[0].segments[0], { ip: "192.0.2.1" }),
	],
])("refuses %s", (_, edit) => {
	expect(change(edit)).toBe(false);
});
