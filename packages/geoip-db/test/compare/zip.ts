import { crc32, deflateRawSync } from "node:zlib";

/** A ZIP archive with one file. Its date is January 2, 2027. */
export function zip(name: string, text: string) {
	const data = deflateRawSync(text);
	const common = Buffer.alloc(26);
	common.writeUInt16LE(20, 0);
	common.writeUInt16LE(8, 4);
	common.writeUInt16LE(((2027 - 1980) << 9) | (1 << 5) | 2, 8);
	common.writeUInt32LE(crc32(text), 10);
	common.writeUInt32LE(data.length, 14);
	common.writeUInt32LE(Buffer.byteLength(text), 18);
	common.writeUInt16LE(name.length, 22);
	const local = Buffer.concat([Buffer.from("PK\x03\x04"), common]);
	const central = Buffer.concat([
		Buffer.from("PK\x01\x02\x14\x00"),
		common,
		Buffer.alloc(14),
		Buffer.from(name),
	]);
	const end = Buffer.alloc(22);
	end.write("PK\x05\x06");
	end.writeUInt16LE(1, 8);
	end.writeUInt16LE(1, 10);
	end.writeUInt32LE(central.length, 12);
	end.writeUInt32LE(local.length + name.length + data.length, 16);
	return Buffer.concat([local, Buffer.from(name), data, central, end]);
}
/** An ipapi.is archive with these ranges. */
export const ipapi = (...rows: string[]) =>
	zip(
		"data/locations.csv",
		["start_ip,end_ip,country_code,latitude,longitude", ...rows].join("\n"),
	);
