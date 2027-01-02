import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	HttpReleaseReader,
	readPublicReport,
	renderReleasePage,
	renderReportIndex,
	reportPath,
} from "@geo-db/geoip-db/reporting";
import { renderComparison } from "../compare.js";
import {
	renderLiveDownloads,
	renderUnavailableDownloads,
	replaceDownloads,
} from "../home.js";
import { reportTheme } from "../theme.js";
import { loadComparison } from "./comparison.js";
import { cacheable, loadReleaseList, type PageCache } from "./release-list.js";

interface Environment {
	/** The files of the site build, with the headers from its `_headers` file. */
	ASSETS: { fetch(request: Request): Promise<Response> };
	RELEASE_ORIGIN: string;
}

const reportSeconds = 60 * 60;
const theme = reportTheme("/");
const comparePage = "/docs/compare/";
const comparisonFile = `${comparePage}comparison.json`;

/** Verify the release metadata against its manifest hash before a page shows it. */
async function readReport(
	origin: string,
	pin: { releaseId: string; manifestSha256: string },
) {
	const directory = mkdtempSync(join(tmpdir(), "report-"));
	try {
		return await readPublicReport(
			new HttpReleaseReader(origin, 10000),
			pin,
			directory,
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

async function handleRequest(
	request: Request,
	environment: Environment,
	cache: PageCache,
	waitUntil: (work: Promise<unknown>) => void,
): Promise<Response> {
	const url = new URL(request.url);
	const { pathname } = url;
	const asset = (path = pathname) =>
		environment.ASSETS.fetch(new Request(new URL(path, url)));
	/** A page from the Worker has the same headers as the static pages. */
	const respond = async (
		body: string,
		type = "text/html; charset=utf-8",
		status = 200,
	) => {
		const headers = new Headers((await asset("/")).headers);
		for (const name of ["content-length", "etag", "last-modified"])
			headers.delete(name);
		headers.set("content-type", type);
		if (status === 503) headers.set("retry-after", "60");
		return new Response(request.method === "HEAD" ? null : body, {
			status,
			headers,
		});
	};
	const unavailable = () =>
		respond(
			"We couldn’t load this report. Please try again in a minute.\n",
			"text/plain; charset=utf-8",
			503,
		);

	if (request.method !== "GET" && request.method !== "HEAD")
		return environment.ASSETS.fetch(request);
	const origin = environment.RELEASE_ORIGIN;
	const comparing = pathname === comparePage || pathname === comparisonFile;
	let list: Awaited<ReturnType<typeof loadReleaseList>>;
	try {
		list = await loadReleaseList(origin, url, cache, waitUntil);
	} catch (error) {
		console.error(error);
		// The static guide has the results of an earlier comparison.
		if (comparing) return environment.ASSETS.fetch(request);
		return pathname === "/"
			? respond(
					replaceDownloads(
						await (await asset()).text(),
						renderUnavailableDownloads(),
					),
				)
			: unavailable();
	}
	// Before the first release, the static pages say that no release exists.
	if (list === null) return environment.ASSETS.fetch(request);
	if (pathname === "/")
		return respond(
			replaceDownloads(await (await asset()).text(), renderLiveDownloads(list)),
		);
	if (comparing) {
		try {
			const comparison = await loadComparison(origin, list, url, cache);
			if (comparison !== null)
				return pathname === comparisonFile
					? respond(
							`${JSON.stringify(comparison, null, 2)}\n`,
							"application/json",
						)
					: respond(renderComparison(await (await asset()).text(), comparison));
		} catch (error) {
			console.error(error);
		}
		return environment.ASSETS.fetch(request);
	}
	if (pathname === "/reports/")
		return respond(
			renderReportIndex(
				list.releases,
				list.currentReleaseId,
				"Use the release marked Current unless you need a specific version.",
				theme,
				"Current",
			),
		);
	const release = list.releases.find((entry) =>
		pathname.startsWith(`/reports/${reportPath(entry)}`),
	);
	if (!release) return environment.ASSETS.fetch(request);
	const folder = `/reports/${reportPath(release)}`;
	const name = pathname.slice(folder.length);
	if (name === "index.html")
		return Response.redirect(new URL(folder, url).href, 307);
	if (name !== "" && name !== "report.json")
		return environment.ASSETS.fetch(request);
	const type = name === "" ? undefined : "application/json";
	const key = new URL(pathname, url).href;
	const saved = await cache.match(key);
	if (saved) return respond(await saved.text(), type);
	try {
		const { releaseId, manifestSha256 } = release;
		const report = await readReport(origin, { releaseId, manifestSha256 });
		const body =
			name === ""
				? renderReleasePage(report, origin, theme)
				: `${JSON.stringify({ schemaVersion: "1", ...report })}\n`;
		await cache.put(key, cacheable(body, reportSeconds));
		return respond(body, type);
	} catch (error) {
		console.error(error);
		return unavailable();
	}
}

export default {
	fetch: (
		request: Request,
		environment: Environment,
		context: { waitUntil(work: Promise<unknown>): void },
	) =>
		handleRequest(
			request,
			environment,
			(caches as unknown as { default: PageCache }).default,
			(work) => context.waitUntil(work),
		),
};
