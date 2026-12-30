import {
	asnRecordSchema,
	identifier,
	locationRecordSchema,
	verificationReportSchema,
} from "@geo-db/contracts";
import failedFixture from "@geo-db/contracts/fixtures/failed-report.json";
import asnFixture from "@geo-db/contracts/fixtures/ipv6-asn.json";
import locationFixture from "@geo-db/contracts/fixtures/ipv6-location.json";
import { expect, it } from "vitest";
import { isValidReleaseId } from "../src/build/candidate";
import { to16ByteBEBuffer } from "../src/ip/ipv6";
import { compareRecords } from "../src/validate/compare";
import { buildReport } from "../src/validate/report";

it("shares precision-safe IPv6 fixture boundaries with the existing builder representation", () => {
	const location = locationRecordSchema.parse(locationFixture);
	const asn = asnRecordSchema.parse(asnFixture);
	expect(to16ByteBEBuffer("2001:db8::").toString("hex")).toBe(
		location.range.start,
	);
	expect(to16ByteBEBuffer("2001:db8::ff").toString("hex")).toBe(
		location.range.end,
	);
	expect(to16ByteBEBuffer("2001:db8::80").toString("hex")).toBe(
		asn.range.start,
	);
	expect(asn.registrationCountryCode).not.toBe(location.location.countryCode);
});

it("expresses the existing verifier's missing-prediction regression in the new report contract", () => {
	const record = {
		country: "US",
		region: "Virginia",
		city: "Ashburn",
		postalCode: "",
		lat: 39,
		lng: -77,
		timezone: "",
		geonameId: 0,
	};
	const legacy = buildReport(
		Array.from({ length: 100 }, (_, i) =>
			compareRecords(
				i === 0 ? record : undefined,
				record,
				undefined,
				`192.0.2.${i}`,
				4,
				"synthetic",
			),
		),
		"candidate",
		"reference",
	);
	const shared = verificationReportSchema.parse(failedFixture);
	expect(shared.coverage.found).toBe(legacy.coverage.foundInCustom);
	expect(shared.accuracy.city.correct).toBe(legacy.fieldStats.city.matches);
	expect(shared.accuracy.city.eligible).toBe(legacy.fieldStats.city.total);
	expect(shared.verdict).toBe("fail");
	expect(legacy.verdict).toBe("NEEDS_REVIEW");
});

it("accepts exactly the release identifiers that shared manifests accept", () => {
	for (const releaseId of [
		"2026-09-12",
		"synthetic-2026-09-08",
		"a".repeat(128),
		"",
		"-leading",
		"release id",
		"../escape",
		"a".repeat(129),
	]) {
		expect(isValidReleaseId(releaseId)).toBe(
			identifier.safeParse(releaseId).success,
		);
	}
});
