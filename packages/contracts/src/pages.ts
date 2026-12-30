import { z } from "zod";

const pagePath = z
	.string()
	.regex(
		/^\/(?:[\w-][\w.-]*\/)*(?:[\w-][\w.-]*\.html)?$/,
		"A page path starts with /, has plain segments and ends in / or .html",
	)
	.refine(
		(path) => !path.endsWith("/index.html"),
		"Name a directory page by its directory, ending in /",
	);

/**
 * Every page a site has published, by its path from the site root. A
 * published page stays published: never delete an entry. When a page is
 * renamed or retired, move its path to `redirects`, naming the page that
 * replaces it, and the build answers the old path with a redirect page.
 */
export const pageRegisterSchema = z
	.strictObject({
		pages: z.array(pagePath),
		redirects: z.record(pagePath, pagePath),
	})
	.refine(
		(register) => new Set(register.pages).size === register.pages.length,
		"Register each page once",
	)
	.refine(
		(register) =>
			Object.keys(register.redirects).every(
				(from) => !register.pages.includes(from),
			),
		"A redirected path cannot also be a page",
	)
	.refine(
		(register) =>
			Object.values(register.redirects).every((to) =>
				register.pages.includes(to),
			),
		"A redirect must lead to a registered page",
	);
export type PageRegister = z.input<typeof pageRegisterSchema>;

/**
 * The path a generated HTML file is served at: `docs/a/index.html` is
 * `/docs/a/`. The file's path may use Windows separators, as `readdir` gives.
 */
export const servedPath = (file: string) =>
	`/${file.replaceAll("\\", "/").replace(/(^|\/)index\.html$/, "$1")}`;

/**
 * Check one build against its site's register, and return the redirect pages
 * the build must add. Every registered page must be generated, so a build
 * cannot drop one, and every generated page must be registered, so a new
 * page is kept from then on. `generated` lists the build's page paths, and
 * `siteUrl` is the site's public base URL, ending in /.
 */
export function keepPublishedPages(
	input: PageRegister,
	generated: readonly string[],
	siteUrl: string,
) {
	const register = pageRegisterSchema.parse(input);
	const base = new URL(siteUrl);
	if (!base.pathname.endsWith("/")) throw new Error("A site URL must end in /");
	const built = new Set(generated);
	const registered = new Set(register.pages);
	const missing = register.pages.filter((page) => !built.has(page));
	const unregistered = generated.filter((page) => !registered.has(page));
	const problems: string[] = [];
	if (missing.length)
		problems.push(
			`Registered pages were not generated: ${missing.join(", ")}. A published page stays published: restore each one, or redirect it to the page that replaces it.`,
		);
	if (unregistered.length)
		problems.push(
			`Generated pages are not registered: ${unregistered.join(", ")}. Register each one, so it stays published.`,
		);
	if (problems.length) throw new Error(problems.join(" "));
	return Object.entries(register.redirects).map(([from, to]) => ({
		file: `${from.slice(1)}${from.endsWith("/") ? "index.html" : ""}`,
		html: redirectPage(new URL(to.slice(1), base)),
	}));
}

const escapeHtml = (value: string) =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");

/** An instant redirect that works on any static host, with a link for readers. */
function redirectPage(target: URL) {
	const href = escapeHtml(target.href);
	const path = escapeHtml(target.pathname);
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page moved</title><link rel="canonical" href="${href}"><meta http-equiv="refresh" content="0; url=${path}"></head><body><main><h1>Page moved</h1><p>This page is now at <a href="${path}">${href}</a>.</p></main></body></html>\n`;
}
