import { execFileSync } from "node:child_process";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
	assertInsideRepository,
	prepareSite,
	sourceDirectory,
} from "../src/prepare.js";
import {
	assetIgnore,
	headersDocument,
	motionScript,
	themeScript,
} from "../src/sites.js";

const directories: string[] = [];

function root(): string {
	const directory = mkdtempSync(join(tmpdir(), "site-host-"));
	directories.push(directory);
	return directory;
}

afterEach(() => {
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function page(directory: string, body = "page"): void {
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, "index.html"), body);
}

it("rejects an asset directory outside the repository", () => {
	const repo = root();
	expect(() => assertInsideRepository(repo, repo)).toThrow(
		"The asset directory must stay inside the repository.",
	);
	expect(() => assertInsideRepository(repo, join(repo, "..", "other"))).toThrow(
		"The asset directory must stay inside the repository.",
	);
	expect(() => assertInsideRepository(repo, `${repo}-other`)).toThrow(
		"The asset directory must stay inside the repository.",
	);
	expect(() =>
		assertInsideRepository(repo, join(repo, "packages", "geo-db-site")),
	).not.toThrow();
});

it("copies a site, drops hidden files, and writes the environment headers", () => {
	const repo = root();
	const source = join(repo, "source");
	page(source, "home");
	writeFileSync(join(source, ".secret"), "no");
	mkdirSync(join(source, ".git"));
	writeFileSync(join(source, ".git", "config"), "no");
	mkdirSync(join(source, "docs"));
	writeFileSync(join(source, "docs", "index.html"), "guide");
	writeFileSync(join(source, "docs", ".hidden"), "no");
	writeFileSync(join(source, "keep.txt"), "yes");
	writeFileSync(join(source, "target.txt"), "linked");
	symlinkSync(join(source, "target.txt"), join(source, "note.txt"));
	const extra = join(source, "extra");
	mkdirSync(extra);
	writeFileSync(join(extra, "page.txt"), "extra");
	symlinkSync(extra, join(source, "linked-dir"));

	const destination = prepareSite({
		repoRoot: repo,
		environment: "production",
		source,
	});

	expect(destination).toBe(
		join(repo, "packages", "geo-db-site", "dist", "public"),
	);
	expect(readFileSync(join(destination, "index.html"), "utf8")).toBe("home");
	expect(readFileSync(join(destination, "docs", "index.html"), "utf8")).toBe(
		"guide",
	);
	expect(readFileSync(join(destination, "keep.txt"), "utf8")).toBe("yes");
	expect(readFileSync(join(destination, "note.txt"), "utf8")).toBe("linked");
	expect(lstatSync(join(destination, "note.txt")).isSymbolicLink()).toBe(false);
	expect(
		readFileSync(join(destination, "linked-dir", "page.txt"), "utf8"),
	).toBe("extra");
	expect(lstatSync(join(destination, "linked-dir")).isSymbolicLink()).toBe(
		false,
	);
	expect(readFileSync(join(destination, "_headers"), "utf8")).toBe(
		headersDocument("production"),
	);
	expect(readFileSync(join(destination, ".assetsignore"), "utf8")).toBe(
		assetIgnore,
	);
	for (const hidden of [".secret", ".git", join("docs", ".hidden")])
		expect(() => lstatSync(join(destination, hidden))).toThrow();

	prepareSite({
		repoRoot: repo,
		environment: "development",
		source: destination,
	});
	expect(readFileSync(join(destination, "_headers"), "utf8")).toBe(
		headersDocument("development"),
	);
	expect(readFileSync(join(destination, "index.html"), "utf8")).toBe("home");

	const replacement = join(repo, "replacement");
	page(replacement, `${themeScript}${motionScript}next`);
	prepareSite({
		repoRoot: repo,
		environment: "production",
		source: replacement,
	});
	expect(readFileSync(join(destination, "index.html"), "utf8")).toBe(
		`${themeScript}${motionScript}next`,
	);
});

it.each([
	["index.html", "<script>run()</script>"],
	["docs/index.html", '<p>text</p><SCRIPT src="/app.js"></SCRIPT>'],
	["index.html", `${themeScript}<script>run()</script>`],
	[
		"index.html",
		'<script type="module" src="https://other.example/site.js"></script>',
	],
])("rejects a script in %s", (path, body) => {
	const repo = root();
	const source = join(repo, "source");
	page(source);
	mkdirSync(join(source, "docs"));
	writeFileSync(join(source, path), body);
	expect(() =>
		prepareSite({ repoRoot: repo, environment: "production", source }),
	).toThrow("The site cannot contain a script in a page or an unknown script.");
});

it("copies the directory named by a build receipt", () => {
	const repo = root();
	const stage = join(repo, "stage", "public");
	page(stage, "snapshot");
	const link = join(repo, "site.digest");
	symlinkSync(stage, link);
	const receipt = join(repo, "result.json");
	writeFileSync(receipt, JSON.stringify({ path: "site.digest" }));

	const destination = prepareSite({
		repoRoot: repo,
		environment: "development",
		source: receipt,
	});

	expect(readFileSync(join(destination, "index.html"), "utf8")).toBe(
		"snapshot",
	);
	expect(readFileSync(join(destination, "_headers"), "utf8")).toContain(
		"default-src 'none'",
	);
});

it("rejects a source cycle or a file that is not regular", () => {
	const repo = root();
	const source = join(repo, "source");
	page(source);
	symlinkSync(source, join(source, "loop"));
	expect(() =>
		prepareSite({
			repoRoot: repo,
			environment: "production",
			source,
		}),
	).toThrow("The site source contains a link cycle.");

	const piped = join(repo, "piped");
	page(piped);
	execFileSync("mkfifo", [join(piped, "pipe")]);
	expect(() =>
		prepareSite({
			repoRoot: repo,
			environment: "production",
			source: piped,
		}),
	).toThrow("The site source contains a file that is not regular.");

	const linked = join(repo, "linked");
	page(linked);
	const hold = join(linked, "z-hold");
	mkdirSync(hold);
	const pipe = join(hold, "pipe");
	execFileSync("mkfifo", [pipe]);
	symlinkSync(pipe, join(linked, "a-link"));
	expect(() =>
		prepareSite({
			repoRoot: repo,
			environment: "production",
			source: linked,
		}),
	).toThrow("The site source contains a link that is not a file.");

	const escaped = join(repo, "escaped");
	page(escaped);
	const secret = join(repo, "secret.txt");
	writeFileSync(secret, "secret");
	symlinkSync(secret, join(escaped, "secret.txt"));
	expect(() =>
		prepareSite({
			repoRoot: repo,
			environment: "production",
			source: escaped,
		}),
	).toThrow("The site source contains a link outside the source.");
});

it("rejects a source that would copy the repository or the asset directory", () => {
	const repo = root();
	expect(() =>
		prepareSite({
			repoRoot: repo,
			environment: "production",
			source: repo,
		}),
	).toThrow("The site source must not contain the repository.");

	const packageDir = join(repo, "packages", "geo-db-site");
	mkdirSync(packageDir, { recursive: true });
	writeFileSync(join(packageDir, "index.html"), "package");
	expect(() =>
		prepareSite({
			repoRoot: repo,
			environment: "production",
			source: packageDir,
		}),
	).toThrow("The site source must not contain the asset directory.");
});

it("requires a real index.html", () => {
	const repo = root();
	const empty = join(repo, "empty");
	mkdirSync(empty);
	expect(() =>
		prepareSite({
			repoRoot: repo,
			environment: "production",
			source: empty,
		}),
	).toThrow("The asset directory has no index.html.");

	const directory = join(repo, "bad-index");
	mkdirSync(directory);
	mkdirSync(join(directory, "index.html"));
	expect(() =>
		prepareSite({
			repoRoot: repo,
			environment: "production",
			source: directory,
		}),
	).toThrow("The asset directory has no index.html.");
});

it.each([
	["missing", (directory: string) => join(directory, "absent")],
	[
		"notes",
		(directory: string) => {
			const file = join(directory, "notes.txt");
			writeFileSync(file, "text");
			return file;
		},
	],
	[
		"fifo",
		(directory: string) => {
			const file = join(directory, "pipe");
			execFileSync("mkfifo", [file]);
			return file;
		},
	],
	[
		"broken",
		(directory: string) => {
			const file = join(directory, "broken.json");
			writeFileSync(file, "{");
			return file;
		},
	],
	[
		"null",
		(directory: string) => {
			const file = join(directory, "null.json");
			writeFileSync(file, "null");
			return file;
		},
	],
	[
		"array",
		(directory: string) => {
			const file = join(directory, "array.json");
			writeFileSync(file, "[]");
			return file;
		},
	],
	[
		"number",
		(directory: string) => {
			const file = join(directory, "number.json");
			writeFileSync(file, "1");
			return file;
		},
	],
	[
		"empty path",
		(directory: string) => {
			const file = join(directory, "empty.json");
			writeFileSync(file, JSON.stringify({ path: "" }));
			return file;
		},
	],
	[
		"path type",
		(directory: string) => {
			const file = join(directory, "type.json");
			writeFileSync(file, JSON.stringify({ path: 1 }));
			return file;
		},
	],
	[
		"missing path",
		(directory: string) => {
			const file = join(directory, "missing.json");
			writeFileSync(file, JSON.stringify({ path: "absent" }));
			return file;
		},
	],
	[
		"file path",
		(directory: string) => {
			const target = join(directory, "file.html");
			writeFileSync(target, "file");
			const file = join(directory, "file.json");
			writeFileSync(file, JSON.stringify({ path: "file.html" }));
			return file;
		},
	],
])("rejects a %s source", (_label, make) => {
	const directory = root();
	expect(() => sourceDirectory(make(directory))).toThrow(
		/site (source|receipt)/,
	);
});
