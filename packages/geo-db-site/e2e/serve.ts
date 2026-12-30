/** Loopback-only synthetic browser fixtures; never used for production hosting. */
import {
	createReadStream,
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { latestReleaseSchema } from "@geo-db/contracts";
import { commit, releaseFixture } from "../../geoip-db/test/publish/fixture.js";
import { buildSite } from "../src/build.js";
import type { SiteConfig } from "../src/config.js";

const root = mkdtempSync(join(tmpdir(), "geo-db-browser-"));
const cleanup = () => rmSync(root, { recursive: true, force: true });
process.once("exit", cleanup);
process.once("SIGTERM", () => process.exit(0));
process.once("SIGINT", () => process.exit(0));
mkdirSync(join(root, "fixture"));
const fixture = await releaseFixture(join(root, "fixture"));
const pin = commit(fixture);
const latest = latestReleaseSchema.parse({
	schemaVersion: "2",
	publicationId: "site-test",
	...pin,
	manifestKey: `releases/${pin.releaseId}/manifest.json`,
	order: fixture.manifest.order,
	publishedAt: "2026-09-22T16:00:00Z",
	previousReleaseId: null,
	action: "publish",
	reason: null,
});
const sites = new Map<string, string>();
for (const state of ["empty", "latest", "fallback", "pinned"]) {
	const config: SiteConfig = {
		schemaVersion: "1",
		siteUrl: `https://geo-db.org/${state}/`,
		origin: state === "empty" ? null : "https://releases.example/",
		publishedSite: null,
		discoverLatest: ["latest", "fallback"].includes(state),
		fallback: state === "empty" ? null : pin,
		archive: [],
	};
	const site = await buildSite(config, root, "2026-09-22T17:00:00Z", {
		reader: fixture.store,
		discover: async () => {
			if (state === "fallback") throw new Error("Synthetic unavailable origin");
			return latest;
		},
	});
	sites.set(state, site.path);
}
const types: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".css": "text/css",
	".svg": "image/svg+xml",
	".png": "image/png",
	".json": "application/json",
	".xml": "application/xml",
	".txt": "text/plain",
};
createServer((request, response) => {
	try {
		const url = new URL(request.url ?? "/", "http://127.0.0.1:4187");
		const [, state, ...rest] = decodeURIComponent(url.pathname).split("/");
		const directory = sites.get(state);
		if (!directory) throw new Error("Unknown fixture");
		const path = resolve(
			directory,
			rest.join("/"),
			url.pathname.endsWith("/") ? "index.html" : "",
		);
		if (!path.startsWith(`${directory}${sep}`) || !statSync(path).isFile())
			throw new Error("Not found");
		response.writeHead(200, {
			"Content-Type": types[extname(path)] ?? "application/octet-stream",
		});
		createReadStream(path).pipe(response);
	} catch {
		response.writeHead(404);
		response.end("Not found");
	}
}).listen(4187, "127.0.0.1");
