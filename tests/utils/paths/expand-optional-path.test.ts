import { describe, expect, it } from "bun:test";

import { expandOptionalPath } from "@/utils/paths/expand-optional-path";

import { pathMatcher } from "../../helpers/path-matcher";

const SEGMENTS = ["a", "b", "x", ""] as const;

const urls = (() => {
	const all: string[] = ["/"];

	let level: string[][] = [[]];

	for (let length = 1; length <= 4; length++) {
		const next: string[][] = [];

		for (const prefix of level) {
			for (const segment of SEGMENTS) {
				next.push([...prefix, segment]);
			}
		}

		level = next;

		for (const segments of level) {
			all.push(`/${segments.join("/")}`);
		}
	}

	return all;
})();

describe("expandOptionalPath", () => {
	it.each([
		["/", ["/"]],
		["/a/:b", ["/a/:b"]],
		["/:a?", ["/", "/:a"]],
		["/:a?/", ["/", "/:a/"]],
		["/:lang?/about", ["/about", "/:lang/about"]],
		["/:a?/:b?/x", ["/x", "/:a/x", "/:a/:b/x"]],
		["/a/:x?/b/:y?", ["/a/b", "/a/b/:y", "/a/:x/b", "/a/:x/b/:y"]],
		["/a/...r?/b", ["/a/b", "/a/...r/b"]],
		["/a/...r?", ["/a/...r?"]],
		["/...r?", ["/...r?"]],
		["/a/:b?/...r?", ["/a", "/a/:b/...r?"]],
		["/:p1?/:p2?/...r1?", ["/", "/:p1", "/:p1/:p2/...r1?"]],
	])("should expand %j into %j", (path, expected) => {
		expect(expandOptionalPath(path)).toEqual(expected);
	});

	it.each([
		"/:a?",
		"/:a?/",
		"/:lang?/about",
		"/:a?/:b?/x",
		"/a/:x?/b/:y?",
		"/a/...r?/b",
		"/a/:b?/...r?",
		"/:p1?/:p2?/...r1?",
		"/x/:a?/:b?/",
	])(
		"should match with the forms of %j exactly the urls it matches",
		(path) => {
			const whole = pathMatcher(path);
			const forms = expandOptionalPath(path).map((form) =>
				pathMatcher(form),
			);

			for (const url of urls) {
				expect({
					matched: forms.some((form) => form.test(url)),
					url,
				}).toEqual({ matched: whole.test(url), url });
			}
		},
	);
});
