import { existsSync, writeFileSync } from "node:fs";
import type { LanguageModel } from "ai";
import { z } from "zod";
import { JudgmentArchive } from "./archive.js";
import { placeReviewPacketSchema } from "./packet.js";
import { createReviewer, type ReviewerConfig } from "./reviewer.js";
import { reviewPackets, SpendCeiling, summarize } from "./run.js";

const reviewerSchema = z.strictObject({
	provider: z.enum(["openai", "grok"]),
	/** An explicit model or snapshot ID; the owner chooses it. */
	model: z.string().trim().min(1).max(200),
	inputUsdPerMillionTokens: z.number().positive(),
	outputUsdPerMillionTokens: z.number().positive(),
});

/** A review run: both reviewers, their prices, and the run's spend ceiling. */
export const reviewRunConfigSchema = z.strictObject({
	schemaVersion: z.literal("1"),
	/** A private directory of answered judgments, shared across runs. */
	archive: z.string().min(1),
	spendCeilingUsd: z.number().positive(),
	concurrency: z.number().int().min(1).max(16).default(2),
	timeoutMs: z.number().int().min(1000).max(600_000).default(60_000),
	maxOutputTokens: z.number().int().min(256).max(32_000).default(2000),
	maxRetries: z.number().int().min(0).max(5).default(2),
	reviewers: z
		.array(reviewerSchema)
		.length(2)
		.refine(
			(reviewers) =>
				new Set(reviewers.map((reviewer) => reviewer.provider)).size ===
				reviewers.length,
			"Configure one OpenAI reviewer and one Grok reviewer",
		),
});

const keys = { openai: "OPENAI_API_KEY", grok: "XAI_API_KEY" } as const;

/**
 * Review a JSON Lines file of packets with both reviewers and write one
 * result per line to `output`, which must not exist. A live run needs both
 * API keys, calls the providers within the spend ceiling and archives every
 * answered judgment. A replay reads only the archive and calls nothing.
 */
export async function runPlaceReview(input: {
	config: unknown;
	packets: string;
	output: string;
	replay: boolean;
	env?: Record<string, string | undefined>;
	/** Replaces the providers' models, as tests do. */
	models?: (reviewer: ReviewerConfig) => LanguageModel;
}) {
	const config = reviewRunConfigSchema.parse(input.config);
	const packets = parsePackets(input.packets);
	if (existsSync(input.output))
		throw new Error(`${input.output} already exists; choose a new output file`);
	const env = input.env ?? process.env;
	if (!input.replay)
		for (const { provider } of config.reviewers)
			if (!env[keys[provider]])
				throw new Error(
					`Set ${keys[provider]} to call ${provider}, or use --replay to read only archived judgments`,
				);
	const archive = new JudgmentArchive(config.archive);
	// A live run must be able to keep what it pays for; a replay only reads.
	if (!input.replay) archive.prepare();
	const ceiling = input.replay
		? null
		: new SpendCeiling(config.spendCeilingUsd);
	const results = await reviewPackets(packets, {
		reviewers: config.reviewers.map((reviewer) =>
			createReviewer(reviewer, config, input.models?.(reviewer)),
		),
		archive,
		ceiling,
		concurrency: config.concurrency,
	});
	writeFileSync(
		input.output,
		results.map((result) => `${JSON.stringify(result)}\n`).join(""),
		{ flag: "wx", mode: 0o600 },
	);
	return summarize(results, ceiling);
}

function parsePackets(text: string) {
	const packets = text.split("\n").flatMap((line, index) => {
		if (!line.trim()) return [];
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			throw new Error(`Line ${index + 1} of the packets is not JSON`);
		}
		const packet = placeReviewPacketSchema.safeParse(value);
		if (!packet.success)
			throw new Error(
				`Line ${index + 1} of the packets is not a valid packet: ${z.prettifyError(packet.error)}`,
			);
		return [packet.data];
	});
	if (new Set(packets.map((packet) => packet.id)).size !== packets.length)
		throw new Error("Packet IDs must be unique");
	return packets;
}
