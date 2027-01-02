import type { PageRegister } from "@geo-db/contracts";

/**
 * Every page geo-db.org has published, except release pages, which each build
 * keeps by reading the published site's own release index. A published page
 * stays published: never delete an entry. To rename or retire a page, move
 * its path to `redirects`, naming the page that replaces it; the build then
 * answers the old path with a redirect page. The build fails if a page here
 * is missing or a new page is not listed.
 */
export const publishedPages: PageRegister = {
	pages: [
		"/",
		"/docs/compare/",
		"/docs/formats/",
		"/docs/getting-started/",
		"/docs/methodology/",
		"/docs/privacy/",
		"/docs/sources/",
		"/docs/updates/",
		"/reports/",
	],
	redirects: {},
};
