import type { ReviewJudgment } from "@geo-db/contracts";
import type { JudgmentArchive } from "./archive.js";
import { decide, type Treatment } from "./decision.js";
import type { PlaceReviewPacket } from "./packet.js";
import {
	isSubstantive,
	POLICY_VERSION,
	type Provider,
	type Reviewer,
} from "./reviewer.js";

/** Why a reviewer has no judgment for a packet in this run. */
export type Pending = "unavailable" | "over_budget" | "not_archived";
export type ReviewResult = {
	provider: Provider;
	judgment?: ReviewJudgment;
	/** The judgment came from the archive; this run paid nothing for it. */
	archived?: true;
	pending?: Pending;
	detail?: string;
};
export type PacketResult = {
	packetId: string;
	policyVersion: string;
	treatment: Treatment;
	reviews: ReviewResult[];
};

/**
 * A spend ceiling for one run. A call starts only when its highest possible
 * charge still fits beside what has been spent and what the calls in flight
 * may still spend, so concurrent calls cannot overrun it. It counts the cost
 * the providers report.
 */
export class SpendCeiling {
	#spent = 0;
	#reserved = 0;
	constructor(readonly ceilingUsd: number) {}

	get spentUsd() {
		return this.#spent;
	}

	reserve(maxUsd: number) {
		if (this.#spent + this.#reserved + maxUsd > this.ceilingUsd) return false;
		this.#reserved += maxUsd;
		return true;
	}

	settle(maxUsd: number, costUsd: number) {
		this.#reserved -= maxUsd;
		this.#spent += costUsd;
	}
}

/**
 * Ask every reviewer about every packet, `concurrency` packets at a time,
 * and decide each packet from the judgments. Archived judgments are reused.
 * Without a ceiling the run is a replay: it reads the archive only and
 * leaves anything not archived pending.
 */
export async function reviewPackets(
	packets: readonly PlaceReviewPacket[],
	options: {
		reviewers: readonly Reviewer[];
		archive: JudgmentArchive;
		ceiling: SpendCeiling | null;
		concurrency: number;
	},
): Promise<PacketResult[]> {
	const results: PacketResult[] = [];
	let next = 0;
	// Once a review fails, no worker starts another packet: each finishes
	// the calls it has in flight, and the run then reports the failure.
	let failed = false;
	const work = async () => {
		while (!failed && next < packets.length) {
			const index = next++;
			const packet = packets[index];
			const reviews: ReviewResult[] = [];
			for (const outcome of await Promise.allSettled(
				options.reviewers.map((reviewer) => review(reviewer, packet, options)),
			)) {
				if (outcome.status === "rejected") {
					failed = true;
					throw outcome.reason;
				}
				reviews.push(outcome.value);
			}
			results[index] = {
				packetId: packet.id,
				policyVersion: POLICY_VERSION,
				treatment: decide(reviews.map((result) => result.judgment)),
				reviews,
			};
		}
	};
	for (const outcome of await Promise.allSettled(
		Array.from({ length: options.concurrency }, work),
	))
		if (outcome.status === "rejected") throw outcome.reason;
	return results;
}

async function review(
	reviewer: Reviewer,
	packet: PlaceReviewPacket,
	{
		archive,
		ceiling,
	}: { archive: JudgmentArchive; ceiling: SpendCeiling | null },
): Promise<ReviewResult> {
	const { provider, model } = reviewer;
	const { inputSha256, maxCostUsd } = reviewer.request(packet);
	const archived = archive.read({ provider, model, inputSha256 });
	if (archived) return { provider, judgment: archived, archived: true };
	if (!ceiling) return { provider, pending: "not_archived" };
	if (!ceiling.reserve(maxCostUsd)) return { provider, pending: "over_budget" };
	const result = await reviewer.review(packet);
	if ("unavailable" in result) {
		ceiling.settle(maxCostUsd, 0);
		return { provider, pending: "unavailable", detail: result.unavailable };
	}
	ceiling.settle(maxCostUsd, result.judgment.usage.costUsd);
	// If another run archived an answer to this request first, use it, so a
	// replay reproduces this run too.
	return {
		provider,
		judgment: isSubstantive(result.judgment)
			? archive.write(result.judgment)
			: result.judgment,
	};
}

/** Counts for the run: treatments, and each reviewer's outcomes and pending reviews. */
export function summarize(
	results: readonly PacketResult[],
	ceiling: SpendCeiling | null,
) {
	const tally = (counts: Record<string, number>, key: string) => {
		counts[key] = (counts[key] ?? 0) + 1;
		return counts;
	};
	const reviewers: Record<
		string,
		{
			outcomes: Record<string, number>;
			pending: Record<string, number>;
			archived: number;
		}
	> = {};
	for (const { reviews } of results)
		for (const result of reviews) {
			reviewers[result.provider] ??= { outcomes: {}, pending: {}, archived: 0 };
			const counts = reviewers[result.provider];
			if (result.judgment) tally(counts.outcomes, result.judgment.outcome);
			if (result.pending) tally(counts.pending, result.pending);
			if (result.archived) counts.archived++;
		}
	return {
		packets: results.length,
		policyVersion: POLICY_VERSION,
		replay: ceiling === null,
		treatments: results.reduce(
			(counts, result) => tally(counts, result.treatment),
			{} as Record<string, number>,
		),
		reviewers,
		spentUsd: ceiling?.spentUsd ?? 0,
		spendCeilingUsd: ceiling?.ceilingUsd ?? null,
	};
}
