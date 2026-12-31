import { expect, it } from "vitest";
import { startTheme } from "../src/theme-client.js";

/** Only the parts of the browser that the script uses. e2e/site.spec.ts uses a real browser. */
function open(cookie = "") {
	// A browser clears the other choices of the group.
	let checked: string | undefined;
	const choice = (value: string) => ({
		set checked(_: true) {
			checked = value;
		},
	});
	const colors = ["light", "dark"].map((scheme) => ({
		dataset: { scheme },
		media: "",
	}));
	const root = { dataset: {} as Record<string, string> };
	let parsed = false;
	const document = Object.assign(new EventTarget(), {
		cookie,
		documentElement: root,
		querySelectorAll: () => colors,
		querySelector: (selector: string) =>
			parsed ? choice(selector.split('"')[1] as string) : null,
	});
	const view = Object.assign(new EventTarget(), { document });
	startTheme(view as unknown as Window);
	return {
		document,
		view,
		theme: () => root.dataset.theme,
		media: () => colors.map((color) => color.media),
		checked: () => checked,
		finish: () => {
			parsed = true;
			document.dispatchEvent(new Event("DOMContentLoaded"));
		},
		change: (target: { name: string; value: string }) =>
			document.dispatchEvent(
				Object.defineProperty(new Event("change"), "target", { value: target }),
			),
	};
}

it.each([
	["", "system"],
	["theme=system", "system"],
	["theme=blue", "system"],
	["theme=darker", "system"],
	["other-theme=dark", "system"],
	["theme=light", "light"],
	["first=1; theme=dark; last=2", "dark"],
])(
	"reads the cookie '%s' as %s, before the control exists",
	(cookie, theme) => {
		const page = open(cookie);
		expect(page.theme()).toBe(theme);
		page.finish();
		expect(page.checked()).toBe(theme);
		expect(page.document.cookie).toBe(cookie);
	},
);

it("saves the choice for one year and gives the browser the same color", () => {
	const page = open();
	page.finish();
	const system = [
		"(prefers-color-scheme: light)",
		"(prefers-color-scheme: dark)",
	];
	expect(page.media()).toEqual(system);
	for (const [value, media] of [
		["dark", ["not all", "all"]],
		["light", ["all", "not all"]],
		["system", system],
	] as const) {
		page.change({ name: "theme", value });
		expect(page.theme()).toBe(value);
		expect(page.media()).toEqual(media);
		expect(page.document.cookie).toBe(
			`theme=${value}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`,
		);
	}
});

it("ignores the other controls of the page", () => {
	const page = open();
	page.change({ name: "", value: "on" });
	expect([page.theme(), page.document.cookie]).toEqual(["system", ""]);
});

it("reads the cookie again when the browser shows an old copy of the page", () => {
	const page = open();
	page.finish();
	page.document.cookie = "theme=dark";
	page.view.dispatchEvent(new Event("pageshow"));
	expect([page.theme(), page.checked()]).toEqual(["dark", "dark"]);
});
