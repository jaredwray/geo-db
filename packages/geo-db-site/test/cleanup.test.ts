import { readdirSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { buildSite } from "../src/build.js";
import { checkedAt, empty, fixtures, pointer, stubRender } from "./fixtures.js";

const failures = vi.hoisted(() => ({ match: "" }));
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	return {
		...fs,
		rmSync: (...args: Parameters<typeof fs.rmSync>) => {
			if (failures.match && String(args[0]).includes(failures.match))
				throw new Error("Synthetic removal failure");
			return fs.rmSync(...args);
		},
	};
});
const data = fixtures();
afterEach(() => {
	failures.match = "";
});
it.each(["/content", "/templates", ".metadata-"])(
	"does not install a snapshot after %s cleanup fails",
	async (match) => {
		failures.match = match;
		await expect(
			buildSite(data.config, data.directory, checkedAt, {
				reader: data.current.store,
				discover: async () => pointer(data.current),
				render: stubRender,
			}),
		).rejects.toThrow(/removal|cleanup/);
		expect(readdirSync(data.directory)).toEqual([]);
	},
);
it("preserves rendering and outer cleanup errors without publishing", async () => {
	failures.match = ".site-";
	const operation = buildSite(empty, data.directory, checkedAt, {
		render: async () => {
			throw new Error("Render failure");
		},
	});
	await expect(operation).rejects.toMatchObject({
		errors: [
			expect.objectContaining({ message: "Render failure" }),
			expect.objectContaining({ message: "Synthetic removal failure" }),
		],
	});
	expect(
		readdirSync(data.directory).every((name) => name.startsWith(".site-")),
	).toBe(true);
});
