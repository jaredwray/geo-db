import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	reviewRunConfigSchema,
	runPlaceReview,
} from "../../src/review/command.js";
import { answering, grok, openai, packet, samePlace } from "./fixtures.js";

let root: string;
let config: Record<string, unknown>;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "review-command-"));
	config = {
		schemaVersion: "1",
		archive: join(root, "archive"),
		spendCeilingUsd: 5,
		reviewers: [openai, grok],
	};
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

const keys = { OPENAI_API_KEY: "openai-key", XAI_API_KEY: "xai-key" };
const lines = (...values: unknown[]) =>
	values.map((value) => `${JSON.stringify(value)}\n`).join("");

describe("review command", () => {
	it("reviews each packet, writes one private result per line and reports the run", async () => {
		const output = join(root, "results.jsonl");
		const models: string[] = [];
		const summary = await runPlaceReview({
			config,
			packets: `${lines(packet)}\n${lines({
				...packet,
				id: "packet-2",
				candidate: { ...packet.candidate, name: "Köln" },
			})}`,
			output,
			replay: false,
			env: keys,
			models: (reviewer) => {
				models.push(reviewer.model);
				return answering(samePlace);
			},
		});
		expect(models).toEqual(["gpt-test", "grok-test"]);
		expect(summary).toMatchObject({
			packets: 2,
			replay: false,
			treatments: { equivalence_candidate: 2 },
			spendCeilingUsd: 5,
		});
		const results = readFileSync(output, "utf8")
			.trimEnd()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(results.map((result) => result.packetId)).toEqual([
			"packet-1",
			"packet-2",
		]);
		expect(statSync(output).mode & 0o777).toBe(0o600);
		expect(readdirSync(join(root, "archive"))).toHaveLength(4);
	});

	it("replays the archive without keys or calls", async () => {
		vi.stubEnv("OPENAI_API_KEY", "");
		vi.stubEnv("XAI_API_KEY", "");
		const summary = await runPlaceReview({
			config,
			packets: lines(packet),
			output: join(root, "replay.jsonl"),
			replay: true,
		});
		// A replay only reads, so it creates no archive.
		expect(existsSync(join(root, "archive"))).toBe(false);
		expect(summary).toMatchObject({
			replay: true,
			treatments: { incomplete: 1 },
			reviewers: {
				openai: { pending: { not_archived: 1 } },
				grok: { pending: { not_archived: 1 } },
			},
		});
	});

	it.each([
		["OPENAI_API_KEY", { XAI_API_KEY: "xai-key" }],
		["XAI_API_KEY", { OPENAI_API_KEY: "openai-key" }],
	])("needs %s to call the providers", async (key, env) => {
		await expect(
			runPlaceReview({
				config,
				packets: lines(packet),
				output: join(root, "results.jsonl"),
				replay: false,
				env,
			}),
		).rejects.toThrow(`Set ${key} to call`);
	});

	it("refuses an archive it cannot write, before any call", async () => {
		const file = join(root, "archive-file");
		writeFileSync(file, "");
		await expect(
			runPlaceReview({
				config: { ...config, archive: file },
				packets: lines(packet),
				output: join(root, "results.jsonl"),
				replay: false,
				env: keys,
				models: () => {
					throw new Error("no reviewer should be created");
				},
			}),
		).rejects.toThrow(/EEXIST|ENOTDIR/);
	});

	it("refuses to overwrite earlier results, before any call", async () => {
		const output = join(root, "results.jsonl");
		writeFileSync(output, "earlier\n");
		await expect(
			runPlaceReview({
				config,
				packets: lines(packet),
				output,
				replay: false,
				env: keys,
				models: () => {
					throw new Error("no reviewer should be created");
				},
			}),
		).rejects.toThrow("already exists; choose a new output file");
		expect(readFileSync(output, "utf8")).toBe("earlier\n");
	});

	it.each([
		[
			"a line that is not JSON",
			`${lines(packet)}{\n`,
			"Line 2 of the packets is not JSON",
		],
		[
			"an invalid packet",
			lines({ ...packet, evidence: [] }),
			"Line 1 of the packets is not a valid packet",
		],
		[
			"a repeated packet ID",
			lines(packet, packet),
			"Packet IDs must be unique",
		],
	])("rejects %s before any call", async (_, packets, message) => {
		await expect(
			runPlaceReview({
				config,
				packets,
				output: join(root, "results.jsonl"),
				replay: false,
				env: keys,
				models: () => {
					throw new Error("no reviewer should be created");
				},
			}),
		).rejects.toThrow(message);
	});
});

describe("review configuration", () => {
	it("requires the models, prices and spend ceiling, and defaults the rest", () => {
		expect(reviewRunConfigSchema.parse(config)).toEqual({
			...config,
			concurrency: 2,
			timeoutMs: 60_000,
			maxOutputTokens: 2000,
			maxRetries: 2,
		});
	});

	it.each([
		["no spend ceiling", { spendCeilingUsd: undefined }],
		["a zero spend ceiling", { spendCeilingUsd: 0 }],
		["one reviewer", { reviewers: [openai] }],
		[
			"two OpenAI reviewers",
			{ reviewers: [openai, { ...grok, provider: "openai" }] },
		],
		[
			"a reviewer without a model",
			{ reviewers: [{ ...openai, model: " " }, grok] },
		],
		[
			"a reviewer without a price",
			{ reviewers: [openai, { ...grok, outputUsdPerMillionTokens: 0 }] },
		],
		[
			"another provider",
			{ reviewers: [openai, { ...grok, provider: "gemini" }] },
		],
		["an unknown setting", { temperature: 0 }],
	])("rejects %s", (_, change) => {
		expect(
			reviewRunConfigSchema.safeParse({ ...config, ...change }).success,
		).toBe(false);
	});
});
