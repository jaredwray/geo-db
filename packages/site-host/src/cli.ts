import { main } from "./main.js";

try {
	main(process.argv.slice(2));
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
