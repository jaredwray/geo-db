import type { ReviewJudgment } from "@geo-db/contracts";
import { isSubstantive } from "./reviewer.js";

export type Treatment =
	/** Both name the same place, each citing evidence: propose an equivalence. */
	| "equivalence_candidate"
	/** Both place the two in one metro: a metro-level match only. */
	| "metro_match"
	/** Both find different places. */
	| "different_place"
	/** Either lacks the evidence: leave it unresolved, inventing nothing. */
	| "unresolved"
	/** The reviewers disagree: send it to a person. */
	| "review"
	/** A reviewer failed or has not answered: retry later. */
	| "incomplete";

const agreed = {
	same_place: "equivalence_candidate",
	same_metro: "metro_match",
	different_place: "different_place",
} as const;

/**
 * Combine the judgments of two independent reviewers under `POLICY_VERSION`.
 * Agreement needs both providers to have answered the same question, so a
 * failure or a missing answer can never become agreement. A treatment only
 * proposes: it changes no data, and agreement on a metro is never counted as
 * agreement on a city.
 */
export function decide(
	judgments: readonly (ReviewJudgment | undefined)[],
): Treatment {
	const [first, second] = judgments;
	if (!first || !second || first.provider === second.provider)
		return "incomplete";
	if (first.inputSha256 !== second.inputSha256)
		throw new Error("Judgments to combine must answer the same packet");
	if (!isSubstantive(first) || !isSubstantive(second)) return "incomplete";
	if (
		first.outcome === "insufficient_evidence" ||
		second.outcome === "insufficient_evidence"
	)
		return "unresolved";
	if (first.outcome !== second.outcome) return "review";
	return agreed[first.outcome as keyof typeof agreed];
}
