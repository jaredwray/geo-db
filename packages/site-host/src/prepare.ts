import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
	assetIgnore,
	type Environment,
	headersDocument,
	site,
	siteScripts,
} from "./sites.js";

export function repositoryRoot(): string {
	return fileURLToPath(new URL("../../..", import.meta.url));
}

export function assetDirectory(repoRoot: string): string {
	return resolve(repoRoot, site.packageDir, site.assets);
}

function pathInside(parent: string, child: string): string | null {
	const root = resolve(parent);
	const target = resolve(child);
	if (target === root) return "";
	const prefix = `${root}${sep}`;
	if (!target.startsWith(prefix)) return null;
	return target.slice(prefix.length);
}

export function assertInsideRepository(
	repoRoot: string,
	directory: string,
): void {
	const relativePath = pathInside(repoRoot, directory);
	if (relativePath === null || relativePath === "")
		throw new Error("The asset directory must stay inside the repository.");
}

function contains(parent: string, child: string): boolean {
	return pathInside(parent, child) !== null;
}

function receiptDirectory(receiptPath: string, path: unknown): string {
	if (typeof path !== "string" || path === "")
		throw new Error("The site receipt has no path.");
	const directory = resolve(dirname(receiptPath), path);
	if (!existsSync(directory) || !statSync(directory).isDirectory())
		throw new Error("The site receipt path is not a directory.");
	return realpathSync(directory);
}

export function sourceDirectory(source: string): string {
	const resolved = resolve(source);
	if (!existsSync(resolved)) throw new Error("The site source does not exist.");
	const sourceStat = statSync(resolved);
	if (sourceStat.isDirectory()) return realpathSync(resolved);
	if (!sourceStat.isFile() || !resolved.endsWith(".json"))
		throw new Error("The site source must be a directory or a receipt.");
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(resolved, "utf8"));
	} catch {
		throw new Error("The site receipt must be JSON.");
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
		throw new Error("The site receipt has no path.");
	return receiptDirectory(resolved, (parsed as { path?: unknown }).path);
}

function assertInsideSource(root: string, path: string): string {
	const real = realpathSync(path);
	if (!contains(root, real))
		throw new Error("The site source contains a link outside the source.");
	return real;
}

function copyTree(
	from: string,
	to: string,
	stack: Set<string>,
	root: string,
): void {
	const real = assertInsideSource(root, from);
	if (stack.has(real))
		throw new Error("The site source contains a link cycle.");
	stack.add(real);
	mkdirSync(to, { recursive: true });
	try {
		for (const entry of readdirSync(from, { withFileTypes: true })) {
			const source = join(from, entry.name);
			const target = join(to, entry.name);
			if (entry.isSymbolicLink()) {
				assertInsideSource(root, source);
				const followed = statSync(source);
				if (followed.isDirectory()) copyTree(source, target, stack, root);
				else if (followed.isFile()) copyFileSync(source, target);
				else
					throw new Error(
						"The site source contains a link that is not a file.",
					);
				continue;
			}
			if (entry.isDirectory()) copyTree(source, target, stack, root);
			else if (entry.isFile()) copyFileSync(source, target);
			else
				throw new Error("The site source contains a file that is not regular.");
		}
	} finally {
		stack.delete(real);
	}
}

function removeHidden(directory: string): void {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const full = join(directory, entry.name);
		if (entry.name.startsWith(".")) {
			rmSync(full, { recursive: true, force: true });
			continue;
		}
		if (entry.isDirectory()) removeHidden(full);
	}
}

function rejectScripts(directory: string): void {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const full = join(directory, entry.name);
		if (entry.isDirectory()) rejectScripts(full);
		else if (
			entry.name.endsWith(".html") &&
			/<script\b/i.test(
				siteScripts.reduce(
					(html, script) => html.replaceAll(script, ""),
					readFileSync(full, "utf8"),
				),
			)
		)
			throw new Error(
				"The site cannot contain a script in a page or an unknown script.",
			);
	}
}

function requireIndex(directory: string): void {
	const index = join(directory, "index.html");
	if (!existsSync(index) || !statSync(index).isFile())
		throw new Error("The asset directory has no index.html.");
}

export function prepareSite(input: {
	repoRoot: string;
	environment: Environment;
	source: string;
}): string {
	const destination = assetDirectory(input.repoRoot);
	assertInsideRepository(input.repoRoot, destination);
	const from = sourceDirectory(input.source);
	const same = existsSync(destination) && realpathSync(destination) === from;
	if (!same) {
		const root = realpathSync(input.repoRoot);
		if (contains(from, root))
			throw new Error("The site source must not contain the repository.");
		if (contains(from, destination))
			throw new Error("The site source must not contain the asset directory.");
		mkdirSync(dirname(destination), { recursive: true });
		rmSync(destination, { recursive: true, force: true });
		copyTree(from, destination, new Set(), from);
	}
	removeHidden(destination);
	requireIndex(destination);
	rejectScripts(destination);
	writeFileSync(
		join(destination, "_headers"),
		headersDocument(input.environment),
	);
	writeFileSync(join(destination, ".assetsignore"), assetIgnore);
	return destination;
}
