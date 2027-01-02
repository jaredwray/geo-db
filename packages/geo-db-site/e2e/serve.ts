/** Loopback-only synthetic browser fixtures; never used for production hosting. */
import {
	cpSync,
	createReadStream,
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { latestReleaseSchema } from "@geo-db/contracts";
import { unstable_startWorker } from "wrangler";
import { encode } from "../../geoip-db/src/publish/records.js";
import { updateReleaseIndex } from "../../geoip-db/src/publish/release-index.js";
import { commit, releaseFixture } from "../../geoip-db/test/publish/fixture.js";
import { headersDocument } from "../../site-host/src/sites.js";
import production from "../config/production.json";
import results from "../results/comparison.json";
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

// The production Worker in the Cloudflare runtime, with the production configuration
// and headers. Its release origin has only the synthetic release.
fixture.store.set("latest.json", encode(latest));
await updateReleaseIndex(fixture.store, latest);
fixture.store.set(
	`releases/${pin.releaseId}/comparison.json`,
	encode({ ...results, assessedAt: "2030-01-15T12:00:00Z" }),
);
const site = await buildSite(production, root, "2026-09-22T17:00:00Z");
const assets = join(root, "live");
cpSync(site.path, assets, { recursive: true, dereference: true });
writeFileSync(join(assets, "_headers"), headersDocument("production"));
await unstable_startWorker({
	config: fileURLToPath(new URL("../wrangler.json", import.meta.url)),
	env: "production",
	assets,
	bindings: {
		RELEASE_ORIGIN: { type: "plain_text", value: "https://releases.example/" },
	},
	dev: {
		server: { hostname: "127.0.0.1", port: 4188 },
		inspector: false,
		outboundService: (request: Request) => {
			const key = new URL(request.url).pathname.slice(1);
			const object = fixture.store.objects.get(key);
			return object
				? new Response(new Uint8Array(object.bytes), {
						headers: { etag: object.etag },
					})
				: new Response("Not found", { status: 404 });
		},
	},
}).then((worker) => worker.ready);

const types: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".css": "text/css",
	".js": "text/javascript",
	".svg": "image/svg+xml",
	".png": "image/png",
	".json": "application/json",
	".xml": "application/xml",
	".txt": "text/plain",
	".woff2": "font/woff2",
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
