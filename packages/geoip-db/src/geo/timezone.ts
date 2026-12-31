/** The syntax of an IANA name, such as `America/Argentina/Buenos_Aires` or `Etc/GMT+1`. */
const IANA_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/;

/** Examine only the syntax, because a source can use a zone that this Node.js version does not know. */
export function isTimezoneName(value: string): boolean {
	return IANA_NAME.test(value);
}
