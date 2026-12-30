import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReviewJudgment } from "@geo-db/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JudgmentArchive } from "../../src/review/archive.js";

const reads = vi.hoisted(() => ({ throwNull: false, linkFails: false }));
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	return {
		...fs,
		readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
			if (reads.throwNull) throw null;
			return fs.readFileSync(...args);
		},
		linkSync: (...args: Parameters<typeof fs.linkSync>) => {
			if (reads.linkFails)
				throw Object.assign(new Error("EPERM: links not supported"), {
					code: "EPERM",
				});
			return fs.linkSync(...args);
		},
	};
});

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "review-archive-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const judgment: ReviewJudgment = {
	provider: "openai",
	model: "gpt-test",
	returnedModel: "gpt-test-2026-09-01",
	inputSha256: "a".repeat(64),
	evidenceSha256: "b".repeat(64),
	usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
	evidenceIds: ["e1"],
	promptVersion: "place-review-1",
	schemaVersion: "1",
	policyVersion: "place-policy-1",
	outcome: "same_place",
	reason: "Synthetic judgment",
	reviewedAt: "2026-10-03T00:00:00.000Z",
};
const request = {
	provider: "openai",
	model: "gpt-test",
	inputSha256: "a".repeat(64),
};

describe("judgment archive", () => {
	it("stores a judgment privately under its request and reads it back", () => {
		const directory = join(root, "archive");
		const archive = new JudgmentArchive(directory);
		expect(archive.read(request)).toBeUndefined();
		archive.write(judgment);
		expect(statSync(directory).mode & 0o777).toBe(0o700);
		const [file] = readdirSync(directory);
		expect(file).toMatch(/^[a-f0-9]{64}\.json$/);
		expect(statSync(join(directory, file)).mode & 0o777).toBe(0o600);
		expect(new JudgmentArchive(directory).read(request)).toEqual(judgment);
		for (const other of [
			{ ...request, provider: "grok" },
			{ ...request, model: "gpt-other" },
			{ ...request, inputSha256: "c".repeat(64) },
		])
			expect(archive.read(other)).toBeUndefined();
	});

	it("keeps the first answer archived for a request, and returns it to later writers", () => {
		const archive = new JudgmentArchive(root);
		expect(archive.write(judgment)).toEqual(judgment);
		const later = { ...judgment, reason: "A later answer" };
		expect(new JudgmentArchive(root).write(later)).toEqual(judgment);
		expect(readdirSync(root)).toHaveLength(1);
		expect(archive.read(request)?.reason).toBe("Synthetic judgment");
	});

	it("leaves no partial file when the answer cannot be linked into place", () => {
		reads.linkFails = true;
		try {
			expect(() => new JudgmentArchive(root).write(judgment)).toThrow("EPERM");
		} finally {
			reads.linkFails = false;
		}
		expect(readdirSync(root)).toEqual([]);
	});

	it("checks that the archive can be created before any paid call", () => {
		const file = join(root, "not-a-directory");
		writeFileSync(file, "");
		expect(() => new JudgmentArchive(file).prepare()).toThrow();
		const directory = join(root, "nested", "archive");
		new JudgmentArchive(directory).prepare();
		expect(statSync(directory).isDirectory()).toBe(true);
	});

	it("refuses an archived file that answers another request or is damaged", () => {
		const archive = new JudgmentArchive(root);
		archive.write(judgment);
		const [file] = readdirSync(root);
		for (const other of [
			{ provider: "grok" },
			{ model: "gpt-other" },
			{ inputSha256: "c".repeat(64) },
		]) {
			writeFileSync(
				join(root, file),
				JSON.stringify({ ...judgment, ...other }),
			);
			expect(() => archive.read(request)).toThrow(
				"answers a different request",
			);
		}
		writeFileSync(
			join(root, file),
			JSON.stringify({ ...judgment, outcome: "yes" }),
		);
		expect(() => archive.read(request)).toThrow();
		writeFileSync(join(root, file), "{");
		expect(() => archive.read(request)).toThrow();
		rmSync(join(root, file));
		mkdirSync(join(root, file));
		expect(() => archive.read(request)).toThrow("EISDIR");
	});

	it("rethrows a read failure that is not an error object", () => {
		reads.throwNull = true;
		let thrown: unknown = "nothing thrown";
		try {
			new JudgmentArchive(root).read(request);
		} catch (error) {
			thrown = error;
		} finally {
			reads.throwNull = false;
		}
		expect(thrown).toBeNull();
	});
});
