import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	comparisonSchema,
	keepPublishedPages,
	type PageRegister,
	servedPath,
} from "@geo-db/contracts";
import {
	archivedRelease,
	HttpReleaseReader,
	type ReleaseReader,
	renderReleasePage,
	renderReportIndex,
	reportPath,
	reportStyle,
} from "@geo-db/geoip-db/reporting";
import { renderComparison } from "./compare.js";
import { siteConfigSchema } from "./config.js";
import { runDocula } from "./docula.js";
import { cleanupAfter, encode, inventory, sha256 } from "./files.js";
import { globeStyle } from "./globe.js";
import { renderHome } from "./home.js";
import { fetchLatest } from "./latest.js";
import { publishedPages } from "./pages.js";
import { type PublishedSite, readPublishedSite } from "./published.js";
import { selectReleases } from "./releases.js";
import { reportTheme, themeControl } from "./theme.js";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
/** A browser cannot read types. */
const browserCode = (path: string) =>
	stripTypeScriptTypes(readFileSync(join(packageRoot, path), "utf8"));

export async function buildSite(
	input: unknown,
	outputParent: string,
	checkedAt: string,
	dependencies: {
		reader?: ReleaseReader;
		discover?: typeof fetchLatest;
		render?: typeof runDocula;
		published?: typeof readPublishedSite;
		register?: PageRegister;
	} = {},
) {
	const config = siteConfigSchema.parse(input);
	const parent = resolve(outputParent);
	const stage = mkdtempSync(join(parent, ".site-"));
	let installed = false;
	return cleanupAfter(
		async () => {
			const reader =
				dependencies.reader ??
				new HttpReleaseReader(config.origin ?? config.siteUrl);
			// Every release the published site lists keeps its page.
			const published: PublishedSite =
				config.publishedSite === null
					? { releases: [], pages: [] }
					: await (dependencies.published ?? readPublishedSite)(
							config.publishedSite,
						);
			const selection = await selectReleases(
				config,
				reader,
				stage,
				checkedAt,
				dependencies.discover ?? fetchLatest,
				published.releases,
			);
			const content = join(stage, "content");
			const templates = join(stage, "templates");
			const output = join(stage, "public");
			cpSync(join(packageRoot, "content"), content, { recursive: true });
			cpSync(join(packageRoot, "templates"), templates, { recursive: true });
			writeFileSync(
				join(templates, "includes", "release.hbs"),
				renderHome(config, selection),
			);
			writeFileSync(join(templates, "includes", "theme.hbs"), themeControl);
			const siteUrl = new URL(config.siteUrl);
			const theme = reportTheme(siteUrl.pathname);
			writeFileSync(
				join(content, "docula.config.json"),
				encode({
					siteTitle: "Geo DB",
					siteDescription:
						"Download free City and ASN databases for local IP lookups. Choose MMDB or SQLite, check the sources and see how to use the data in your app.",
					siteUrl: siteUrl.origin,
					baseUrl: siteUrl.pathname.replace(/\/$/, ""),
					templatePath: "../templates",
					githubPath: "",
					autoReadme: false,
					autoUpdateIgnores: false,
					enableReleaseChangelog: false,
					enableLlmsTxt: false,
					enableSearch: false,
					quiet: true,
					openGraph: { type: "website" },
				}),
			);
			await (dependencies.render ?? runDocula)(content, output);
			const comparison = readFileSync(
				join(packageRoot, "results/comparison.json"),
				"utf8",
			);
			const comparePage = join(output, "docs/compare/index.html");
			writeFileSync(
				comparePage,
				renderComparison(
					readFileSync(comparePage, "utf8"),
					comparisonSchema.parse(JSON.parse(comparison)),
				),
			);
			writeFileSync(join(output, "docs/compare/comparison.json"), comparison);
			writeFileSync(join(output, "globe.css"), globeStyle());
			writeFileSync(
				join(output, "site.js"),
				`${browserCode("src/client.ts")}\nstartMotion(window);\n`,
			);
			// A module starts after the first paint. This script is thus not a module.
			writeFileSync(
				join(output, "theme.js"),
				`${browserCode("src/theme-client.ts").replace("export ", "")}\nstartTheme(window);\n`,
			);
			const reports = join(output, "reports");
			mkdirSync(reports);
			for (const report of selection.reports) {
				const path = join(reports, reportPath(report.pin));
				mkdirSync(path, { recursive: true });
				writeFileSync(
					join(path, "index.html"),
					renderReleasePage(report, config.origin as string, theme),
				);
				writeFileSync(
					join(path, "report.json"),
					encode({ schemaVersion: "1", ...report }),
				);
			}
			writeFileSync(
				join(reports, "report.css"),
				// The reports are in a different directory, thus the font paths change.
				`${readFileSync(join(packageRoot, "content/public/fonts/fonts.css"), "utf8").replaceAll('url("', 'url("../fonts/')}${reportStyle}${readFileSync(join(packageRoot, "content/public/theme.css"), "utf8")}`,
			);
			writeFileSync(
				join(reports, "index.html"),
				renderReportIndex(
					selection.reports.map(archivedRelease),
					selection.current?.pin.releaseId ?? null,
					config.publishedSite === null
						? undefined
						: "This list includes all releases available when we built this page.",
					theme,
				),
			);
			const index = {
				schemaVersion: "1",
				kind: "geo-db-site-discovery",
				state: selection.state,
				checkedAt,
				publishedAt: selection.publishedAt,
				origin: config.origin,
				current: selection.current?.pin ?? null,
				releases: selection.reports.map((report) => ({
					...report.pin,
					path: `reports/${reportPath(report.pin)}`,
				})),
			};
			writeFileSync(join(output, "releases.json"), encode(index));
			writeFileSync(
				join(reports, "index.json"),
				encode({
					...index,
					releases: selection.reports.map((report) => ({
						...report.pin,
						path: reportPath(report.pin),
					})),
				}),
			);
			// A published page stays published. The register covers every page
			// except release pages, which stay because every published release
			// was verified again above, and a redirect page answers each path
			// the register retires. No page the published site serves may go.
			const pages = inventory(output)
				.map((file) => file.path)
				.filter((path) => path.endsWith(".html"));
			const releasePages = new Set(
				selection.reports.map(
					(report) => `reports/${reportPath(report.pin)}index.html`,
				),
			);
			const redirects = keepPublishedPages(
				dependencies.register ?? publishedPages,
				pages.filter((path) => !releasePages.has(path)).map(servedPath),
				config.siteUrl,
			);
			for (const page of redirects) {
				mkdirSync(dirname(join(output, page.file)), { recursive: true });
				writeFileSync(join(output, page.file), page.html, { flag: "wx" });
			}
			const served = new Set([...pages, ...redirects.map((page) => page.file)]);
			const dropped = published.pages.filter((path) => !served.has(path));
			if (dropped.length)
				throw new Error(
					`This build would remove ${dropped.length} page(s) the published site serves: ${dropped.slice(0, 5).join(", ")}`,
				);
			// The sitemap lists the generated pages, including release pages and
			// prefixes, but no redirect page.
			writeFileSync(
				join(output, "sitemap.xml"),
				`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map((path) => `<url><loc>${new URL(servedPath(path).slice(1), config.siteUrl).href}</loc></url>`).join("")}</urlset>\n`,
			);
			writeFileSync(
				join(output, "robots.txt"),
				`User-agent: *\nAllow: /\nSitemap: ${new URL("sitemap.xml", config.siteUrl).href}\n`,
			);
			rmSync(content, { recursive: true });
			rmSync(templates, { recursive: true });
			const snapshot = encode({ schemaVersion: "1", files: inventory(output) });
			const snapshotSha256 = sha256(snapshot);
			writeFileSync(join(output, "snapshot.json"), snapshot, { flag: "wx" });
			const path = join(parent, `site.${snapshotSha256}`);
			symlinkSync(`${basename(stage)}/public`, path, "dir");
			installed = true;
			return {
				path,
				snapshotSha256,
				state: selection.state,
				current: index.current,
				checkedAt,
			};
		},
		() => {
			if (!installed) rmSync(stage, { recursive: true, force: true });
		},
	);
}
