import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";

import { isPathFile } from "@/utils/files/is-path-file";

const EXISTING = `${import.meta.dir}/../../fixtures/small.txt`;

class NamedBlob extends Blob {
	readonly name = EXISTING;
}

describe("isPathFile", () => {
	it.each([
		["a Bun.file of an existing path", () => Bun.file(EXISTING)],
		[
			"a Bun.file of a missing path",
			() =>
				Bun.file(`${tmpdir()}/cudenix-missing-${crypto.randomUUID()}`),
		],
		[
			"a Bun.file of a file URL",
			() => Bun.file(new URL(`file://${EXISTING}`)),
		],
		["a slice of a Bun.file", () => Bun.file(EXISTING).slice(0, 1)],
		[
			"the Blob of a Response of a Bun.file",
			() => Bun.peek(new Response(Bun.file(EXISTING)).blob()),
		],
	] as const)("should tell %s opens a path", (_, create) => {
		expect(isPathFile(create())).toBe(true);
	});

	it.each<[string, () => unknown]>([
		["a Bun.file of a descriptor", () => Bun.file(0)],
		["a Blob", () => new Blob(["a"])],
		["a File", () => new File(["a"], "a.txt")],
		["a named Blob subclass", () => new NamedBlob(["a"])],
		["an S3 file", () => Bun.s3.file("key")],
		["a string", () => "/etc/hosts"],
		["undefined", () => undefined],
	])("should tell %s opens no path", (_, create) => {
		expect(isPathFile(create())).toBe(false);
	});
});
