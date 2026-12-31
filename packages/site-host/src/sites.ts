export const packageName = "@geo-db/site-host";

export const environments = ["development", "production"] as const;

export type Environment = (typeof environments)[number];

export const site = {
	packageDir: "packages/geo-db-site",
	assets: "./dist/public",
	worker: "./src/worker/index.ts",
	releaseOrigin: "https://download.geo-db.org/",
	workerName: {
		development: "geo-db-site-development",
		production: "geo-db-site",
	},
	hostname: {
		development: "dev.geo-db.org",
		production: "geo-db.org",
	},
} as const;

export const compatibilityDate = "2026-10-24";

export const assetIgnore = "**/.DS_Store\n**/.git\n**/node_modules\n";

/** The motion of the home page. */
export const motionScript = '<script type="module" src="/site.js"></script>';

/** The theme choice of the visitor, for all pages. */
export const themeScript = '<script src="/theme.js"></script>';

/** The scripts of the site. A page must not have a different script. */
export const siteScripts = [motionScript, themeScript];

/** A browser runs only the script files of the site. It does not run a script in a page. */
export const contentSecurityPolicy =
	"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function environmentName(value: string): Environment {
	if ((environments as readonly string[]).includes(value))
		return value as Environment;
	throw new Error("The environment must be development or production.");
}

export function headersDocument(environment: Environment): string {
	return [
		"/*",
		"  X-Content-Type-Options: nosniff",
		"  Referrer-Policy: strict-origin-when-cross-origin",
		`  Content-Security-Policy: ${contentSecurityPolicy}`,
		"  Cache-Control: no-cache",
		// Search engines must list only the production site.
		...(environment === "development" ? ["  X-Robots-Tag: noindex"] : []),
		"",
	].join("\n");
}

function workerConfig(environment: Environment) {
	return {
		name: site.workerName[environment],
		workers_dev: false,
		preview_urls: false,
		routes: [{ pattern: site.hostname[environment], custom_domain: true }],
		vars: { RELEASE_ORIGIN: site.releaseOrigin },
	};
}

export function wranglerConfig() {
	return {
		name: site.workerName.development,
		main: site.worker,
		compatibility_date: compatibilityDate,
		// The Worker reads the release domain through the same path as a visitor.
		compatibility_flags: ["global_fetch_strictly_public"],
		workers_dev: false,
		preview_urls: false,
		send_metrics: false,
		assets: {
			directory: site.assets,
			binding: "ASSETS",
			// The Worker adds the current release to these pages. The other pages are static.
			run_worker_first: ["/", "/reports/", "/reports/releases/*"],
			html_handling: "auto-trailing-slash",
			not_found_handling: "none",
		},
		env: {
			development: workerConfig("development"),
			production: workerConfig("production"),
		},
	};
}
