import { describe, expect, it } from "bun:test";

import { parseContent } from "@/utils/bodies/parse-content";

const BYTES = [137, 80, 78, 71, 0, 255];

const response = (
	body: Bun.BodyInit | null,
	contentType?: string,
	status = 200,
): Response =>
	new Response(
		body,
		contentType === undefined
			? { status }
			: { headers: { "content-type": contentType }, status },
	);

describe("parseContent", () => {
	describe("no content", () => {
		it.each([204, 205, 304])(
			"should return undefined synchronously for status %p",
			(status) => {
				expect(
					parseContent(response("v1", "application/json", status)),
				).toBeUndefined();
			},
		);

		it("should return undefined for a null body without a content-type", async () => {
			expect(
				await parseContent(response(null, undefined, 401)),
			).toBeUndefined();
		});

		it("should read a null body with a binary type as an empty Blob", async () => {
			const content = await parseContent(response(null, "image/png"));

			expect(content).toBeInstanceOf(Blob);
			expect((content as Blob).size).toBe(0);
		});
	});

	describe("json", () => {
		it.each([
			"application/json",
			"application/json; charset=utf-8",
			"Application/JSON",
			"application/json;charset=utf-8",
			"application/json \t;x",
			"application/json, application/json",
			"application/problem+json; charset=utf-8",
			"application/vnd.api+json",
			"APPLICATION/VND.API+JSON",
		])("should parse %p as JSON", async (contentType) => {
			const content = parseContent(
				response('{"a":[1,null]}', contentType),
			);

			expect(content).toBeInstanceOf(Promise);
			expect(await content).toEqual({ a: [1, null] });
		});

		it.each([
			"application/x-ndjson",
			"application/jsonl",
			"application/json-seq",
			"application/jsonx",
			"application/x+jsonp",
		])("should read %p as a Blob", async (contentType) => {
			const content = (await parseContent(
				response('{"a":1}\n{"a":2}\n', contentType),
			)) as Blob;

			expect(content).toBeInstanceOf(Blob);
			expect(await content.text()).toBe('{"a":1}\n{"a":2}\n');
		});

		it.each(["text/plain; note=json", "text/json"])(
			"should read %p as text",
			async (contentType) => {
				expect(
					await parseContent(response('{"a":1}', contentType)),
				).toBe('{"a":1}');
			},
		);

		it("should reject an empty JSON body with status 200", async () => {
			expect(
				await (
					parseContent(
						response(null, "application/json"),
					) as Promise<unknown>
				).catch((error: unknown) => error),
			).toBeInstanceOf(SyntaxError);
		});

		it.each([
			["42", 42],
			["false", false],
			["null", null],
			['""', ""],
		])("should parse %p with its JSON type", async (body, expected) => {
			expect(await parseContent(response(body, "application/json"))).toBe(
				expected,
			);
		});
	});

	describe("text", () => {
		it.each([
			["text/plain", "text/plain"],
			["text/plain;charset=utf-8", "text/plain;charset=utf-8"],
			["TEXT/HTML", "TEXT/HTML"],
			["text/event-stream", "text/event-stream"],
			["application/xml", "application/xml"],
			["image/svg+xml", "image/svg+xml; charset=utf-8"],
			["application/atom+xml", "application/atom+xml\t;q=1"],
			["application/javascript", "application/javascript"],
			["application/ecmascript", "Application/ECMAScript"],
			["APPLICATION/JAVASCRIPT", "APPLICATION/JAVASCRIPT"],
			["no content-type", undefined],
			["an empty content-type", ""],
		])("should read %s as text", async (_, contentType) => {
			expect(await parseContent(response("v1 é", contentType))).toBe(
				"v1 é",
			);
		});

		it.each([
			["text/plain", "text/plain;charset=utf-8"],
			["application/xml", "application/xml"],
			["no content-type", undefined],
		])(
			"should return undefined for an empty body with %s",
			async (_, contentType) => {
				const content = parseContent(response("", contentType));

				expect(content).toBeInstanceOf(Promise);
				expect(await content).toBeUndefined();
			},
		);
	});

	describe("untyped bytes", () => {
		it.each([
			["bytes", new Uint8Array(BYTES)],
			["a Blob", new Blob([new Uint8Array(BYTES)])],
			["a lone continuation byte", new Uint8Array([97, 128, 98])],
		])(
			"should read %s that are not UTF-8 as a Blob with the same bytes",
			async (_, body) => {
				const content = await parseContent(response(body, ""));

				expect(content).toBeInstanceOf(Blob);
				expect([
					...new Uint8Array(await (content as Blob).arrayBuffer()),
				]).toEqual([
					...new Uint8Array(await new Response(body).arrayBuffer()),
				]);
			},
		);

		it("should read untyped bytes that are UTF-8 as the same text, control bytes included", async () => {
			expect(
				await parseContent(response(new Uint8Array([0, 1, 195, 169]))),
			).toBe("\u0000\u0001é");
		});
	});

	describe("forms", () => {
		it("should read multipart/form-data as a FormData with repeated keys", async () => {
			const form = new FormData();

			form.append("a", "v1");
			form.append("a", "v2");
			form.append("b", new File(["v3"], "b.txt"));

			const content = (await parseContent(
				new Response(form),
			)) as FormData;

			expect(content).toBeInstanceOf(FormData);
			expect(content.getAll("a")).toEqual(["v1", "v2"]);
			expect(await (content.get("b") as File).text()).toBe("v3");
		});

		it.each([
			"application/x-www-form-urlencoded",
			"Application/X-WWW-Form-Urlencoded;charset=utf-8",
			"application/x-www-form-urlencoded \t; a=b",
		])(
			"should read %p as URLSearchParams with repeated keys",
			async (contentType) => {
				const content = (await parseContent(
					response("a=v1&a=v2&b=%20+", contentType),
				)) as URLSearchParams;

				expect(content).toBeInstanceOf(URLSearchParams);
				expect(content.getAll("a")).toEqual(["v1", "v2"]);
				expect(content.get("b")).toBe("  ");
			},
		);
	});

	describe("near misses", () => {
		it.each([
			"multipart/form-data-x",
			"application/x-www-form-urlencoded-x",
			"application/x-www-form-urlencodedx; a=b",
			"application/xmlx",
			"application/javascriptx",
			"application/xml+json-x",
			"image/svg+xmlx",
		])("should read %p as a Blob", async (contentType) => {
			const content = (await parseContent(
				response("a=v1", contentType),
			)) as Blob;

			expect(content).toBeInstanceOf(Blob);
			expect(await content.text()).toBe("a=v1");
		});
	});

	describe("implicit content-type", () => {
		it("should read the implicit type of a URLSearchParams body", async () => {
			expect(
				await parseContent(new Response(new URLSearchParams("a=v1"))),
			).toEqual(new URLSearchParams("a=v1"));
		});

		it("should read the implicit type of a Blob body", async () => {
			const content = (await parseContent(
				new Response(new Blob(["v1"], { type: "text/csv" })),
			)) as string;

			expect(content).toBe("v1");
		});

		it("should read the implicit type of a Blob body as a Blob", async () => {
			const content = await parseContent(
				new Response(new Blob(["v1"], { type: "image/png" })),
			);

			expect(content).toBeInstanceOf(Blob);
		});
	});

	describe("binary", () => {
		it.each(["image/png", "application/octet-stream", "multipart/mixed"])(
			"should read %p as a Blob with the exact bytes",
			async (contentType) => {
				const content = (await parseContent(
					response(new Uint8Array(BYTES), contentType),
				)) as Blob;

				expect(content).toBeInstanceOf(Blob);
				expect(new Uint8Array(await content.arrayBuffer())).toEqual(
					new Uint8Array(BYTES),
				);
			},
		);
	});
});
