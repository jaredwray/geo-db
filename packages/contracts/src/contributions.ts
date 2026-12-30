import { z } from "zod";
import { locationSchema } from "./canonical";
import {
	coordinatesSchema,
	count,
	identifier,
	ipAddress,
	rangeSchema,
	schemaVersion,
	sha256,
	text,
	timestamp,
} from "./common";

/** Private server-side record; caller IP and detected location are server-derived. */
export const observationSchema = z
	.strictObject({
		schemaVersion,
		id: identifier,
		releaseId: identifier,
		observedAt: timestamp,
		ip: ipAddress,
		detected: locationSchema,
		browserLocation: coordinatesSchema
			.extend({ accuracyMeters: count })
			.nullable(),
		permission: z.enum(["granted", "denied", "unavailable"]),
		consent: z.strictObject({
			purposeVersion: identifier,
			recordedAt: timestamp,
		}),
		retentionPolicyVersion: identifier,
		deleteAfter: timestamp,
	})
	.refine(
		(record) => Date.parse(record.deleteAfter) > Date.parse(record.observedAt),
		"Deletion must follow observation",
	)
	.refine(
		(record) =>
			record.browserLocation === null || record.permission === "granted",
		"Coordinates require granted permission",
	);
export const contributionSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		schemaVersion,
		id: identifier,
		observationId: identifier,
		submittedAt: timestamp,
		kind: z.literal("confirmation"),
	}),
	z.strictObject({
		schemaVersion,
		id: identifier,
		observationId: identifier,
		submittedAt: timestamp,
		kind: z.literal("correction"),
		proposed: locationSchema,
	}),
]);
const relationships = ["same_place", "same_metro", "different_place"];
/** One AI reviewer's judgment of a review packet, as archived for replay. */
export const reviewJudgmentSchema = z
	.strictObject({
		provider: z.enum(["openai", "grok"]),
		model: text,
		inputSha256: sha256,
		evidenceSha256: sha256,
		returnedModel: text,
		usage: z.strictObject({
			inputTokens: count,
			outputTokens: count,
			costUsd: z.number().nonnegative(),
		}),
		evidenceIds: z.array(identifier),
		promptVersion: identifier,
		schemaVersion,
		policyVersion: identifier,
		outcome: z.enum([
			"same_place",
			"same_metro",
			"different_place",
			"insufficient_evidence",
			"timeout",
			"refusal",
			"rate_limit",
			"invalid_output",
		]),
		reason: text,
		/** When the answer, or the failure, was recorded. */
		reviewedAt: timestamp,
	})
	.refine(
		(judgment) =>
			!relationships.includes(judgment.outcome) ||
			judgment.evidenceIds.length > 0,
		"A judgment that names a relationship must cite evidence",
	);
export type ReviewJudgment = z.infer<typeof reviewJudgmentSchema>;
export const reviewDecisionSchema = z
	.strictObject({
		schemaVersion,
		id: identifier,
		contributionId: identifier,
		releaseId: identifier,
		reviewerId: identifier,
		decidedAt: timestamp,
		reason: text,
		outcome: z.enum(["approve", "reject", "defer"]),
		evidenceIds: z.array(identifier).min(1),
		judgments: z.array(reviewJudgmentSchema).max(2),
	})
	.refine(
		(review) =>
			new Set(review.judgments.map((judgment) => judgment.provider)).size ===
			review.judgments.length,
		"Reviewer providers must be distinct",
	)
	.refine(
		(review) =>
			review.judgments.every((judgment) =>
				judgment.evidenceIds.every((id) => review.evidenceIds.includes(id)),
			),
		"Judgments must cite supplied evidence",
	);
/** Versioned human-approved overrides remain private build inputs. */
export const correctionOverrideSchema = z
	.strictObject({
		schemaVersion,
		id: identifier,
		decisionId: identifier,
		range: rangeSchema,
		location: locationSchema,
		validFrom: timestamp,
		expiresAt: timestamp,
	})
	.refine(
		(override) =>
			Date.parse(override.expiresAt) > Date.parse(override.validFrom),
		"Override expiry must follow validity start",
	);
