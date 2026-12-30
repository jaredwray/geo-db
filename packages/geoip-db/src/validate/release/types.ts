import type { ReleaseBuildMetrics, ReleaseReport } from "@geo-db/contracts";
import type { QualityReport } from "../quality/types.js";
import type { RangeChurn } from "./changes.js";
import type { DatabaseStatistics } from "./database.js";

export interface ValidationDetails {
	schemaVersion: "1";
	kind: "release-validation-details";
	releaseId: string;
	assessedAt: string;
	inputs: Record<string, string | null>;
	quality: QualityReport | null;
	statistics: DatabaseStatistics | null;
	baselineStatistics: DatabaseStatistics | null;
	churn: RangeChurn | null;
	buildMetrics: ReleaseBuildMetrics | null;
	baselineBuildMetrics: ReleaseBuildMetrics | null;
	baselineReleaseId: string | null;
	artifacts: Record<string, { sha256: string; bytes: number }>;
	publicFiles: Record<string, { sha256: string; bytes: number }>;
	verification: {
		timingsMs: Record<string, number>;
		workerSha256: string | null;
		parity: Record<string, unknown>;
	};
}
export interface ValidationFailure {
	schemaVersion: "1";
	kind: "release-validation-error";
	verdict: "fail";
	reason: "Release validation could not be completed; consult private job diagnostics.";
}
export type ValidationResult = ReleaseReport | ValidationFailure;
