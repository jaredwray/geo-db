import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { sha256 } from "../src/files.js";

for (const theme of ["light", "dark"] as const) {
	for (const width of [390, 1440]) {
		test(`${theme} / ${width}: accessible pages, local links and accurate release states`, async ({
			page,
			request,
		}, info) => {
			await page.setViewportSize({ width, height: 1000 });
			await page.emulateMedia({ colorScheme: theme });
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(error.message));
			const external: string[] = [];
			await page.route("**/*", (route) => {
				if (new URL(route.request().url()).hostname !== "127.0.0.1") {
					external.push(route.request().url());
					return route.abort();
				}
				return route.continue();
			});
			for (const state of ["empty", "latest", "fallback", "pinned"]) {
				await page.goto(`/${state}/`);
				await expect(page).toHaveTitle("geo-db.org");
				await expect(page.locator("h1")).toContainText(
					"A location is an estimate",
				);
				if (state === "empty") {
					await expect(
						page.getByRole("heading", {
							name: "Downloads are not available yet",
						}),
					).toBeVisible();
					await expect(
						page.getByRole("link", { name: /^Download / }),
					).toHaveCount(0);
				} else {
					await expect(
						page.getByText(
							{
								latest: "Latest verified release",
								fallback: "Previous verified release",
								pinned: "Pinned release",
							}[state] as string,
							{ exact: true },
						),
					).toBeVisible();
					await expect(
						page.getByRole("link", { name: /^Download / }),
					).toHaveCount(3);
					await page
						.getByText("SHA-256 checksum", { exact: true })
						.first()
						.click();
					await expect(page.locator("details[open] code")).toHaveText(
						/^[a-f0-9]{64}$/,
					);
				}
				const paths = new Set([
					`/${state}/`,
					`/${state}/reports/index.html`,
					...[
						"getting-started",
						"formats",
						"methodology",
						"sources",
						"updates",
						"privacy",
					].map((name) => `/${state}/docs/${name}/`),
				]);
				const discovery = await (
					await request.get(`/${state}/releases.json`)
				).json();
				for (const release of discovery.releases)
					paths.add(`/${state}/${release.path}index.html`);
				for (const path of paths) {
					await page.goto(path);
					expect(
						await page.evaluate(
							() => document.documentElement.scrollWidth <= window.innerWidth,
						),
					).toBe(true);
					expect(await page.locator("h1").count()).toBe(1);
					expect(
						(
							await new AxeBuilder({ page })
								.withTags(["wcag2a", "wcag2aa", "wcag21aa", "best-practice"])
								.analyze()
						).violations,
					).toEqual([]);
					const links = await page
						.locator("a[href],link[rel=stylesheet],img[src]")
						.evaluateAll((elements) =>
							elements.map(
								(element) =>
									new URL(
										element.getAttribute("href") ??
											element.getAttribute("src") ??
											"",
										document.baseURI,
									).href,
							),
						);
					for (const link of new Set(links)) {
						if (link.startsWith("http://127.0.0.1:4187/"))
							expect((await request.get(link)).status(), link).toBe(200);
					}
				}
				await page.goto(`/${state}/`);
				await page.screenshot({
					path: info.outputPath(`${state}.png`),
					fullPage: true,
				});
				await page.keyboard.press("Tab");
				await expect(
					page.getByRole("link", { name: "Skip to content" }),
				).toBeFocused();
				await page.keyboard.press("Enter");
				await expect(page).toHaveURL(new RegExp(`/${state}/#content$`));
				await page.emulateMedia({ media: "print" });
				expect(
					await page
						.locator("body")
						.evaluate((body) => getComputedStyle(body).backgroundColor),
				).toBe("rgb(255, 255, 255)");
				await page.emulateMedia({ media: "screen" });
			}
			expect(errors).toEqual([]);
			expect(external).toEqual([]);
			expect(await page.context().cookies()).toEqual([]);
		});
	}
}
test("works with JavaScript disabled and returns real 404s", async ({
	browser,
	request,
}) => {
	const context = await browser.newContext({ javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto("http://127.0.0.1:4187/latest/");
	await page.getByRole("link", { name: "Read the quick start" }).click();
	await expect(
		page.getByRole("heading", { name: "Getting started", exact: true }),
	).toBeVisible();
	for (const path of ["missing", ".metadata/", "docula.config.json"])
		expect((await request.get(`/latest/${path}`)).status()).toBe(404);
	await context.close();
});
test("the production Worker shows the published release without a script", async ({
	page,
	request,
}) => {
	const origin = "http://127.0.0.1:4188";
	const errors: string[] = [];
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	const audit = async () => {
		expect(
			(
				await new AxeBuilder({ page })
					.withTags(["wcag2a", "wcag2aa", "wcag21aa", "best-practice"])
					.analyze()
			).violations,
		).toEqual([]);
		expect(await page.locator("script").count()).toBe(0);
	};
	const home = await page.goto(`${origin}/`);
	expect(home?.headers()).toMatchObject({
		"cache-control": "no-cache",
		"content-security-policy": expect.stringContaining("default-src 'none'"),
		"x-content-type-options": "nosniff",
	});
	await expect(
		page.getByText("Latest verified release", { exact: true }),
	).toBeVisible();
	await expect(page.getByRole("link", { name: /^Download / })).toHaveCount(3);
	await audit();
	// The Worker verifies the release metadata in the Cloudflare runtime.
	await page.getByRole("link", { name: /Read this release/ }).click();
	await expect(
		page.getByRole("heading", { name: "Release verification" }),
	).toBeVisible();
	await audit();
	await page.getByRole("link", { name: "Release archive" }).click();
	await expect(
		page.getByRole("heading", { name: "Release archive" }),
	).toBeVisible();
	await audit();
	expect((await request.get(`${origin}/docs/formats/`)).status()).toBe(200);
	// A later build reads these two files with `publishedSite`. They must agree.
	const snapshot = await (await request.get(`${origin}/snapshot.json`)).json();
	const releases = await request.get(`${origin}/releases.json`, {
		maxRedirects: 0,
	});
	expect(releases.status()).toBe(200);
	expect(snapshot.files).toContainEqual(
		expect.objectContaining({
			path: "releases.json",
			sha256: sha256(await releases.body()),
		}),
	);
	expect((await request.get(`${origin}/reports/releases/x/`)).status()).toBe(
		404,
	);
	expect(errors).toEqual([]);
});
