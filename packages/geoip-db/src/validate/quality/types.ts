import type {
	AccuracyStatus,
	QualityMetric,
	QualitySegment,
} from "@geo-db/contracts";

export interface Prediction {
	found: boolean;
	country: string | null;
	region: string | null;
	city: string | null;
	asn: number | null;
	coordinates: { lat: number; lng: number } | null;
}
export type Status = "pass" | "fail" | "incomplete";
export interface Check {
	id: string;
	required: boolean;
	status: Status;
	reason: string;
}
export interface Metric {
	eligible: number;
	found: number;
	correct: number;
	networks: number;
	rate: number | null;
	interval95: { lower: number; upper: number } | null;
}
export interface Statistics {
	samples: number;
	networks: number;
	metrics: Record<QualityMetric, Metric>;
	distanceKm: { count: number; p50: number; p90: number; p95: number } | null;
}
export interface SegmentResult {
	scope: QualitySegment;
	required: boolean;
	status: Status;
	current: Statistics;
	baseline: Statistics | null;
}
export interface QualityReport {
	schemaVersion: "1";
	kind: "benchmark-quality";
	releaseId: string;
	assessedAt: string;
	inputs: {
		candidateSha256: string;
		benchmarkSha256: string;
		policySha256: string;
		baselineSha256: string | null;
	};
	benchmarkVersion: string;
	policyVersion: string;
	accuracyStatus: AccuracyStatus;
	verdict: Status;
	selection: {
		supplied: number;
		selected: number;
		excluded: Record<string, number>;
	};
	checks: Check[];
	segments: SegmentResult[];
	methodology: {
		selection: string;
		limitations: string[];
		confidence: "deterministic ASN cluster bootstrap, percentile 95%";
		replicates: number;
		distance: "great-circle centre distance; success requires distance plus evidence uncertainty within threshold";
	};
}
export interface QualityFailure {
	schemaVersion: "1";
	kind: "benchmark-quality-error";
	verdict: "fail";
	reason: "Quality evaluation could not be completed; consult the private job diagnostics.";
}
export type PublicQualityResult = QualityReport | QualityFailure;
