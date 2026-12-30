import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { compareReleaseOrder } from "@geo-db/contracts";
import type { ReleaseReader } from "../publish/bundle.js";
import { HttpReleaseReader } from "../publish/http.js";
import { encode, hash } from "../publish/records.js";
import { type PublicReport, readPublicReport } from "./read.js";
import {
	archivedRelease,
	renderReleasePage,
	renderReportIndex,
	reportPath,
	reportStyle,
} from "./render.js";
import { reportingOptionsSchema } from "./schema.js";

/** Preserve the operation's error if removing its private scratch also fails. */
async function cleanupAfter<T>(run: () => Promise<T>, cleanup: () => void) {
	let result: T;
	try {
		result = await run();
	} catch (error) {
		try {
			cleanup();
		} catch (cleanupError) {
			throw new AggregateError(
				[error, cleanupError],
				"Report generation and cleanup failed",
			);
		}
		throw error;
	}
	cleanup();
	return result;
}

/** Build an entirely verified snapshot; publish one atomic, non-replacing local link. */
export async function buildReleaseReports(
	store: ReleaseReader,
	input: unknown,
) {
	const options = reportingOptionsSchema.parse(input);
	// Apply the downloader's HTTPS-origin policy even with an injected reader.
	new HttpReleaseReader(options.origin);
	const parent = resolve(options.outputDirectory);
	const directory = mkdtempSync(join(parent, ".reports-"));
	let installed = false;
	return cleanupAfter(
		async () => {
			const reports: PublicReport[] = [];
			for (const pin of options.releases) {
				const scratch = mkdtempSync(join(directory, ".metadata-"));
				reports.push(
					await cleanupAfter(
						() => readPublicReport(store, pin, scratch),
						() => rmSync(scratch, { recursive: true, force: true }),
					),
				);
			}
			reports.sort((a, b) =>
				compareReleaseOrder(b.manifest.order, a.manifest.order),
			);
			const files: { path: string; sha256: string; bytes: number }[] = [];
			const write = (relativePath: string, content: string) => {
				writeFileSync(join(directory, relativePath), content, {
					flag: "wx",
					mode: 0o600,
				});
				files.push({
					path: relativePath,
					sha256: hash(content),
					bytes: Buffer.byteLength(content),
				});
			};
			for (const report of reports) {
				const releaseDir = reportPath(report.pin);
				mkdirSync(join(directory, releaseDir), {
					recursive: true,
					mode: 0o700,
				});
				write(
					`${releaseDir}index.html`,
					renderReleasePage(report, options.origin),
				);
				write(
					`${releaseDir}report.json`,
					encode({ schemaVersion: "1", ...report }),
				);
			}
			write("report.css", reportStyle);
			write(
				"index.html",
				renderReportIndex(
					reports.map(archivedRelease),
					options.featuredReleaseId,
				),
			);
			write(
				"index.json",
				encode({
					schemaVersion: "1",
					kind: "public-release-report-index",
					featuredReleaseId: options.featuredReleaseId,
					discovery: "explicit-pins",
					releases: reports.map((report) => ({
						...report.pin,
						path: reportPath(report.pin),
						requestedAt: report.manifest.order.createdAt,
						assessedAt: report.report.createdAt,
						verdict: report.report.verdict,
					})),
				}),
			);
			const snapshot = encode({ schemaVersion: "1", files });
			const snapshotSha256 = hash(snapshot);
			writeFileSync(join(directory, "snapshot.json"), snapshot, {
				flag: "wx",
				mode: 0o600,
			});
			const outputPath = join(parent, `reports.${snapshotSha256}`);
			symlinkSync(basename(directory), outputPath, "dir");
			installed = true;
			return { path: outputPath, snapshotSha256, releases: reports.length };
		},
		() => {
			if (!installed) rmSync(directory, { recursive: true, force: true });
		},
	);
}
