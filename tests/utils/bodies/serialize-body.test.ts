import { describe, expect, it } from "bun:test";

import { parseBody } from "@/utils/bodies/parse-body";
import { serializeBody } from "@/utils/bodies/serialize-body";

const BYTES = [137, 80, 78, 71, 0, 255];
const PROTO = "__proto__";

const serialize = (
	body: unknown,
): { headers: Headers; result: Bun.BodyInit | undefined } => {
	const headers = new Headers({ "x-a": "v1" });

	return { headers, result: serializeBody(body, headers) };
};

const expectUntouched = (headers: Headers): void => {
	expect([...headers]).toEqual([["x-a", "v1"]]);
};

const roundTrip = async (
	body: unknown,
	init?: Record<string, string>,
): Promise<unknown> => {
	const headers = new Headers(init);

	return parseBody(
		new Request("http://x/", {
			body: serializeBody(body, headers),
			headers,
			method: "POST",
		}),
	);
};

describe("serializeBody", () => {
	describe("no body", () => {
		it("should return undefined for undefined without touching the headers", () => {
			const { headers, result } = serialize(undefined);

			expect(result).toBeUndefined();
			expectUntouched(headers);
		});
	});

	describe("text", () => {
		it.each(["", "v1", '{"a":1}'])(
			"should return %p as is with a text content-type",
			(body) => {
				const { headers, result } = serialize(body);

				expect(result).toBe(body);
				expect(headers.get("content-type")).toBe(
					"text/plain;charset=utf-8",
				);
				expect(headers.get("x-a")).toBe("v1");
			},
		);

		it("should keep the content-type of the caller", () => {
			const headers = new Headers({ "content-type": "text/csv" });

			expect(serializeBody("a,b", headers)).toBe("a,b");
			expect([...headers]).toEqual([["content-type", "text/csv"]]);
		});
	});

	describe("as is", () => {
		it.each<[name: string, body: unknown]>([
			["a Blob", new Blob(["v1"], { type: "text/plain" })],
			["a File", new File(["v1"], "a.txt")],
			["a FormData", new FormData()],
			["a URLSearchParams", new URLSearchParams("a=1")],
			["an ArrayBuffer", new ArrayBuffer(2)],
			["a Uint8Array", new Uint8Array(BYTES)],
			["a Buffer", Buffer.from(BYTES)],
			["a DataView", new DataView(new ArrayBuffer(2))],
			["a ReadableStream", new ReadableStream()],
		])("should return %s as is without touching the headers", (_, body) => {
			const { headers, result } = serialize(body);

			expect(result).toBe(body as Bun.BodyInit);
			expectUntouched(headers);
		});
	});

	describe("json", () => {
		it.each<[name: string, body: unknown]>([
			["null", null],
			["zero", 0],
			["false", false],
			["true", true],
			["a number", 1.5],
			["an empty object", {}],
			["an object", { a: "v1", b: [1, null], c: { d: true } }],
			["an object with undefined", { a: undefined, b: 1 }],
			["an empty array", []],
			["an array", [1, "v1"]],
			["an array of Blobs", [new Blob(["v1"])]],
			["a nested Blob", { a: { b: new Blob(["v1"]) } }],
			["an empty array field", { a: [] }],
			["a Date", new Date(0)],
		])("should serialize %s as JSON", (_, body) => {
			const { headers, result } = serialize(body);

			expect(result).toBe(JSON.stringify(body));
			expect(headers.get("content-type")).toBe("application/json");
			expect(headers.get("x-a")).toBe("v1");
		});

		it.each(["application/merge-patch+json", "application/vnd.api+json"])(
			"should keep the content-type %p of the caller",
			(contentType) => {
				const headers = new Headers({ "content-type": contentType });

				expect(serializeBody({ a: 1 }, headers)).toBe('{"a":1}');
				expect([...headers]).toEqual([["content-type", contentType]]);
			},
		);
	});

	describe("multipart", () => {
		it("should build a FormData when a first-level value is a Blob", async () => {
			const blob = new Blob(["v1"], { type: "image/png" });
			const { headers, result } = serialize({ a: blob, b: "v2" });

			expect(result).toBeInstanceOf(FormData);
			expect((result as FormData).get("b")).toBe("v2");
			expect(
				new Uint8Array(
					await ((result as FormData).get("a") as Blob).arrayBuffer(),
				),
			).toEqual(new Uint8Array(await blob.arrayBuffer()));
			expectUntouched(headers);
		});

		it("should keep the name and type of a File", async () => {
			const { result } = serialize({
				a: new File(["v1"], "a.txt", { type: "text/plain" }),
			});
			const file = (result as FormData).get("a") as File;

			expect(file).toBeInstanceOf(File);
			expect(file.name).toBe("a.txt");
			expect(await file.text()).toBe("v1");
		});

		it.each<[name: string, body: () => unknown]>([
			["a FormData", () => new FormData()],
			["an object with a Blob", () => ({ a: new Blob(["v1"]) })],
			[
				"an object with a Blob in an array",
				() => ({ a: [new Blob(["v1"])] }),
			],
		])(
			"should drop a content-type of the caller for %s, which needs its own boundary",
			(_, body) => {
				const headers = new Headers({
					"content-type": "application/json",
				});

				serializeBody(body(), headers);

				expect(headers.has("content-type")).toBe(false);
			},
		);

		it.each<[name: string, body: unknown]>([
			["a Blob", new Blob(["v1"])],
			["a URLSearchParams", new URLSearchParams("a=1")],
		])("should keep a content-type of the caller for %s", (_, body) => {
			const headers = new Headers({ "content-type": "text/csv" });

			expect(serializeBody(body, headers)).toBe(body as Bun.BodyInit);
			expect(headers.get("content-type")).toBe("text/csv");
		});

		it("should build a FormData when any element of an array is a Blob", () => {
			const { result } = serialize({ a: ["v1", new Blob(["v2"])] });

			expect(result).toBeInstanceOf(FormData);
			expect((result as FormData).getAll("a[]")).toHaveLength(2);
		});

		it("should send every array element under the name with [], also a single one", async () => {
			const { result } = serialize({
				a: [new File(["v1"], "a.txt")],
				b: ["v2", "v3"],
				c: "v4",
				d: undefined,
				e: "",
			});
			const form = result as FormData;

			expect([...form.keys()]).toEqual(["a[]", "b[]", "b[]", "c", "e"]);
			expect(await (form.get("a[]") as File).text()).toBe("v1");
			expect(form.getAll("b[]")).toEqual(["v2", "v3"]);
			expect(form.get("e")).toBe("");
		});

		it.each([
			["a number", { b: 0 }, "b"],
			["a boolean", { b: false }, "b"],
			["null", { b: null }, "b"],
			["an object", { b: { c: 1 } }, "b"],
			["a Date", { b: new Date(0) }, "b"],
			["an array with a number", { b: ["v1", 1] }, "b[]"],
			["an array with null", { b: ["v1", null] }, "b[]"],
			["an array with undefined", { b: [undefined] }, "b[]"],
			["a nested array", { b: [["v1"]] }, "b[]"],
		])("should throw on %s beside a file", (_, fields, name) => {
			expect(() => serialize({ a: new Blob(["v1"]), ...fields })).toThrow(
				new TypeError(
					`multipart field "${name}" must be a string, a Blob or an array of them`,
				),
			);
		});

		it("should name the element of an array that cannot be sent", () => {
			expect(() => serialize({ a: [new Blob(["v1"]), 1] })).toThrow(
				'multipart field "a[]" must be a string, a Blob or an array of them',
			);
		});

		it("should throw on an empty array beside a file", () => {
			expect(() => serialize({ a: new Blob(["v1"]), b: [] })).toThrow(
				new TypeError(
					'multipart field "b" cannot be an empty array; leave it undefined',
				),
			);
		});

		it("should throw on a field name that ends with []", () => {
			expect(() =>
				serialize({ a: new Blob(["v1"]), "b[]": "v2" }),
			).toThrow(
				new TypeError(
					'multipart field "b[]" cannot end with "[]"; it marks an array',
				),
			);
		});

		it("should read an object without a prototype", () => {
			const body = Object.create(null) as Record<string, unknown>;

			body.a = new Blob(["v1"]);

			expect(serialize(body).result).toBeInstanceOf(FormData);
		});
	});

	describe("round trip through parseBody", () => {
		it("should round-trip JSON", async () => {
			const body = { a: "v1", b: [1, null], c: { d: true } };

			expect(await roundTrip(body)).toEqual(body);
		});

		it.each([null, 0, false])(
			"should round-trip %p as JSON",
			async (body) => {
				expect(await roundTrip(body)).toBe(body);
			},
		);

		it("should round-trip JSON with a +json content-type of the caller", async () => {
			expect(
				await roundTrip(
					{ a: "v1" },
					{ "content-type": "application/merge-patch+json" },
				),
			).toEqual({ a: "v1" });
		});

		it("should round-trip text", async () => {
			expect(await roundTrip("v1 é")).toBe("v1 é");
		});

		it("should round-trip text over the network", async () => {
			const server = Bun.serve({
				fetch: async (request) =>
					Response.json({ body: await parseBody(request) }),
				hostname: "127.0.0.1",
				port: 0,
			});

			try {
				const headers = new Headers();
				const response = await fetch(server.url, {
					body: serializeBody("v1 é", headers),
					headers,
					method: "POST",
				});

				expect(await response.json()).toEqual({ body: "v1 é" });
			} finally {
				await server.stop(true);
			}
		});

		it("should round-trip text with the content-type of the caller", async () => {
			expect(
				await roundTrip("v1 é", {
					"content-type": "text/plain;charset=utf-8",
				}),
			).toBe("v1 é");
		});

		it("should round-trip URLSearchParams", async () => {
			expect(
				await roundTrip(new URLSearchParams("a=v1&a=v2&b=%20")),
			).toEqual({ a: ["v1", "v2"], b: " " });
		});

		it("should round-trip multipart with arrays of any length", async () => {
			const parsed = (await roundTrip({
				a: new File(["v1"], "a.txt"),
				b: ["v2", "v3"],
				c: ["v4"],
				d: [new File(["v5"], "d.txt")],
				e: "v6",
				f: undefined,
				g: ["[1]", '{"h":1}'],
			})) as Record<string, unknown>;

			expect(Object.getPrototypeOf(parsed)).toBeNull();
			expect(Object.keys(parsed)).toEqual(["a", "b", "c", "d", "e", "g"]);
			expect(await (parsed.a as File).text()).toBe("v1");
			expect((parsed.a as File).name).toBe("a.txt");
			expect(parsed.b).toEqual(["v2", "v3"]);
			expect(parsed.c).toEqual(["v4"]);
			expect(parsed.d).toEqual([expect.any(File)]);
			expect(await (parsed.d as File[])[0]!.text()).toBe("v5");
			expect(parsed.e).toBe("v6");
			expect(parsed.g).toEqual(["[1]", '{"h":1}']);
		});

		it.each([0, 1, 2])(
			"should round-trip a list of %p files beside other fields as the same shape",
			async (count) => {
				const files = Array.from(
					{ length: count },
					(_, i) => new File([`f${i}`], `f${i}.txt`),
				);
				const { files: received, ...rest } = (await roundTrip({
					files: count === 0 ? undefined : files,
					name: "n",
					tags: ["t"],
				})) as Record<string, unknown>;

				expect(rest).toEqual({ name: "n", tags: ["t"] });
				expect(received).toEqual(count === 0 ? undefined : files);
			},
		);

		it("should keep field names inherited from Object.prototype as own fields", async () => {
			const body = Object.create(null) as Record<string, unknown>;

			body[PROTO] = "v1";
			Object.assign(body, { constructor: [new File(["v2"], "c.txt")] });

			const parsed = (await roundTrip(body)) as Record<string, unknown>;

			expect(Object.getPrototypeOf(parsed)).toBeNull();
			expect(Object.getOwnPropertyDescriptor(parsed, PROTO)?.value).toBe(
				"v1",
			);
			expect(
				Object.getOwnPropertyDescriptor(parsed, "constructor")?.value,
			).toEqual([expect.any(File)]);
			expect(({} as Record<string, unknown>).v1).toBeUndefined();
		});

		it("should round-trip an empty file list as JSON when no other field is a Blob", async () => {
			expect(await roundTrip({ a: [], b: "v1" })).toEqual({
				a: [],
				b: "v1",
			});
		});

		it.each([
			["a Uint8Array", new Uint8Array(BYTES)],
			[
				"a Blob",
				new Blob([new Uint8Array(BYTES)], {
					type: "application/octet-stream",
				}),
			],
		])("should round-trip %s as bytes", async (_, body) => {
			expect(
				new Uint8Array((await roundTrip(body)) as ArrayBuffer),
			).toEqual(new Uint8Array(BYTES));
		});
	});
});
