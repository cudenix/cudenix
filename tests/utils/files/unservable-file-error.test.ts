import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { unservableFileError } from "@/utils/files/unservable-file-error";

const EXISTING = `${import.meta.dir}/../../fixtures/small.txt`;

const missing = (): string => `${tmpdir()}/cudenix-missing-${crypto.randomUUID()}.txt`;

class NamedBlob extends Blob {
	readonly name = missing();
}

let root: string;

beforeAll(async () => {
	root = await mkdtemp(path.join(tmpdir(), "cudenix-unservable-"));

	await writeFile(path.join(root, "locked.txt"), "v1");
	await writeFile(path.join(root, "private.txt"), "v1");
	await chmod(path.join(root, "locked.txt"), 0o000);
	await chmod(path.join(root, "private.txt"), 0o600);
});

afterAll(async () => {
	await rm(root, { force: true, recursive: true });
});

describe("unservableFileError", () => {
	it.each([
		["a Bun.file of a missing path", () => Bun.file(missing()), "ENOENT"],
		[
			"a Bun.file of a missing file URL",
			() => Bun.file(new URL(`file://${missing()}`)),
			"ENOENT",
		],
		[
			"a Bun.file of a missing relative path",
			() => Bun.file(path.relative(process.cwd(), missing())),
			"ENOENT",
		],
		["a slice of a missing Bun.file", () => Bun.file(missing()).slice(0, 1), "ENOENT"],
		["a Bun.file below a file", () => Bun.file(`${EXISTING}/below`), "ENOTDIR"],
		["a Bun.file of a directory", () => Bun.file(root), "EISDIR"],
		["a Bun.file nobody can read", () => Bun.file(path.join(root, "locked.txt")), "EACCES"],
	] as const)("should tell %s fails", (_, create, code) => {
		expect(unservableFileError(create())).toMatchObject({ code });
	});

	it.each([
		["a Bun.file of an existing path", () => Bun.file(EXISTING)],
		[
			"a Bun.file of an existing relative path",
			() => Bun.file(path.relative(process.cwd(), EXISTING)),
		],
		["a Bun.file only its owner can read", () => Bun.file(path.join(root, "private.txt"))],
		["a slice of an existing Bun.file", () => Bun.file(EXISTING).slice(0, 1)],
		["a Bun.file of a descriptor", () => Bun.file(0)],
		["Bun.stdout", () => Bun.stdout],
		["an S3File from an s3 URL", () => Bun.file(`s3://bucket/${missing()}`)],
		[
			"an S3File from an S3Client",
			() =>
				new Bun.S3Client({
					accessKeyId: "a",
					bucket: "b",
					endpoint: "http://127.0.0.1:9",
					secretAccessKey: "s",
				}).file(missing()),
		],
		["a File named like a missing path", () => new File(["v1"], missing())],
		[
			"a File read from a multipart body",
			async () => {
				const form = new FormData();

				form.set("a", new Blob(["v1"]), missing());

				const parsed = await new Response(form).formData();

				return parsed.get("a") as File;
			},
		],
		["a Blob", () => new Blob(["v1"])],
		["a Blob subclass with a missing name", () => new NamedBlob(["v1"])],
	] satisfies [string, () => Blob | Promise<Blob>][])(
		"should not tell %s fails",
		async (_, create) => {
			const blob = await create();

			expect(blob).toBeInstanceOf(Blob);
			expect(unservableFileError(blob)).toBeUndefined();
		},
	);

	it.each<[string, unknown]>([
		["a string", missing()],
		["undefined", undefined],
	])("should not tell %s fails", (_, value) => {
		expect(unservableFileError(value)).toBeUndefined();
	});

	it.each([
		[
			"a missing path",
			() => missing().replace(/\.txt$/u, ".json"),
			"application/json",
			"ENOENT",
		],
		["a directory", () => root, "application/octet-stream", "EISDIR"],
		["a file nobody can read", () => path.join(root, "locked.txt"), "text/plain", "EACCES"],
	] as const)(
		"should still see Bun build an in-memory 200 with a type from a Bun.file of %s and fail only once it is read",
		async (_, target, type, code) => {
			const result = new Response(Bun.file(target()));

			expect(result.status).toBe(200);
			expect(result.headers.get("content-type")).toStartWith(type);
			expect(result.headers.get("content-length")).toBeNull();
			expect(result.body).not.toBeNull();
			expect(result.bodyUsed).toBe(false);
			expect(await result.text().catch((error: unknown) => error)).toMatchObject({ code });
		},
	);
});
