import { describe, expect, it } from "bun:test";

import { selectEncoding } from "@/utils/headers/select-encoding";

const SERVER = ["zstd", "br", "gzip"] as const;

describe("selectEncoding", () => {
	it.each([
		[
			"prefer the server order on equal weights",
			"gzip, deflate, br, zstd",
			"zstd",
		],
		["prefer the server order for Safari", "gzip, deflate, br", "br"],
		["honour a higher client weight", "gzip;q=1, zstd;q=0.5", "gzip"],
		["honour fractional weights", "gzip;q=0.5, zstd;q=0.9", "zstd"],
		["exclude a zero weight", "zstd;q=0, br;q=0, gzip", "gzip"],
		[
			"return undefined when every coding is excluded",
			"zstd;q=0, br;q=0, gzip;q=0",
			undefined,
		],
		["return undefined for identity only", "identity", undefined],
		["return undefined for an empty header", "", undefined],
		["expand a wildcard to unlisted codings", "*", "zstd"],
		["keep explicit exclusions over a wildcard", "zstd;q=0, *", "br"],
		["drop a wildcard with zero weight", "gzip;q=0.1, *;q=0", "gzip"],
		["match case-insensitively", "GZIP, Br;Q=0.4", "gzip"],
		["match an uppercase coding", "GZIP;Q=0.5, br;q=0.4", "gzip"],
		["honour an uppercase weight", "GZIP;Q=0.5, br;q=0.6", "br"],
		["ignore a one-letter parameter other than q", "gzip;x=0", "gzip"],
		[
			"tolerate whitespace around parameters",
			" gzip ; q=0.2 ,br ; q=0.3 ",
			"br",
		],
		["ignore an entry with an invalid weight", "zstd;q=2, gzip", "gzip"],
		["ignore an entry with an empty weight", "zstd;q=, gzip", "gzip"],
		[
			"ignore an entry with a long weight",
			"zstd;q=0.0001, gzip;q=0.001",
			"gzip",
		],
		["accept a weight of one with decimals", "zstd;q=1.000", "zstd"],
		["ignore unknown codings", "compress, x-gzip, deflate", undefined],
		["ignore empty list members", ",, gzip,,", "gzip"],
		["ignore a malformed weight of one", "zstd;q=1.5, gzip", "gzip"],
		["ignore a weight without a dot", "zstd;q=05, gzip", "gzip"],
		["ignore a non-numeric weight", "zstd;q=0.x, gzip", "gzip"],
		["ignore other parameters", "gzip;level=9;q=0.5, br;q=0.4", "gzip"],
		["ignore a weight with four decimals", "gzip;q=0.1234", undefined],
		["ignore a hexadecimal weight", "gzip;q=0x5", undefined],
		["not match a prefix of a coding", "gz", undefined],
		["not match a longer coding", "gzipx, brotli", undefined],
		[
			"keep a valid member next to an invalid one",
			"gzip;q=0.5, gzip;q=bad",
			"gzip",
		],
		["read a tab as whitespace", "gzip;q=0.5,\tbr", "br"],
		["tie an explicit weight of one with zstd", "zstd;q=1, br", "zstd"],
		["tie an explicit weight of one with gzip", "gzip;q=1, br", "br"],
		["ignore a weight of one followed by text", "zstd;q=1x0, gzip", "gzip"],
		[
			"compare weights of different lengths",
			"br;q=0.5, gzip;q=0.55",
			"gzip",
		],
		[
			"not match a coding that differs in its first character",
			"xr",
			undefined,
		],
		[
			"let a wildcard reach the last candidate",
			"zstd;q=0, br;q=0, *",
			"gzip",
		],
		[
			"ignore a parameter after the weight",
			"gzip;q=0.5;level=9, br;q=0.4",
			"gzip",
		],
		["not read a one-character coding as a wildcard", "x", undefined],
		[
			"keep the wildcard after a long weight",
			"zstd;q=0.0001, *;q=0.5",
			"zstd",
		],
		[
			"keep the wildcard after a non-numeric weight",
			"zstd;q=x, *;q=0.5",
			"zstd",
		],
		[
			"keep the wildcard after a malformed weight of one",
			"zstd;q=1.5, *;q=0.5",
			"zstd",
		],
	] as const)("should %s", (_, header, expected) => {
		expect(selectEncoding(header, SERVER)).toBe(expected);
	});

	it.each([
		["br;q=0.6, gzip", "gzip"],
		["gzip, br;q=0.8", "gzip"],
		["br, gzip;q=0.999", "br"],
	] as const)(
		"should give %p an implicit weight of one",
		(header, expected) => {
			expect(selectEncoding(header, ["br", "gzip"])).toBe(expected);
		},
	);
});
