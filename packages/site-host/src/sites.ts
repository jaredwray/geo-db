export const packageName = "@geo-db/site-host";

export const environments = ["development", "production"] as const;

export type Environment = (typeof environments)[number];

export const site = {
	packageDir: "packages/geo-db-site",
	assets: "./dist/public",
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

/** The site has no script. A browser must not run one. */
export const contentSecurityPolicy =
	"default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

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
	};
}

export function wranglerConfig() {
	return {
		name: site.workerName.development,
		compatibility_date: compatibilityDate,
		workers_dev: false,
		preview_urls: false,
		send_metrics: false,
		assets: {
			directory: site.assets,
			html_handling: "auto-trailing-slash",
			not_found_handling: "none",
		},
		env: {
			development: workerConfig("development"),
			production: workerConfig("production"),
		},
	};
}
