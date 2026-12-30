import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { deploySite } from "../src/deploy.js";
import { main } from "../src/main.js";

vi.mock("../src/deploy.js", () => ({
	deploySite: vi.fn(),
}));

const directories: string[] = [];

function directory(): string {
	const created = mkdtempSync(join(tmpdir(), "site-host-main-"));
	directories.push(created);
	return created;
}

afterEach(() => {
	vi.mocked(deploySite).mockReset();
	for (const created of directories.splice(0))
		rmSync(created, { recursive: true, force: true });
});

it("prints the hostname", () => {
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	main(["hostname", "development"], directory());
	expect(log).toHaveBeenCalledWith("dev.geo-db.org");
	log.mockRestore();
});

it("prepares and deploys through the site commands", () => {
	const repo = directory();
	const source = join(repo, "source");
	mkdirSync(source);
	writeFileSync(join(source, "index.html"), "home");
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	main(["prepare", "production", source], repo);
	expect(log).toHaveBeenCalledWith(
		join(repo, "packages", "geo-db-site", "dist", "public"),
	);
	log.mockRestore();
	main(["deploy", "development"], repo);
	expect(deploySite).toHaveBeenCalledWith("development", repo);
});

it("uses the repository by default", () => {
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	main(["hostname", "production"]);
	expect(log).toHaveBeenCalledWith("geo-db.org");
	log.mockRestore();
});

it.each([["prepare"], ["deploy"], ["hostname"], ["publish"]])(
	"rejects %j",
	(...argv: string[]) => {
		expect(() => main(argv, directory())).toThrow(/^Usage: /);
	},
);
