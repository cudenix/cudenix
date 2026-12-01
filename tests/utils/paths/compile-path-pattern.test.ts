import { describe, expect, it } from "bun:test";

import {
	compilePathPattern,
	toStrictPattern,
} from "@/utils/paths/compile-path-pattern";

import { pathMatcher } from "../../helpers/path-matcher";
import { random } from "../../helpers/random";

const PARAM_BARE = String.raw`\/[^/\\\s?#]+`;
const REST_SEGMENT_BARE = String.raw`(?![^/\\\s?#]*%(?:2[fF]|5[cC]|00))[^/\\\s?#]+`;
const REST_BARE = String.raw`\/(?:${REST_SEGMENT_BARE}/)*${REST_SEGMENT_BARE}`;
const PARAM = String.raw`\/([^/\\\s?#]+)`;
const REST = String.raw`\/((?:[^/\\\s?#]+/)*(?:[^/\\\s?#]+))`;
const ROOT_TAIL = String.raw`\/([^\\\s?#]+)`;
const ROOT_TAIL_BARE = String.raw`\/(?![^\\\s?#]*%(?:2[fF]|5[cC]|00))[^\\\s?#]+`;
const INNER_TAIL = String.raw`\/([^\\\s?#]*)`;
const INNER_TAIL_BARE = String.raw`\/(?![^\\\s?#]*%(?:2[fF]|5[cC]|00))[^\\\s?#]*`;

const perChar = (bare: string): string =>
	bare
		.replaceAll(
			REST_SEGMENT_BARE,
			String.raw`(?:(?!%2[fF]|%5[cC]|%00)[^/\\\s?#])+`,
		)
		.replaceAll(
			String.raw`\/(?![^\\\s?#]*%(?:2[fF]|5[cC]|00))[^\\\s?#]`,
			String.raw`\/(?:(?!%2[fF]|%5[cC]|%00)[^\\\s?#])`,
		);

const flat = (path: string): RegExp => {
	const segments = path.split("/").slice(1);
	const body = segments
		.map((segment) => {
			const isOptional = segment.endsWith("?");
			const piece = segment.startsWith("...")
				? REST
				: segment.startsWith(":")
					? PARAM
					: `\\/${segment}`;

			return isOptional ? `(?:${piece})?` : piece;
		})
		.join("");

	return new RegExp(
		`^${segments.every((segment) => segment.endsWith("?")) ? `(?:${body}|\\/)` : body}()$`,
		"u",
	);
};

describe("compilePathPattern", () => {
	describe("output", () => {
		it.each<
			[
				path: string,
				pattern: string,
				bare: string,
				paramKeys: string[],
				paramFlags: number[],
				ranks: number[],
			]
		>([
			["/", String.raw`\/()`, String.raw`\/`, [], [], [0]],
			["/a/b", String.raw`\/a\/b()`, String.raw`\/a\/b`, [], [], [0, 0]],
			[
				"/a/b/",
				String.raw`\/a\/b\/()`,
				String.raw`\/a\/b\/`,
				[],
				[],
				[0, 0, 0],
			],
			["/:p1", `${PARAM}()`, PARAM_BARE, ["p1"], [0], [1]],
			["/:p1/", `${PARAM}\\/()`, `${PARAM_BARE}\\/`, ["p1"], [0], [1, 0]],
			[
				"/a/:p1?",
				String.raw`\/a(?:${PARAM})?()`,
				String.raw`\/a(?:${PARAM_BARE})?`,
				["p1"],
				[0],
				[0, 2],
			],
			["/...r1", `${REST}()`, REST_BARE, ["r1"], [2], [3]],
			[
				"/...r1?",
				String.raw`(?:(?:${ROOT_TAIL})?|\/)()`,
				String.raw`(?:(?:${ROOT_TAIL_BARE})?|\/)`,
				["r1"],
				[2],
				[4],
			],
			[
				"/a/...r1?/b",
				String.raw`\/a(?:${REST})?\/b()`,
				String.raw`\/a(?:${REST_BARE})?\/b`,
				["r1"],
				[2],
				[0, 4, 0],
			],
			[
				"/a/...r1?",
				String.raw`\/a(?:${INNER_TAIL})?()`,
				String.raw`\/a(?:${INNER_TAIL_BARE})?`,
				["r1"],
				[2],
				[0, 4],
			],
			["/..a", String.raw`\/\.\.a()`, String.raw`\/\.\.a`, [], [], [0]],
			["/*a", String.raw`\/\*a()`, String.raw`\/\*a`, [], [], [0]],
			[
				"/:p1?",
				String.raw`(?:(?:${PARAM})?|\/)()`,
				String.raw`(?:(?:${PARAM_BARE})?|\/)`,
				["p1"],
				[0],
				[2],
			],
			[
				"/a/:p1?/:p2?/b/:p3?",
				String.raw`\/a(?:${PARAM}(?:${PARAM})?)?\/b(?:${PARAM})?()`,
				String.raw`\/a(?:${PARAM_BARE}(?:${PARAM_BARE})?)?\/b(?:${PARAM_BARE})?`,
				["p1", "p2", "p3"],
				[0, 0, 0],
				[0, 2, 2, 0, 2],
			],
			[
				"/:p1?/...r1?",
				String.raw`(?:(?:${PARAM}(?:${INNER_TAIL})?)?|\/)()`,
				String.raw`(?:(?:${PARAM_BARE}(?:${INNER_TAIL_BARE})?)?|\/)`,
				["p1", "r1"],
				[0, 2],
				[2, 4],
			],
			[
				"/a/:p1/...r1/b",
				String.raw`\/a${PARAM}${REST}\/b()`,
				String.raw`\/a${PARAM_BARE}${REST_BARE}\/b`,
				["p1", "r1"],
				[0, 2],
				[0, 1, 3, 0],
			],
			[
				"/:_a$1/...$b",
				`${PARAM}${REST}()`,
				`${PARAM_BARE}${REST_BARE}`,
				["_a$1", "$b"],
				[0, 2],
				[1, 3],
			],
		])(
			"should compile %j",
			(path, pattern, bare, paramKeys, paramFlags, ranks) => {
				const { first, ...compiled } = compilePathPattern(path);

				expect(typeof first).toBe("string");
				expect(compiled).toEqual({
					bare,
					paramFlags,
					paramKeys,
					pattern,
					ranks,
				});
			},
		);
	});

	describe("first segment", () => {
		it.each([
			["/", ""],
			["/a/b", "a"],
			["/a.b/:x?", "a.b"],
			["/:p", ":"],
			["/:p?/a", ":"],
			["/...r?", ":"],
			["/...r/a", ":"],
		])("should key %j by %j", (path, first) => {
			expect(compilePathPattern(path).first).toBe(first);
		});
	});

	describe("errors", () => {
		it.each([
			[
				String.raw`/a\b`,
				String.raw`route path "/a\b" cannot contain a backslash`,
			],
			["/a/*", 'route path "/a/*" uses "*"; use ...name or ...name?'],
			["/a/*?", 'route path "/a/*?" uses "*"; use ...name or ...name?'],
			[
				"/a/b?",
				'route path "/a/b?" makes the static segment "b" optional; only :name? and ...name? can be optional',
			],
			["/a/:", 'route path "/a/:" has an invalid param name ""'],
			["/a/...?", 'route path "/a/...?" has an invalid param name ""'],
			["/a/:1a", 'route path "/a/:1a" has an invalid param name "1a"'],
			[
				"/a/:id.json",
				'route path "/a/:id.json" has an invalid param name "id.json"',
			],
			["/a/:a-b", 'route path "/a/:a-b" has an invalid param name "a-b"'],
			["/a/:a/:a?", 'route path "/a/:a/:a?" repeats the param name "a"'],
			["/:a/...a", 'route path "/:a/...a" repeats the param name "a"'],
			[
				"/...a/x/...b",
				'route path "/...a/x/...b" has more than one rest param',
			],
			[
				"/...a?/...b?",
				'route path "/...a?/...b?" has more than one rest param',
			],
			[
				"/a/..",
				'route path "/a/.." has the dot segment "..", which a url never keeps',
			],
			[
				"/b/.",
				'route path "/b/." has the dot segment ".", which a url never keeps',
			],
			[
				"/c/%2e%2E",
				'route path "/c/%2e%2E" has the dot segment "%2e%2E", which a url never keeps',
			],
			[
				"/.%2e/d",
				'route path "/.%2e/d" has the dot segment ".%2e", which a url never keeps',
			],
			[
				"/%2E",
				'route path "/%2E" has the dot segment "%2E", which a url never keeps',
			],
		])("should reject %j", (path, message) => {
			expect(() => compilePathPattern(path)).toThrow(message);
		});
	});

	describe("static segments", () => {
		it.each([
			["/a$()*+.[]|", String.raw`\/a\$\(\)\*\+\.\[\]\|()`],
			[
				'/a"#<>?^`{}b',
				String.raw`\/a%22%23%3[Cc]%3[Ee]%3[Ff]%5[Ee]%60%7[Bb]%7[Dd]b()`,
			],
			["/a b\t\u007F", String.raw`\/a%20b%09%7[Ff]()`],
			["/!%&',-09:;=@AZ_az~", String.raw`\/!%&',-09:;=@AZ_az~()`],
			["/café", String.raw`\/caf%[Cc]3%[Aa]9()`],
			["/😀", String.raw`\/%[Ff]0%9[Ff]%98%80()`],
			["/a\uD800", String.raw`\/a%[Ee][Ff]%[Bb][Ff]%[Bb][Dd]()`],
		])("should compile %j to %j", (path, pattern) => {
			expect(compilePathPattern(path).pattern).toBe(pattern);
		});

		it.each([
			"/a$()*+.[]|",
			"/!%&',-09:;=@AZ_az~",
			"/café",
			"/😀",
			"/a\uD800",
		])("should match the pathname the url parser builds for %j", (path) => {
			const { pathname } = new URL(`http://localhost${path}`);

			expect(pathMatcher(path).test(pathname)).toBe(true);
			expect(pathMatcher(path).test(pathname.toLowerCase())).toBe(
				path !== "/!%&',-09:;=@AZ_az~",
			);
		});
	});

	describe("encoded statics", () => {
		it("should match the pathname the url parser builds for every code unit inside a static", () => {
			const mismatches: number[] = [];

			for (let charCode = 0; charCode <= 0xff_ff; charCode++) {
				const character = String.fromCharCode(charCode);

				// the url parser drops a raw tab or newline, which a client sends percent-encoded
				if ("/?#\\\t\n\r".includes(character)) {
					continue;
				}

				const path = `/a${character}b`;
				const { pathname } = new URL(`http://localhost${path}`);

				if (!pathMatcher(path).test(pathname)) {
					mismatches.push(charCode);
				}
			}

			expect(mismatches).toEqual([]);
		});
	});

	describe("consecutive optionals", () => {
		it.each([
			"/a/:p1?/:p2?",
			"/:p1?/:p2?/:p3?",
			"/a/:p1?/:p2?/b",
			"/:p1?/:p2?/...r1?",
			"/a/:p1?/x/:p2?/:p3?",
			"/:p1?/...r1",
		])("should capture like the flat pattern for %j", (path) => {
			const nested = pathMatcher(path);
			const reference = flat(path);

			for (const input of [
				"",
				"/",
				"/a",
				"/a/",
				"/a/v1",
				"/a/v1/v2",
				"/a/v1/v2/v3",
				"/a/v1/b",
				"/a/v1/v2/b",
				"/a/x",
				"/a/v1/x/v2",
				"/a/v1/x/v2/v3",
				"/v1",
				"/v1/v2",
				"/v1/v2/v3/v4",
			]) {
				expect(nested.exec(input)?.slice(1)).toEqual(
					reference.exec(input)?.slice(1),
				);
			}
		});
	});

	describe("matching", () => {
		it.each<[string, string, (string | undefined)[]]>([
			["/", "/", []],
			["/a/", "/a/", []],
			["/a.b", "/a.b", []],
			["/a/:p1", "/a/v1", ["v1"]],
			["/a/:p1/", "/a/v1/", ["v1"]],
			["/a/:p1?", "/a", [undefined]],
			["/a/:p1?", "/a/v1", ["v1"]],
			["/a/:p1/b/:p2", "/a/v1/b/v2", ["v1", "v2"]],
			["/a/...r1", "/a/v1/v2/v3", ["v1/v2/v3"]],
			["/a/...r1?", "/a", [undefined]],
			["/a/...r1?", "/a/", [""]],
			["/a/...r1?", "/a/v1/", ["v1/"]],
			["/a/...r1?", "/a//v1", ["/v1"]],
			["/...r1?", "/", [undefined]],
			["/...r1?", "//", ["/"]],
			["/...r1?", "/v1/", ["v1/"]],
			["/a.b", "/a.b", []],
			["/a..b", "/a..b", []],
			["/a...b", "/a...b", []],
			["/...r1/a", "/v1/v2/a", ["v1/v2"]],
			["/:p1?", "", [undefined]],
			["/:p1?", "/", [undefined]],
			["/:p1?", "/v1", ["v1"]],
		])(
			"should compile %j so that %j captures %j",
			(path, input, captures) => {
				const match = pathMatcher(path).exec(input);

				expect<(string | undefined)[] | undefined>(
					match?.slice(1, -1),
				).toEqual(captures);
				expect(match?.at(-1)).toBe("");
			},
		);

		it.each([
			["/", "/a"],
			["/a", "/a/"],
			["/a/", "/a"],
			["/a.b", "/aXb"],
			["/a/:p1", "/a"],
			["/a/:p1", "/a/"],
			["/a/:p1/", "/a/v1"],
			["/a/:p1", "/a/v1/v2"],
			["/a/:p1", "/a/v1 v2"],
			["/a/:p1", "/a/v1?v2"],
			["/a/:p1", "/a/v1#v2"],
			["/a/...r1", "/a"],
			["/a/...r1", "/a/v1/"],
			["/a/...r1?/b", "/a/v1//b"],
			["/a/...r1?", "/ab"],
			["/a/...r1", "/a/v1?v2"],
			["/:p1?", "/v1/v2"],
		])("should compile %j so that it rejects %j", (path, input) => {
			expect(pathMatcher(path).test(input)).toBe(false);
		});
	});

	describe("bare rest", () => {
		it("should match like a check of every char, over random paths", () => {
			const pieces = [
				"a",
				"/",
				"%2F",
				"%2f",
				"%5C",
				"%00",
				"%2",
				"%",
				"\\",
				" ",
				"?",
				"b",
			];
			const next = random(31);

			for (const path of [
				"/a/...r",
				"/a/...r/b",
				"/...r?",
				"/a/...r?",
				"/:p/...r",
			]) {
				const { bare } = compilePathPattern(path);
				const lookahead = new RegExp(`^(?:${bare})$`, "u");
				const reference = new RegExp(`^(?:${perChar(bare)})$`, "u");

				expect(perChar(bare)).not.toBe(bare);

				for (let run = 0; run < 5000; run++) {
					let input = path.startsWith("/a") ? "/a/" : "/x/";

					for (let i = Math.floor(next() * 8); i > 0; i--) {
						input += pieces[Math.floor(next() * pieces.length)]!;
					}

					if (path.endsWith("/b")) {
						input += "/b";
					}

					expect({
						input,
						matched: lookahead.test(input),
						path,
					}).toEqual({ input, matched: reference.test(input), path });
				}
			}
		});

		// a check per char makes the RegExp engine fall back to its interpreter past ~32 KiB, which takes the 64 KiB run 30x longer than the 16 KiB one
		it("should match a path near the 64 KiB target limit as fast per byte as a short one", () => {
			const regexp = new RegExp(
				`^(?:${compilePathPattern("/a/...r").bare})$`,
				"u",
			);
			const fastest = (input: string): number => {
				let best = Number.POSITIVE_INFINITY;

				for (let i = 0; i < 7; i++) {
					const started = Bun.nanoseconds();

					regexp.test(input);

					best = Math.min(best, (Bun.nanoseconds() - started) / 1e6);
				}

				return best;
			};
			const short = `/a/${"b/".repeat(8000)}c`;
			const long = `/a/${"b/".repeat(32_000)}c`;

			expect(regexp.test(long)).toBe(true);
			expect(fastest(long)).toBeLessThan(10 * fastest(short) + 0.5);
		});
	});

	describe("toStrictPattern", () => {
		it.each(["/f/...r", "/f/...r/x", "/...r?", "/f/...r?", "/f/:id", "/f"])(
			"should capture in %j exactly the urls its bare pattern matches",
			(path) => {
				const { bare, pattern } = compilePathPattern(path);
				const strict = new RegExp(`^${toStrictPattern(pattern)}$`, "u");
				const allowed = new RegExp(`^${bare}$`, "u");

				for (const url of [
					"/f",
					"/f/",
					"/f/a",
					"/f/a/x",
					"/f/a%2Fb",
					"/f/a%2fb/x",
					"/f/a%5Cb",
					"/f/a%00",
					"/f/a/b%2F",
					"/f/a%41",
				]) {
					expect({ matched: strict.test(url), url }).toEqual({
						matched: allowed.test(url),
						url,
					});
				}
			},
		);
	});
});
