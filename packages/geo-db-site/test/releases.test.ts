import { readdirSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { commit } from "../../geoip-db/test/publish/fixture.js";
import { selectReleases } from "../src/releases.js";
import { checkedAt, empty, fixtures, pointer } from "./fixtures.js";

const data = fixtures();
const select = (
	config = data.config,
	discover = vi.fn().mockResolvedValue(pointer(data.current)),
) =>
	selectReleases(
		config,
		data.current.store,
		data.directory,
		checkedAt,
		discover,
	);
it("verifies latest and the retained archive without transferring database files", async () => {
	const get = vi.spyOn(data.current.store, "get");
	const result = await select();
	expect(result.state).toBe("latest");
	expect(result.current?.pin).toEqual(commit(data.current));
	expect(result.reports.map((row) => row.manifest.releaseId)).toEqual([
		data.current.manifest.releaseId,
		data.prior.manifest.releaseId,
	]);
	expect(result.publishedAt).toBe(pointer(data.current).publishedAt);
	for (const artifact of Object.values(data.current.manifest.artifacts))
		expect(get).not.toHaveBeenCalledWith(artifact.objectKey);
	expect(readdirSync(data.directory)).toEqual([]);
});
it("accepts a deliberate rollback without reordering current by release age", async () => {
	const latest = {
		...pointer(data.prior),
		action: "rollback" as const,
		previousReleaseId: data.current.manifest.releaseId,
		reason: "Reviewed rollback",
	};
	const result = await select(
		{ ...data.config, archive: [commit(data.current)] },
		vi.fn().mockResolvedValue(latest),
	);
	expect(result.current?.pin.releaseId).toBe(data.prior.manifest.releaseId);
	expect(result.reports[0].pin.releaseId).toBe(data.current.manifest.releaseId);
});
it.each([
	"unavailable",
	"missing-manifest",
	"corrupt-manifest",
	"order",
	"future",
	"before-validation",
	"conflict",
])(
	"uses only a reverified fallback after %s latest discovery",
	async (kind) => {
		const latest = pointer(data.current);
		const discover = vi.fn().mockResolvedValue(latest);
		if (kind === "unavailable")
			discover.mockRejectedValue(new Error("offline"));
		if (kind === "missing-manifest")
			data.current.store.objects.delete(latest.manifestKey);
		if (kind === "corrupt-manifest")
			data.current.store.set(latest.manifestKey, "{}");
		if (kind === "order") latest.order = { ...latest.order, runAttempt: "99" };
		if (kind === "future") latest.publishedAt = "2026-09-23T00:00:00Z";
		if (kind === "before-validation")
			latest.publishedAt = "2026-09-19T00:00:00Z";
		if (kind === "conflict")
			Object.assign(latest, {
				...pointer(data.prior),
				manifestSha256: "0".repeat(64),
			});
		const result = await select(data.config, discover);
		expect(result.state).toBe("fallback");
		expect(result.current?.pin).toEqual(data.config.fallback);
		expect(result.publishedAt).toBeNull();
		expect(result.reports).toHaveLength(1);
		expect(readdirSync(data.directory)).toEqual([]);
	},
);
it("aborts when neither latest nor fallback verifies", async () => {
	const discover = vi.fn().mockRejectedValue(new Error("offline"));
	await expect(
		select({ ...data.config, fallback: null }, discover),
	).rejects.toThrow("no fallback");
	data.current.store.objects.delete(
		`releases/${data.prior.manifest.releaseId}/manifest.json`,
	);
	await expect(
		select({ ...data.config, archive: [] }, discover),
	).rejects.toThrow("missing");
});
it("requires every explicit archive pin even when latest is available", async () => {
	data.current.store.objects.delete(
		`releases/${data.prior.manifest.releaseId}/manifest.json`,
	);
	const discover = vi.fn().mockResolvedValue(pointer(data.current));
	await expect(select(data.config, discover)).rejects.toThrow("missing");
	expect(discover).not.toHaveBeenCalled();
});
it("does not turn cleanup failures into a successful fallback", async () => {
	const error = new AggregateError(
		[new Error("cleanup denied")],
		"cleanup failed",
	);
	await expect(
		select(data.config, vi.fn().mockRejectedValue(error)),
	).rejects.toBe(error);
});
it("supports empty, archive-only and pinned builds without discovery", async () => {
	const discover = vi.fn();
	await expect(select(empty, discover)).resolves.toMatchObject({
		state: "empty",
		current: null,
		reports: [],
	});
	await expect(
		select({ ...data.config, discoverLatest: false, fallback: null }, discover),
	).resolves.toMatchObject({ state: "archive", current: null });
	await expect(
		select({ ...data.config, discoverLatest: false, archive: [] }, discover),
	).resolves.toMatchObject({
		state: "pinned",
		current: { pin: data.config.fallback },
	});
	expect(discover).not.toHaveBeenCalled();
});
it("validates the check timestamp before accessing metadata", async () => {
	const get = vi.spyOn(data.current.store, "get");
	await expect(
		selectReleases(data.config, data.current.store, data.directory, "bad"),
	).rejects.toThrow();
	expect(get).not.toHaveBeenCalled();
});
it("verifies and keeps every release the published site lists", async () => {
	const discover = vi.fn().mockResolvedValue(pointer(data.current));
	const result = await selectReleases(
		{
			...data.config,
			publishedSite: "https://geo-db.org/",
			archive: [],
			fallback: null,
		},
		data.current.store,
		data.directory,
		checkedAt,
		discover,
		[commit(data.prior)],
	);
	expect(result.state).toBe("latest");
	expect(result.reports.map((row) => row.pin)).toEqual([
		commit(data.current),
		commit(data.prior),
	]);
	expect(readdirSync(data.directory)).toEqual([]);
});
it("fails, keeping the published site, when a published release no longer verifies", async () => {
	const discover = vi.fn().mockResolvedValue(pointer(data.current));
	const config = {
		...data.config,
		publishedSite: "https://geo-db.org/",
		fallback: null,
	};
	const keep = (kept: Parameters<typeof selectReleases>[5]) =>
		selectReleases(
			config,
			data.current.store,
			data.directory,
			checkedAt,
			discover,
			kept,
		);
	await expect(
		keep([{ ...commit(data.prior), manifestSha256: "0".repeat(64) }]),
	).rejects.toThrow("Release pin conflicts with the verified archive");
	data.current.store.objects.delete(
		`releases/${data.prior.manifest.releaseId}/manifest.json`,
	);
	await expect(keep([commit(data.prior)])).rejects.toThrow("missing");
	expect(discover).not.toHaveBeenCalled();
});
it("requires a download origin to verify the published site's releases", async () => {
	const get = vi.spyOn(data.current.store, "get");
	await expect(
		selectReleases(
			{ ...empty, publishedSite: "https://geo-db.org/" },
			data.current.store,
			data.directory,
			checkedAt,
			vi.fn(),
			[commit(data.prior)],
		),
	).rejects.toThrow(
		"The published site lists releases, so a download origin is required to verify them",
	);
	expect(get).not.toHaveBeenCalled();
	await expect(
		selectReleases(
			{ ...empty, publishedSite: "https://geo-db.org/" },
			data.current.store,
			data.directory,
			checkedAt,
			vi.fn(),
			[],
		),
	).resolves.toMatchObject({ state: "empty", reports: [] });
});
it("keeps the published site rather than fall back when latest cannot be verified", async () => {
	const discover = vi.fn().mockRejectedValue(new Error("offline"));
	const error = await select(
		{ ...data.config, publishedSite: "https://geo-db.org/", fallback: null },
		discover,
	).catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(Error);
	expect((error as Error).message).toBe(
		"Latest release could not be verified, so the published site is kept as it is",
	);
	expect((error as Error).cause).toEqual(new Error("offline"));
	expect(readdirSync(data.directory)).toEqual([]);
});
