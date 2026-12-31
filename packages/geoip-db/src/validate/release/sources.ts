import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
	ReleaseRequest,
	ReleaseValidationPolicy,
} from "@geo-db/contracts";
import {
	defaultReleaseSources,
	type SourceArchive,
} from "../../sources/archive.js";
import type { Check } from "../quality/types.js";

export const digestJson = (value: unknown): string =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Compare fixed source identity/licensing with the implemented public-source policy. */
export function checkSources(
	archive: SourceArchive,
	request: ReleaseRequest,
	assessedAt: string,
	policy: ReleaseValidationPolicy["freshness"],
): Check[] {
	const now = Date.parse(assessedAt);
	const dbip = archive.sources.find((entry) => entry.source.id === "dbip");
	const edition = dbip?.source.edition;
	const validEdition =
		typeof edition === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(edition);
	const definitions = defaultReleaseSources(
		new Date(validEdition ? `${edition}-01T00:00:00Z` : assessedAt),
	);
	const currentMonth = assessedAt.slice(0, 7);
	const monthStart = new Date(`${currentMonth}-01T00:00:00Z`);
	const prior = new Date(monthStart);
	prior.setUTCMonth(prior.getUTCMonth() - 1);
	const previousAllowed =
		policy.allowPreviousDbipEdition &&
		now - monthStart.getTime() <= policy.dbipGraceHours * 3600000;
	const identity =
		archive.releaseId === (request.replayReleaseId ?? request.releaseId) &&
		archive.sources.length === definitions.length &&
		definitions.every((definition) => {
			const entry = archive.sources.find(
				(entry) => entry.source.id === definition.id,
			);
			if (!entry || entry.format !== definition.format) return false;
			const {
				format: _format,
				edition: expectedEdition,
				...expected
			} = definition;
			const {
				sha256: _sha,
				bytes: _bytes,
				retrievedAt: _retrieved,
				checkedAt: _checked,
				lastModified: _last,
				httpEtag: _etag,
				edition: actualEdition,
				...actual
			} = entry.source;
			return (
				isDeepStrictEqual(actual, expected) &&
				(definition.id === "dbip"
					? actualEdition === expectedEdition
					: actualEdition ===
						`${entry.source.checkedAt}:${entry.source.sha256}`)
			);
		});
	const times = archive.sources.map((entry) =>
		Date.parse(entry.source.checkedAt),
	);
	const asnTimes = archive.sources
		.filter((entry) => entry.source.id.startsWith("iptoasn_"))
		.map((entry) => Date.parse(entry.source.checkedAt));
	const fresh =
		times.every(
			(time) => time <= now && now - time <= policy.maxCheckAgeHours * 3600000,
		) &&
		archive.sources.every(
			(entry) =>
				Date.parse(entry.source.retrievedAt) <= now &&
				(entry.source.lastModified === null ||
					Date.parse(entry.source.lastModified) <= now),
		);
	const intake =
		Date.parse(archive.createdAt) <= now &&
		times.every((time) => time <= Date.parse(archive.createdAt)) &&
		Date.parse(archive.createdAt) - Math.min(...times) <=
			policy.maxIntakeHours * 3600000 &&
		(request.mode === "replay" ||
			archive.sources.every(
				(entry) =>
					Date.parse(entry.source.retrievedAt) >=
					Date.parse(request.order.createdAt),
			));
	const checks: [string, boolean, string][] = [
		[
			"source-eligibility",
			identity,
			"Exactly the implemented DB-IP, GeoNames, GeoNames postal code, and IPtoASN sources, editions, permissions, formats, and notices are required.",
		],
		[
			"source-freshness",
			fresh,
			"Every source must have a recent upstream check; future timestamps are invalid.",
		],
		[
			"source-intake-window",
			intake,
			"Source retrieval must belong to this request and the sealed intake must fit the configured window.",
		],
		[
			"source-asn-skew",
			asnTimes.length === 2 &&
				Math.max(...asnTimes) - Math.min(...asnTimes) <=
					policy.maxAsnSkewHours * 3600000,
			"Both address-family ASN snapshots must be checked within the permitted skew.",
		],
		[
			"source-dbip-edition",
			validEdition &&
				(edition === currentMonth ||
					(previousAllowed && edition === prior.toISOString().slice(0, 7))),
			"DB-IP must be the current edition, or an explicitly permitted previous edition inside the month-boundary grace period.",
		],
		[
			"source-definition",
			archive.definitionSha256 === digestJson(definitions),
			"Source definitions must match the implemented public-source configuration.",
		],
	];
	return checks.map(([id, passed, reason]) => ({
		id,
		required: true,
		status: passed ? "pass" : "fail",
		reason,
	}));
}

const databaseNotice = `geo-db.org database
CC-BY-4.0: https://creativecommons.org/licenses/by/4.0/
Credit geo-db.org, https://geo-db.org/, and keep the source credits below.
Thank you to each source. Each source keeps its own license.
`;

export function sourceNotices(archive: SourceArchive): string {
	const sources = archive.sources
		.map(
			({ source }) =>
				`${source.id} — ${source.edition}\n${source.attribution}\n${source.licenseId}: ${source.licenseUrl}\n${source.transformationNotice}\nSHA-256: ${source.sha256}\n`,
		)
		.join("\n");
	return `${databaseNotice}\n${sources}`;
}
