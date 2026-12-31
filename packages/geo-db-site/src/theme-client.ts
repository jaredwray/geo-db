/**
 * The theme choice of the visitor. Each page of the site reads this file before it paints.
 * The build removes the types, removes `export`, and starts `startTheme`.
 * This file has no import, because a browser reads it as one classic script.
 */
export function startTheme(view: Window) {
	const { document } = view;
	const root = document.documentElement;
	const colors = 'meta[name="theme-color"]';
	const apply = (theme: string) => {
		root.dataset.theme = theme;
		// The browser uses this color for its own controls.
		for (const color of document.querySelectorAll<HTMLMetaElement>(colors)) {
			const { scheme } = color.dataset;
			if (theme === "system") color.media = `(prefers-color-scheme: ${scheme})`;
			else color.media = scheme === theme ? "all" : "not all";
		}
	};
	const show = () => {
		const saved = /(?:^|; )theme=(light|dark)(?:;|$)/.exec(document.cookie);
		const theme = saved?.[1] ?? "system";
		apply(theme);
		const choice = document.querySelector<HTMLInputElement>(
			`.theme [value="${theme}"]`,
		);
		if (choice) choice.checked = true;
	};
	show();
	// The control does not exist until the browser reads all of the page.
	document.addEventListener("DOMContentLoaded", show);
	// The Back button can show an old copy of a page with a different theme.
	view.addEventListener("pageshow", show);
	document.addEventListener("change", (event) => {
		const { name, value } = event.target as HTMLInputElement;
		if (name !== "theme") return;
		document.cookie = `theme=${value}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
		apply(value);
	});
}
