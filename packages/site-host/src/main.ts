import { deploySite } from "./deploy.js";
import { prepareSite, repositoryRoot } from "./prepare.js";
import { environmentName, site } from "./sites.js";

const usage = [
	"Usage: prepare <environment> <source>",
	"Usage: deploy <environment>",
	"Usage: hostname <environment>",
].join("\n");

function take(values: string[], count: number): string[] {
	if (values.length !== count) throw new Error(usage);
	return values;
}

export function main(argv: string[], repoRoot = repositoryRoot()): void {
	const [command, ...rest] = argv;
	if (command === "prepare") {
		const [environment, source] = take(rest, 2);
		console.log(
			prepareSite({
				repoRoot,
				environment: environmentName(environment),
				source,
			}),
		);
		return;
	}
	if (command === "deploy") {
		const [environment] = take(rest, 1);
		deploySite(environmentName(environment), repoRoot);
		return;
	}
	if (command === "hostname") {
		const [environment] = take(rest, 1);
		console.log(site.hostname[environmentName(environment)]);
		return;
	}
	throw new Error(usage);
}
