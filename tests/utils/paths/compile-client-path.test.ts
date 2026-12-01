import { describe, expect, it } from "bun:test";

import { percentDecode } from "@/utils/encodings/percent-decode";
import { compileClientPath } from "@/utils/paths/compile-client-path";
import {
	compilePathPattern,
	PARAM_FLAG_REST,
} from "@/utils/paths/compile-path-pattern";
import { decodeRestParam } from "@/utils/urls/decode-rest-param";

import { random } from "../../helpers/random";

const VALUES = ["a/b?c#d", "% %25 %zz", "a b+c&d=e", "é ñ 中", "𝄞😀", "~!*'()"];

const matchServer = (
	path: string,
	built: string,
): Record<string, unknown> | undefined => {
	const { paramFlags, paramKeys, pattern } = compilePathPattern(path);
	const match = new RegExp(`^(?:${pattern})$`, "u").exec(
		new URL(built, "http://x").pathname,
	);

	if (match === null) {
		return undefined;
	}

	const params: Record<string, unknown> = {};

	for (let i = 0; i < paramKeys.length; i++) {
		const value = match[i + 1];

		if (value !== undefined) {
			params[paramKeys[i]!] =
				paramFlags[i] === PARAM_FLAG_REST
					? decodeRestParam(value)
					: percentDecode(value);
		}
	}

	return params;
};

describe("compileClientPath", () => {
	describe("output", () => {
		it.each<
			[
				path: string,
				params: Readonly<Record<string, unknown>> | undefined,
				built: string,
			]
		>([
			["/", undefined, "/"],
			["", undefined, "/"],
			["/users", undefined, "/users"],
			["/users/", undefined, "/users/"],
			["/a/b/c", {}, "/a/b/c"],
			["/users/:id", { id: "a/b?c#d" }, "/users/a%2Fb%3Fc%23d"],
			["/users/:id", { id: 42 }, "/users/42"],
			["/users/:id", { id: 0 }, "/users/0"],
			["/users/:id", { id: false }, "/users/false"],
			["/users/:id/", { id: "v1" }, "/users/v1/"],
			["/f/...path", { path: ["a b", "c"] }, "/f/a%20b/c"],
			["/f/...path", { path: ["a?b", "#"] }, "/f/a%3Fb/%23"],
			["/f/...path", { path: [1, true] }, "/f/1/true"],
			["/f/...path", { path: ["v1"] }, "/f/v1"],
			["/f/...path", { path: "a b" }, "/f/a%20b"],
			["/f/...path", { path: 7 }, "/f/7"],
			["/f/...path?", { path: [] }, "/f"],
			["/f/...path?/x", { path: [] }, "/f/x"],
			["/o/:a?", {}, "/o"],
			["/o/:a?", { a: "" }, "/o"],
			["/o/:a?", { a: undefined }, "/o"],
			["/o/:a?", undefined, "/o"],
			["/o/:a?", { a: null }, "/o"],
			["/o/...a?", { a: null }, "/o"],
			["/o/...a?", { a: "" }, "/o"],
			["/o/:a?/:b?", { a: null }, "/o"],
			["/o/:a?/:b?", { a: "" }, "/o"],
			["/o/:a?/x", {}, "/o/x"],
			["/:a?", {}, "/"],
			["/...r?", { r: [] }, "/"],
			["/:a", { a: "é" }, "/%C3%A9"],
			[
				"/:userId/:file_ext",
				{ file_ext: "b c", userId: "a" },
				"/a/b%20c",
			],
			["/:a/:b/...c", { a: 1, b: 2, c: ["x", "y"] }, "/1/2/x/y"],
			["/café/:a", { a: "v1" }, "/caf%C3%A9/v1"],
			["/a b/c", undefined, "/a%20b/c"],
			["/lit/a#b", undefined, "/lit/a%23b"],
			["/lit/a?b/:c", { c: "v1" }, "/lit/a%3Fb/v1"],
			['/q"<>^`{}/:c', { c: "v1" }, "/q%22%3C%3E%5E%60%7B%7D/v1"],
			["/$()*+.[]|%/:c", { c: "v1" }, "/$()*+.[]|%/v1"],
			["/..a", undefined, "/..a"],
			["/..a/:b", { b: "v1" }, "/..a/v1"],
			["a/:b", { b: "v1" }, "a/v1"],
			[":a/b", { a: "v1" }, "/v1/b"],
		])("should build %p with %p as %p", (path, params, built) => {
			expect(compileClientPath(path)(params)).toBe(built);
		});

		it.each(VALUES)("should encode %p as one param segment", (value) => {
			expect(compileClientPath("/a/:b")({ b: value })).toBe(
				`/a/${encodeURIComponent(value)}`,
			);
		});

		it("should reuse the compiled path across calls", () => {
			const build = compileClientPath("/users/:id/...rest?");

			expect(build({ id: "a", rest: ["b", "c"] })).toBe("/users/a/b/c");
			expect(build({ id: "d" })).toBe("/users/d");
			expect(() => build()).toThrow('path param "id" cannot be empty');
			expect(build({ id: "e", rest: ["f"] })).toBe("/users/e/f");
		});

		it("should return the same string for a path without params", () => {
			const build = compileClientPath("/a/b/");

			expect(build()).toBe("/a/b/");
			expect(build({ a: "v1" })).toBe("/a/b/");
		});
	});

	describe("dot segments", () => {
		it.each<[path: string, params: Record<string, unknown>]>([
			["/a/:b", { b: "." }],
			["/a/:b", { b: ".." }],
			["/a/:b?", { b: ".." }],
			["/a/:b/c", { b: { toString: () => "." } }],
			["/a/...b", { b: ".." }],
			["/a/...b", { b: ["v1", "."] }],
			["/a/...b?", { b: ["..", "v1"] }],
		])("should throw for %p with %p", (path, params) => {
			expect(() => compileClientPath(path)(params)).toThrow(
				new Error(`path param "b" cannot be "." or ".."`),
			);
		});

		it.each([
			["...", "..."],
			[".a", ".a"],
			["a.", "a."],
			["%2e%2e", "%252e%252e"],
			[". ", ".%20"],
		])("should encode %p as %p", (value, encoded) => {
			expect(compileClientPath("/a/:b")({ b: value })).toBe(
				`/a/${encoded}`,
			);
			expect(compileClientPath("/a/...b")({ b: [value] })).toBe(
				`/a/${encoded}`,
			);
		});
	});

	describe("inherited names", () => {
		it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
			"should omit the optional param %p when it is absent",
			(name) => {
				expect(compileClientPath(`/a/:${name}?/b`)({})).toBe("/a/b");
				expect(compileClientPath(`/a/...${name}?`)()).toBe("/a");
			},
		);

		it.each(["constructor", "toString", "hasOwnProperty"])(
			"should use the param %p when it is an own key",
			(name) => {
				expect(
					compileClientPath(`/a/:${name}?`)({ [name]: "v1" }),
				).toBe("/a/v1");
			},
		);

		it("should use an own __proto__ key", () => {
			const params = JSON.parse('{"__proto__":"v1"}') as Record<
				string,
				unknown
			>;

			expect(compileClientPath("/a/:__proto__")(params)).toBe("/a/v1");
		});

		it("should read a dictionary without a prototype", () => {
			const params = Object.assign(
				Object.create(null) as Record<string, unknown>,
				{ constructor: "v1" },
			);

			expect(compileClientPath("/a/:constructor")(params)).toBe("/a/v1");
		});
	});

	describe("empty values", () => {
		it.each<
			[
				path: string,
				params: Readonly<Record<string, unknown>> | undefined,
			]
		>([
			["/a/:b", undefined],
			["/a/:b", {}],
			["/a/:b", { b: undefined }],
			["/a/:b", { b: null }],
			["/a/:b", { b: "" }],
			["/a/:b/c", { a: "v1" }],
			["/a/...b", {}],
			["/a/...b", { b: [] }],
			["/a/...b", { b: null }],
			["/a/...b", { b: "" }],
		])("should reject the required param of %p with %p", (path, params) => {
			expect(() => compileClientPath(path)(params)).toThrow(
				new Error('path param "b" cannot be empty'),
			);
		});

		it.each<[path: string, segments: unknown[]]>([
			["/a/...b", ["v1", ""]],
			["/a/...b", [null]],
			["/a/...b", [undefined, "v1"]],
			["/a/...b?", [""]],
		])(
			"should reject an empty segment in the rest of %p: %p",
			(path, segments) => {
				expect(() => compileClientPath(path)({ b: segments })).toThrow(
					new Error('rest param "b" cannot contain an empty segment'),
				);
			},
		);
	});

	describe("grammar parity with the server", () => {
		it.each([
			String.raw`/a\b`,
			String.raw`/a/:b\c`,
			"/a?/:b",
			"/...a/...b",
			"/...a?/x/...b?",
			"/a/*",
			"/a/*?/:b",
			"/x/:a?/:a?",
			"/:1a?/:b?",
			"/:?/...b",
		])("should throw what compilePathPattern throws for %p", (path) => {
			let expected: unknown;

			try {
				compilePathPattern(path);
			} catch (error) {
				expected = error;
			}

			expect(expected).toBeInstanceOf(Error);
			expect(() => compileClientPath(path)).toThrow(expected);
		});

		it("should name the second rest like the server", () => {
			expect(() => compileClientPath("/...a/...b")).toThrow(
				new Error(
					'route path "/...a/...b" has more than one rest param',
				),
			);
		});
	});

	describe("round trip of ambiguous paths", () => {
		it.each<
			[
				path: string,
				params: Readonly<Record<string, unknown>>,
				misrouted: string,
			]
		>([
			["/:a?/:b?", { b: "v1" }, "b"],
			["/x/:a?/:b?", { b: "v1" }, "b"],
			["/:a?/...r", { r: ["v1", "v2"] }, "r"],
			["/...r?/:p?", { p: "v2", r: ["v1"] }, "p"],
			["/:x?/x/:y?", { y: "x" }, "y"],
			["/:a?/:b?/:c?", { b: "v1", c: "v2" }, "c"],
		])("should reject %p with %p", (path, params, misrouted) => {
			expect(() => compileClientPath(path)(params)).toThrow(
				new Error(
					`path param "${misrouted}" would reach the server as another param`,
				),
			);
		});

		it.each<[path: string, params: Readonly<Record<string, unknown>>]>([
			["/:a?/:b?", {}],
			["/:a?/:b?", { a: "v1" }],
			["/:a?/:b?", { a: "v1", b: "v2" }],
			["/:a?/...r", { a: "v1", r: ["v2", "v3"] }],
			["/...r?/:p?", { r: ["v1", "v2"] }],
			["/:x?/x/:y?", { x: "x" }],
			["/:x?/x/:y?", { y: "v1" }],
			["/:x?/x/:y?", { x: "x", y: "x" }],
			["/café/:a?/:b?", { a: "é", b: "v1" }],
			["/lit/a#b?c/:a?/:b?", { a: "v1" }],
		])("should build %p with %p as the server reads it", (path, params) => {
			expect(matchServer(path, compileClientPath(path)(params))).toEqual(
				params,
			);
		});

		it("should never build a path the server reads as other params", () => {
			const next = random(7);
			const pick = <Item>(items: readonly Item[]): Item =>
				items[Math.floor(next() * items.length)]!;
			const words = ["x", "y", "a", "posts", "v1"];

			let built = 0;
			let rejected = 0;

			for (let n = 0; n < 4000; n++) {
				const parts: string[] = [];
				const params: Record<string, unknown> = {};
				const count = 1 + Math.floor(next() * 4);

				for (let i = 0; i < count; i++) {
					if (next() < 0.4) {
						parts.push(pick(words));
					}

					const rest = next() < 0.3;
					const optional = next() < 0.5;

					parts.push(
						`${rest ? "..." : ":"}p${i}${optional ? "?" : ""}`,
					);

					if (!optional || next() < 0.5) {
						params[`p${i}`] = rest
							? Array.from(
									{ length: 1 + Math.floor(next() * 3) },
									() => pick(words),
								)
							: pick(words);
					}
				}

				if (next() < 0.3) {
					parts.push(pick(words));
				}

				const path = `/${parts.join("/")}`;

				let url: string;

				try {
					url = compileClientPath(path)(params);
				} catch (error) {
					expect((error as Error).message).toMatch(
						/would reach the server as another param$|has more than one rest param$/u,
					);

					rejected++;

					continue;
				}

				built++;

				expect([path, matchServer(path, url)]).toEqual([path, params]);
			}

			expect(built).toBeGreaterThan(2000);
			expect(rejected).toBeGreaterThan(500);
		});
	});

	describe("errors", () => {
		it.each<[value: unknown]>([
			[["a/b"]],
			[["ok", String.raw`a\b`]],
			[["a\u0000"]],
			["a/b"],
		])("should reject a rest param holding %p", (value) => {
			expect(() =>
				compileClientPath("/f/...path")({ path: value }),
			).toThrow(
				String.raw`rest param "path" cannot contain "/", "\" or NUL`,
			);
		});

		it.each(["/a/:b", "/a/...b"])(
			"should throw a URIError on a lone surrogate in %p",
			(path) => {
				expect(() =>
					compileClientPath(path)({
						b: String.fromCharCode(0xd8_00),
					}),
				).toThrow(URIError);
			},
		);
	});

	describe("symmetry with the server", () => {
		it.each(VALUES)("should round-trip the param %p", (value) => {
			const path = "/a/:b/c";

			expect(
				matchServer(path, compileClientPath(path)({ b: value })),
			).toEqual({ b: value });
		});

		it.each<string[]>([
			[],
			["v1"],
			VALUES.filter((value) => !value.includes("/")),
		])("should round-trip the rest segments %p", (...segments) => {
			const path = "/a/...b?";

			expect(
				matchServer(path, compileClientPath(path)({ b: segments })),
			).toEqual(segments.length === 0 ? {} : { b: segments });
		});

		it.each<[path: string, params: Record<string, unknown>]>([
			["/", {}],
			["/café x/:id", { id: "v1" }],
			["/:userId/:file_ext", { file_ext: "b c", userId: "a" }],
			["/users/:id/", { id: "a/b" }],
			["/o/:a?/:b?", { a: "v1" }],
			["/o/:a?/:b?", {}],
			["/:a/x/...rest", { a: "𝄞", rest: ["é", "a b"] }],
		])("should match the server pattern of %p with %p", (path, params) => {
			expect(matchServer(path, compileClientPath(path)(params))).toEqual(
				params,
			);
		});
	});
});
