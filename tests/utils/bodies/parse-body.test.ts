import { describe, expect, it } from "bun:test";

import { parseBody } from "@/utils/bodies/parse-body";

const BINARY = "application/octet-stream";
const JSON_TYPE = "application/json";
const MULTIPART = "multipart/form-data";
const MULTIPART_BODY = [
	"--v2",
	'Content-Disposition: form-data; name="a"',
	"",
	"v1",
	"--v2--",
	"",
].join("\r\n");

const URLENCODED = "application/x-www-form-urlencoded";

const BYTES = [137, 80, 78, 71, 0, 255];

const bodyRequest = (
	body: Bun.BodyInit | null,
	contentType?: string,
): Request =>
	new Request(
		"http://localhost/a",
		contentType === undefined
			? { body, method: "POST" }
			: {
					body,
					headers: { "content-type": contentType },
					method: "POST",
				},
	);

// Bun joins duplicate request headers with ", "
const variants = (type: string): string[] => [
	type,
	type.toUpperCase(),
	`${type};a=b`,
	`${type} \t, a/b`,
];

describe("parseBody", () => {
	describe("json", () => {
		it.each([
			...variants(JSON_TYPE),
			"Application/JSON",
			"application/json ;x",
			"application/json\t,",
			"application/json;",
		])("should parse %p as JSON", async (contentType) => {
			expect(
				await parseBody(bodyRequest('{"a":"v1"}', contentType)),
			).toEqual({ a: "v1" });
		});

		it.each([
			"application/problem+json",
			"application/merge-patch+json; charset=utf-8",
			"APPLICATION/VND.API+JSON",
			"application/vnd.api+json \t, a/b",
		])(
			"should parse the +json suffix of %p as JSON",
			async (contentType) => {
				expect(
					await parseBody(bodyRequest('{"a":"v1"}', contentType)),
				).toEqual({ a: "v1" });
			},
		);
	});

	describe("known media types", () => {
		it.each(variants(BINARY))(
			"should read %p as an ArrayBuffer",
			async (contentType) => {
				expect(
					await parseBody(
						bodyRequest(new Uint8Array([1, 2, 3]), contentType),
					),
				).toEqual(new Uint8Array([1, 2, 3]).buffer);
			},
		);

		it.each(variants(URLENCODED))(
			"should parse %p as a urlencoded form",
			async (contentType) => {
				expect(
					await parseBody(bodyRequest("a=v1", contentType)),
				).toEqual({ a: "v1" });
			},
		);

		it.each([
			`${MULTIPART}; boundary=v2`,
			"Multipart/Form-Data; boundary=v2",
			`${MULTIPART} \t; boundary=v2`,
		])("should parse %p as a multipart form", async (contentType) => {
			expect(
				await parseBody(bodyRequest(MULTIPART_BODY, contentType)),
			).toEqual({ a: "v1" });
		});

		it.each([MULTIPART, `${MULTIPART}, a/b`])(
			"should take the multipart branch for %p, which rejects without a boundary",
			async (contentType) => {
				expect(
					await parseBody(bodyRequest("v1", contentType)).catch(
						(error: unknown) => error,
					),
				).toBeInstanceOf(TypeError);
			},
		);
	});

	describe("text", () => {
		it.each([
			"text/plain",
			"TEXT/CSV",
			"text/html; charset=utf-8",
			"text/plain; x=+json",
			"text/x+json",
		])("should read %p as text", async (contentType) => {
			expect(await parseBody(bodyRequest("v1", contentType))).toBe("v1");
		});
	});

	describe("other media types", () => {
		it.each([
			"application/xml",
			"image/png",
			"application/jsonx",
			"a/b, application/json",
			"application/json-seq",
			"application/problem+jsonx",
			"application/problem +json",
			"a/b, application/problem+json",
			"textual/plain",
			"Text",
			...[BINARY, URLENCODED, MULTIPART].flatMap((type) => [
				`${type}x`,
				`a/b, ${type}`,
			]),
		])("should read %p as an ArrayBuffer", async (contentType) => {
			expect(
				await parseBody(
					bodyRequest(new Uint8Array(BYTES), contentType),
				),
			).toEqual(new Uint8Array(BYTES).buffer);
		});
	});

	describe("missing content type", () => {
		it("should read the body as an ArrayBuffer when there is no content type", async () => {
			const bytes = bodyRequest(new Uint8Array(BYTES));

			expect(bytes.headers.get("content-type")).toBeNull();
			expect(await parseBody(bytes)).toEqual(
				new Uint8Array(BYTES).buffer,
			);
		});

		it("should read the body as an ArrayBuffer when the content type is empty", async () => {
			expect(
				await parseBody(bodyRequest(new Uint8Array(BYTES), "")),
			).toEqual(new Uint8Array(BYTES).buffer);
		});

		it.each([undefined, ""])(
			"should return undefined for an empty body when the content type is %p",
			async (contentType) => {
				expect(
					await parseBody(bodyRequest(null, contentType)),
				).toBeUndefined();
				expect(
					await parseBody(
						bodyRequest(new Uint8Array(0), contentType),
					),
				).toBeUndefined();
			},
		);
	});

	describe("urlencoded bodies", () => {
		it("should parse the whole body in form mode", async () => {
			expect(
				await parseBody(bodyRequest('=v1&a={"b":1}&c=v2', URLENCODED)),
			).toEqual({ "": "v1", a: '{"b":1}', c: "v2" });
		});
	});

	describe("multipart bodies", () => {
		it("should read the fields with readFormData", async () => {
			const formData = new FormData();

			formData.append("a", "v1");
			formData.append("b[]", new File(["v2"], "b.txt"));
			formData.append("c", "v3");
			formData.append("c", "v4");
			formData.append("__proto__", "v5");

			const result = (await parseBody(bodyRequest(formData))) as Record<
				string,
				unknown
			>;

			expect(Object.getPrototypeOf(result)).toBeNull();
			expect(Object.keys(result)).toEqual(["a", "b", "c", "__proto__"]);
			expect(result.a).toBe("v1");
			expect(result.b).toEqual([expect.any(File)]);
			expect(result.c).toEqual(["v3", "v4"]);
			expect(
				Object.getOwnPropertyDescriptor(result, "__proto__")?.value,
			).toBe("v5");
		});
	});
});
