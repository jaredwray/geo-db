import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { sha256 } from "../src/files.js";

/** Wait for the animations that end. The text of the home page appears with one. */
const settle = (page: Page) =>
	page.evaluate(() =>
		Promise.all(
			document
				.getAnimations()
				.filter(
					(animation) =>
						animation.timeline === document.timeline &&
						animation.effect?.getComputedTiming().endTime !== Infinity,
				)
				.map((animation) => animation.finished),
		),
	);
const movingParts = (page: Page) =>
	page.evaluate(
		() =>
			document
				.getAnimations()
				.filter(
					(animation) =>
						animation.playState === "running" &&
						animation.effect?.getComputedTiming().endTime === Infinity,
				).length,
	);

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
				await expect(page).toHaveTitle(
					"Free IP geolocation databases for IPv4 and IPv6 · Geo DB",
				);
				await expect(page.locator("h1")).toContainText(
					"IP geolocation. Open by design.",
				);
				if (state === "empty") {
					await expect(
						page.getByRole("heading", {
							name: "No releases yet",
						}),
					).toBeVisible();
					await expect(
						page.getByRole("link", { name: /^Download / }),
					).toHaveCount(0);
				} else {
					await expect(
						page.getByText(
							{
								latest: "Current release",
								fallback: "Earlier release",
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
						"compare",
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
					await settle(page);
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
				await settle(page);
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
test("a visitor selects a theme, and each page keeps it", async ({
	page,
}, info) => {
	const color = () =>
		page
			.locator("body")
			.evaluate((body) => getComputedStyle(body).backgroundColor);
	const [white, black] = ["rgb(255, 255, 255)", "rgb(0, 0, 0)"];
	const choice = (name: string) =>
		page.getByRole("group", { name: "Color theme" }).getByLabel(name);
	const cookie = async () =>
		(await page.context().cookies()).map(({ name, value, path }) => ({
			name,
			value,
			path,
		}));
	await page.emulateMedia({ colorScheme: "light" });
	await page.goto("/latest/");
	await expect(choice("System")).toBeChecked();
	expect(await color()).toBe(white);
	await page.emulateMedia({ colorScheme: "dark" });
	expect(await color()).toBe(black);
	expect(await cookie()).toEqual([]);

	await page.emulateMedia({ colorScheme: "light" });
	await choice("Dark").check();
	expect(await color()).toBe(black);
	expect(await cookie()).toEqual([{ name: "theme", value: "dark", path: "/" }]);
	await settle(page);
	await page.screenshot({ path: info.outputPath("dark.png") });
	for (const path of ["docs/privacy/", "reports/index.html"]) {
		await page.goto(`/latest/${path}`);
		await expect(choice("Dark")).toBeChecked();
		expect(await color()).toBe(black);
		await page.screenshot({
			path: info.outputPath(`${path.split("/")[0]}.png`),
		});
	}
	await page.getByRole("rowheader").getByRole("link").first().click();
	await expect(choice("Dark")).toBeChecked();
	expect(await color()).toBe(black);

	// A visitor can also use the arrow keys.
	await choice("Dark").focus();
	await page.keyboard.press("ArrowLeft");
	await expect(choice("Light")).toBeChecked();
	await page.emulateMedia({ colorScheme: "dark" });
	expect(await color()).toBe(white);
	await page.goBack();
	await expect(choice("Light")).toBeChecked();
	expect(await color()).toBe(white);
	await choice("System").check();
	expect(await color()).toBe(black);
	expect(await cookie()).toEqual([
		{ name: "theme", value: "system", path: "/" },
	]);
});
test("works with JavaScript disabled and returns real 404s", async ({
	browser,
	request,
}) => {
	const context = await browser.newContext({ javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto("http://127.0.0.1:4187/latest/");
	await expect(page.locator(".theme")).toBeHidden();
	await page.getByRole("link", { name: "Follow the setup guide" }).click();
	await expect(
		page.getByRole("heading", {
			name: "Getting started with IP lookups",
			exact: true,
		}),
	).toBeVisible();
	for (const path of ["missing", ".metadata/", "docula.config.json"])
		expect((await request.get(`/latest/${path}`)).status()).toBe(404);
	await context.close();
});
test("the globe turns, and a visitor can turn it by hand or stop it", async ({
	page,
}) => {
	const turn = () =>
		page
			.locator(".globe-land")
			.evaluate((globe) => getComputedStyle(globe).transform);
	await page.goto("/empty/");
	await settle(page);
	const first = await turn();
	await expect.poll(turn).not.toBe(first);
	expect(await movingParts(page)).toBeGreaterThan(0);
	const angle = () =>
		page.locator(".globe-land").evaluate((globe) => {
			const matrix = new DOMMatrix(getComputedStyle(globe).transform);
			return (Math.atan2(-matrix.m13, matrix.m11) * 180) / Math.PI;
		});
	const box = await page.locator(".stage").boundingBox();
	if (!box) throw new Error("The globe has no box");
	const [x, y] = [box.x + box.width / 2, box.y + box.height * 0.6];
	await page.mouse.move(x, y);
	await page.mouse.down();
	const before = await angle();
	await page.mouse.move(x + box.width / 6, y, { steps: 8 });
	const turned = () =>
		angle().then((now) => (((now - before) % 360) + 360) % 360);
	await expect.poll(turned).toBeGreaterThan(15);
	expect(await turned()).toBeLessThan(90);
	await page.mouse.up();
	await page.getByLabel("Pause animation").check();
	await expect.poll(() => movingParts(page)).toBe(0);
	// A visitor who asks the system for less motion gets a globe that does not move.
	await page.getByLabel("Pause animation").uncheck();
	await page.emulateMedia({ reducedMotion: "reduce" });
	await expect.poll(() => movingParts(page)).toBe(0);
	await expect(page.getByLabel("Pause animation")).toBeHidden();
	await expect(page.locator(".globe-land svg").first()).toBeAttached();
});
test("the pages use the fonts of the site", async ({ page }) => {
	for (const path of ["/latest/", "/latest/reports/index.html"]) {
		await page.goto(path);
		const loaded = await page.evaluate(async () => {
			await document.fonts.ready;
			return [...document.fonts]
				.filter((font) => font.status === "loaded")
				.map((font) => font.family.replaceAll('"', ""));
		});
		expect(new Set(loaded)).toEqual(new Set(["Geist", "Geist Mono"]));
	}
});
test("the production Worker shows the published release under the content policy", async ({
	page,
	request,
}) => {
	const origin = "http://127.0.0.1:4188";
	const errors: string[] = [];
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	const audit = async (scripts: number) => {
		await settle(page);
		expect(
			(
				await new AxeBuilder({ page })
					.withTags(["wcag2a", "wcag2aa", "wcag21aa", "best-practice"])
					.analyze()
			).violations,
		).toEqual([]);
		expect(await page.locator("script").count()).toBe(scripts);
	};
	const home = await page.goto(`${origin}/`);
	expect(home?.headers()).toMatchObject({
		"cache-control": "no-cache",
		"content-security-policy": expect.stringContaining("default-src 'none'"),
		"x-content-type-options": "nosniff",
	});
	await expect(
		page.getByText("Current release", { exact: true }),
	).toBeVisible();
	await expect(page.getByRole("link", { name: /^Download / })).toHaveCount(3);
	await audit(2);
	// The Worker verifies the release metadata in the Cloudflare runtime.
	await page.getByRole("link", { name: /View release report/ }).click();
	await expect(
		page.getByRole("heading", { name: "Technical details" }),
	).toBeVisible();
	await audit(1);
	await page.getByRole("link", { name: "All releases" }).click();
	await expect(
		page.getByRole("heading", { name: "All releases" }),
	).toBeVisible();
	await audit(1);
	// The Worker replaces the results in the static guide.
	await page.goto(`${origin}/docs/compare/`);
	await expect(page.getByText("Tested Jan 15, 2030 UTC")).toBeVisible();
	await audit(1);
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
test("each type of page lets Cloudflare Web Analytics run and send its data", async ({
	page,
}) => {
	const origin = "http://127.0.0.1:4188";
	const script = "https://static.cloudflareinsights.com/beacon.min.js/test";
	await page.route(script, (route) =>
		route.fulfill({
			contentType: "text/javascript",
			headers: { "access-control-allow-origin": "*" },
			body: 'fetch("/cdn-cgi/rum", { method: "POST" });',
		}),
	);
	await page.route(`${origin}/cdn-cgi/rum`, (route) =>
		route.fulfill({ status: 204 }),
	);
	await page.goto(`${origin}/`);
	const report = await page
		.getByRole("link", { name: /View release report/ })
		.getAttribute("href");
	for (const path of ["/", "/docs/privacy/", "/reports/", report as string]) {
		await page.goto(new URL(path, origin).href);
		// Cloudflare adds this element to the hosted pages.
		const data = page.waitForResponse(`${origin}/cdn-cgi/rum`);
		await page.addScriptTag({ url: script, type: "module" });
		expect((await data).status()).toBe(204);
	}
});
