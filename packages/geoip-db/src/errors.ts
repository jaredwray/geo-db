/** Failures thrown as plain values still need a message in build reports and logs. */
export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
