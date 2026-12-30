import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JudgmentArchive } from "../../src/review/archive.js";
import {
	createReviewer,
	type ReviewerConfig,
} from "../../src/review/reviewer.js";
import {
	reviewPackets,
	SpendCeiling,
	summarize,
} from "../../src/review/run.js";
import {
	answering,
	apiError,
	failing,
	grok,
	openai,
	packet,
	samePlace,
	settings,
	usage,
} from "./fixtures.js";

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "review-run-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const packets = ["packet-1", "packet-2", "packet-3"].map((id, i) => ({
	...packet,
	id,
	candidate: { ...packet.candidate, name: `Koeln ${i}` },
}));
const reviewersOf = (
	first: MockLanguageModelV4,
	second: MockLanguageModelV4,
	configs: [ReviewerConfig, ReviewerConfig] = [openai, grok],
) => [
	createReviewer(configs[0], settings, first),
	createReviewer(configs[1], settings, second),
];
const run = (
	reviewers: ReturnType<typeof reviewersOf>,
	ceiling: SpendCeiling | null = new SpendCeiling(10),
	concurrency = 2,
) =>
	reviewPackets(packets, {
		reviewers,
		archive: new JudgmentArchive(root),
		ceiling,
		concurrency,
	});

describe("review run", () => {
	it("decides every packet from both reviewers and archives the answers", async () => {
		const first = answering(samePlace);
		const second = answering({ ...samePlace, relationship: "same_metro" });
		const ceiling = new SpendCeiling(10);
		const results = await run(reviewersOf(first, second), ceiling);
		expect(results.map((result) => result.packetId)).toEqual([
			"packet-1",
			"packet-2",
			"packet-3",
		]);
		expect(results[0]).toMatchObject({
			policyVersion: "place-policy-1",
			treatment: "review",
			reviews: [
				{ provider: "openai", judgment: { outcome: "same_place" } },
				{ provider: "grok", judgment: { outcome: "same_metro" } },
			],
		});
		expect(readdirSync(root)).toHaveLength(6);
		// 3 × (1000 × $2 + 100 × $8) + 3 × (1000 × $3 + 100 × $15) per million
		expect(ceiling.spentUsd).toBeCloseTo(0.0219, 10);
		expect(summarize(results, ceiling)).toEqual({
			packets: 3,
			policyVersion: "place-policy-1",
			replay: false,
			treatments: { review: 3 },
			reviewers: {
				openai: { outcomes: { same_place: 3 }, pending: {}, archived: 0 },
				grok: { outcomes: { same_metro: 3 }, pending: {}, archived: 0 },
			},
			spentUsd: ceiling.spentUsd,
			spendCeilingUsd: 10,
		});
	});

	it("resumes from the archive without paying again, and replays it without calls", async () => {
		await run(reviewersOf(answering(samePlace), answering(samePlace)));
		const first = answering(samePlace);
		const second = answering(samePlace);
		const ceiling = new SpendCeiling(10);
		const resumed = await run(reviewersOf(first, second), ceiling);
		expect(first.doGenerateCalls).toHaveLength(0);
		expect(second.doGenerateCalls).toHaveLength(0);
		expect(ceiling.spentUsd).toBe(0);
		expect(
			resumed.every((result) => result.treatment === "equivalence_candidate"),
		).toBe(true);
		expect(resumed[0].reviews[0]).toMatchObject({ archived: true });
		const replayed = await run(
			reviewersOf(
				failing(new Error("no calls")),
				failing(new Error("no calls")),
			),
			null,
		);
		expect(replayed).toEqual(resumed);
		expect(summarize(replayed, null)).toMatchObject({
			replay: true,
			treatments: { equivalence_candidate: 3 },
			reviewers: { openai: { archived: 3 } },
			spentUsd: 0,
			spendCeilingUsd: null,
		});
	});

	it("gives every packet that asks the same question the first archived answer", async () => {
		let calls = 0;
		const varying = () =>
			new MockLanguageModelV4({
				doGenerate: async () => ({
					content: [
						{
							type: "text",
							text: JSON.stringify({
								...samePlace,
								reason: `Answer ${++calls}`,
							}),
						},
					],
					finishReason: { unified: "stop", raw: undefined },
					usage: usage(),
					warnings: [],
				}),
			});
		const same = [packet, { ...packet, id: "packet-2" }];
		const results = await reviewPackets(same, {
			reviewers: reviewersOf(varying(), varying()),
			archive: new JudgmentArchive(root),
			ceiling: new SpendCeiling(10),
			concurrency: 2,
		});
		expect(calls).toBe(4);
		expect(results[1].reviews).toEqual(results[0].reviews);
		const replayed = await reviewPackets(same, {
			reviewers: reviewersOf(varying(), varying()),
			archive: new JudgmentArchive(root),
			ceiling: null,
			concurrency: 2,
		});
		expect(
			replayed.map((result) => result.reviews.map((review) => review.judgment)),
		).toEqual(
			results.map((result) => result.reviews.map((review) => review.judgment)),
		);
	});

	it("leaves a replay pending where nothing was archived", async () => {
		const first = answering(samePlace);
		const results = await run(reviewersOf(first, answering(samePlace)), null);
		expect(first.doGenerateCalls).toHaveLength(0);
		expect(results[0]).toMatchObject({
			treatment: "incomplete",
			reviews: [
				{ provider: "openai", pending: "not_archived" },
				{ provider: "grok", pending: "not_archived" },
			],
		});
	});

	it("starts no call whose highest charge would pass the spend ceiling", async () => {
		const first = answering(samePlace);
		const second = answering(samePlace);
		const reviewers = reviewersOf(first, second);
		const ceiling = new SpendCeiling(
			reviewers[0].request(packets[0]).maxCostUsd / 2,
		);
		const results = await run(reviewers, ceiling);
		expect(first.doGenerateCalls).toHaveLength(0);
		expect(second.doGenerateCalls).toHaveLength(0);
		expect(ceiling.spentUsd).toBe(0);
		expect(results[0].reviews).toEqual([
			{ provider: "openai", pending: "over_budget" },
			{ provider: "grok", pending: "over_budget" },
		]);
	});

	it("counts the calls in flight against the ceiling, then only what they cost", async () => {
		const first = answering(samePlace);
		const second = answering(samePlace);
		const reviewers = reviewersOf(first, second);
		const [openaiMax, grokMax] = reviewers.map(
			(reviewer) => reviewer.request(packets[0]).maxCostUsd,
		);
		// OpenAI's reservation fits on its own; Grok's never fits beside it.
		const ceiling = new SpendCeiling(openaiMax + grokMax / 2);
		const results = await run(reviewers, ceiling, 1);
		expect(first.doGenerateCalls).toHaveLength(3);
		expect(second.doGenerateCalls).toHaveLength(0);
		expect(ceiling.spentUsd).toBeCloseTo(3 * 0.0028, 12);
		expect(summarize(results, ceiling).reviewers.grok.pending).toEqual({
			over_budget: 3,
		});
	});

	it("leaves an outage pending and retries failures on the next run", async () => {
		const reviewers = reviewersOf(
			failing(apiError(503)),
			answering("", { finish: "content-filter" }),
		);
		const ceiling = new SpendCeiling(10);
		const settle = vi.spyOn(ceiling, "settle");
		const results = await run(reviewers, ceiling);
		// The outage hands back its whole reservation.
		expect(settle).toHaveBeenCalledWith(
			reviewers[0].request(packets[0]).maxCostUsd,
			0,
		);
		expect(results[0]).toMatchObject({
			treatment: "incomplete",
			reviews: [
				{ provider: "openai", pending: "unavailable", detail: "HTTP 503" },
				{ provider: "grok", judgment: { outcome: "refusal" } },
			],
		});
		expect(readdirSync(root)).toEqual([]);
		const retried = answering(samePlace);
		await run(reviewersOf(answering(samePlace), retried));
		expect(retried.doGenerateCalls).toHaveLength(3);
	});

	it("reviews at most `concurrency` packets at once", async () => {
		let active = 0;
		let peak = 0;
		const slow = () =>
			new MockLanguageModelV4({
				doGenerate: async () => {
					peak = Math.max(peak, ++active);
					await new Promise((resolve) => setTimeout(resolve, 10));
					active--;
					return {
						content: [{ type: "text", text: JSON.stringify(samePlace) }],
						finishReason: { unified: "stop", raw: undefined },
						usage: usage(),
						warnings: [],
					};
				},
			});
		await run(reviewersOf(slow(), slow()), new SpendCeiling(10), 1);
		expect(peak).toBe(2);
		peak = 0;
		rmSync(root, { recursive: true });
		await run(reviewersOf(slow(), slow()), new SpendCeiling(10), 3);
		expect(peak).toBe(6);
	});

	it("stops when a provider rejects the request", async () => {
		await expect(
			run(reviewersOf(answering(samePlace), failing(apiError(403)))),
		).rejects.toThrow("grok rejected the request");
	});

	it("starts no packet after a rejected request, and lets the calls in flight finish first", async () => {
		const finished: string[] = [];
		const answer = {
			content: [{ type: "text" as const, text: JSON.stringify(samePlace) }],
			finishReason: { unified: "stop" as const, raw: undefined },
			usage: usage(),
			warnings: [],
		};
		const slowFor = (rejectFirst: boolean) =>
			new MockLanguageModelV4({
				doGenerate: async ({ prompt }) => {
					const first = JSON.stringify(prompt).includes("Koeln 0");
					if (first && rejectFirst) throw apiError(403);
					// The second packet's calls are still running when the first fails.
					if (!first) await new Promise((resolve) => setTimeout(resolve, 30));
					finished.push(first ? "first" : "second");
					return answer;
				},
			});
		const openaiModel = slowFor(false);
		const rejection = run(reviewersOf(openaiModel, slowFor(true))).catch(
			(error: unknown) => ({ error, finished: [...finished] }),
		);
		const { error, finished: settledFirst } = (await rejection) as {
			error: Error;
			finished: string[];
		};
		expect(error.message).toContain("grok rejected the request");
		// Both of the second packet's calls finished before the run failed.
		expect(settledFirst.filter((name) => name === "second")).toHaveLength(2);
		// The third packet was never started.
		expect(openaiModel.doGenerateCalls).toHaveLength(2);
	});
});

describe("spend ceiling", () => {
	it("holds reservations until they settle at their actual cost", () => {
		const ceiling = new SpendCeiling(1);
		expect(ceiling.reserve(0.6)).toBe(true);
		expect(ceiling.reserve(0.6)).toBe(false);
		ceiling.settle(0.6, 0.1);
		expect(ceiling.spentUsd).toBeCloseTo(0.1, 12);
		expect(ceiling.reserve(0.9)).toBe(true);
		expect(ceiling.reserve(0.01)).toBe(false);
	});
});
