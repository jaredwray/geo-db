import { execFile } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
// Docula builds IDs from the headings. Keep links to the previous headings.
const previousHeadings: Record<string, string[]> = {
	"run-your-first-lookup": ["make-a-first-lookup"],
	"update-an-app-in-production": ["keep-your-deployment-reproducible"],
	"which-version-am-i-using": ["sqlite-schema-2", "sqlite-schema-3"],
	"what-we-check-before-publication": [
		"look-for-the-accuracy-label",
		"what-verification-establishes",
	],
	"how-we-count-missing-results": ["missing-predictions-count"],
	"how-to-read-a-benchmark": [
		"read-the-sample-before-the-score",
		"compare-the-same-observations",
	],
	"how-we-select-test-cases": ["keep-improvement-and-evaluation-separate"],
	"how-we-calculate-confidence-intervals": ["uncertainty-and-distance"],
	"can-i-use-this-in-a-commercial-app": ["licenses-in-each-release"],
	"how-do-i-credit-the-data": ["preserve-provenance"],
	"db-ip-city-lite": ["db-ip-city-lite-the-location-foundation"],
	geonames: ["geonames-giving-places-a-shared-identity"],
	iptoasn: ["iptoasn-understanding-the-network"],
	"credits-and-sponsorship": ["attribution-and-sponsorship"],
	"which-release-should-i-use": ["latest-release-and-archive"],
	"how-do-i-check-for-updates-automatically": [
		"find-new-releases-with-a-program",
	],
	"found-a-bug-or-a-broken-link": ["report-a-problem"],
	"what-does-cloudflare-receive": ["web-analytics"],
	"what-appears-in-public-reports": ["quality-reports"],
};

/** Pinned CLI in a child process; no update checks, GitHub content, or AI enrichment. */
export async function runDocula(sitePath: string, output: string) {
	await execute(
		process.execPath,
		[
			fileURLToPath(new URL("../bin/docula.js", import.meta.resolve("docula"))),
			"build",
			"--site",
			".",
			"--output",
			relative(sitePath, output),
		],
		{
			cwd: sitePath,
			env: { ...process.env, NO_UPDATE_NOTIFIER: "1" },
			timeout: 120000,
			maxBuffer: 1024 * 1024,
		},
	);
	// Keep the original ID of the table of contents.
	for (const guide of readdirSync(join(output, "docs"))) {
		const file = join(output, "docs", guide, "index.html");
		const html = readFileSync(file, "utf8")
			.replace(
				'<h2 id="table-of-contents">Table of Contents</h2>',
				'<h2 id="table-of-contents">On this page</h2>',
			)
			.replace(/<h[23] id="([a-z0-9-]+)">/g, (heading: string, id: string) => {
				const anchors = (previousHeadings[id] ?? []).map(
					(old) => `<span id="${old}"></span>`,
				);
				return heading + anchors.join("");
			});
		writeFileSync(file, html);
	}
}
