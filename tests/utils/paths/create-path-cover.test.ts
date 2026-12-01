import { describe, expect, it } from "bun:test";

import { compilePathPattern } from "@/utils/paths/compile-path-pattern";
import { createPathCover } from "@/utils/paths/create-path-cover";

import { pathMatcher } from "../../helpers/path-matcher";
import { random } from "../../helpers/random";

const SEGMENTS = ["a", "b", "z", ""] as const;
const MAX_SEGMENTS = 5;
const TRIALS = 400;

const urls = (() => {
	const all: string[] = [];
	let level: string[][] = [[]];

	for (let length = 1; length <= MAX_SEGMENTS; length++) {
		level = level.flatMap((prefix) =>
			SEGMENTS.map((segment) => [...prefix, segment]),
		);

		for (const segments of level) {
			all.push(`/${segments.join("/")}`);
		}
	}

	return all;
})();

const isCoveredByReference = (
	path: string,
	earlier: readonly string[],
): boolean => {
	const own = pathMatcher(path);
	const others = earlier.map((other) => pathMatcher(other));

	return urls.every(
		(url) => !own.test(url) || others.some((other) => other.test(url)),
	);
};

const findCoveringPaths = (
	path: string,
	earlier: readonly string[],
): string[] | undefined => {
	const cover = createPathCover();

	for (const other of earlier) {
		cover.add(other);
	}

	return cover.cover(path);
};

const next = random(0x2f_6b_1d);

const pick = (limit: number): number => Math.floor(next() * limit);

const randomPath = (): string => {
	const count = 1 + pick(3);
	const parts: string[] = [];

	for (let i = 0; i < count; i++) {
		const kind = pick(7);

		if (kind < 2) {
			parts.push(SEGMENTS[pick(i === count - 1 ? 3 : 2)]!);
		} else if (kind === 2 && i === count - 1) {
			parts.push("");
		} else if (kind < 5) {
			parts.push(`:p${i}${kind === 4 ? "?" : ""}`);
		} else {
			parts.push(`...r${i}${kind === 6 ? "?" : ""}`);
		}
	}

	const path = `/${parts.join("/")}`;

	try {
		compilePathPattern(path);

		return path;
	} catch {
		return randomPath();
	}
};

describe("utils/paths/create-path-cover", () => {
	it.each<[string, string[], string[] | undefined]>([
		["/a/:id?", ["/a", "/a/:id"], ["/a", "/a/:id"]],
		["/a/:id?", ["/a/:id"], undefined],
		[
			"/a/...rest",
			["/a/:id", "/a/:id/...more"],
			["/a/:id", "/a/:id/...more"],
		],
		["/a/...rest?", ["/a", "/a/...rest"], undefined],
		["/a/...rest?", ["/a", "/a/...rest", "/a/:a/"], undefined],
		["/b/...r", ["/b/:a/...s?"], ["/b/:a/...s?"]],
		["/b/...r", ["/z", "/b/:a/...s?", "/b/a"], ["/b/:a/...s?"]],
		["/a/:x?/:y", ["/a/:z/:w?"], ["/a/:z/:w?"]],
		["/:a?/:b?", ["/:c?/:d?"], ["/:c?/:d?"]],
		["/...p?", ["/:a?", "/:a/...r"], undefined],
		["/...p?", ["/...q", "/", "//...q"], undefined],
		["/...p?", ["/", "/...q?"], ["/...q?"]],
		["/:a?/b", ["/b", "/:a/b"], ["/b", "/:a/b"]],
		["/:a?/b", ["/:a/b"], undefined],
		["/a/", ["/a/:x"], undefined],
		["/a/...r?", ["/a", "/a/...s?"], ["/a/...s?"]],
		["/...p?", ["/:a?/...r?"], undefined],
		["/a/", ["/a/...r?"], ["/a/...r?"]],
		["/a/b/:x?", ["/a", "/a/...r"], ["/a/...r"]],
		[
			"/:p/...r",
			["/b/...s", "/:q?/b/:w", "/...s/:q?/:w"],
			["/...s/:q?/:w"],
		],
	])("should cover %j with %j as %j", (path, earlier, covering) => {
		expect(findCoveringPaths(path, earlier)).toEqual(covering);
		expect(isCoveredByReference(path, earlier)).toBe(
			covering !== undefined,
		);
	});

	it("should agree with the compiled patterns on random routes", () => {
		const mismatches: string[] = [];

		for (let trial = 0; trial < TRIALS; trial++) {
			const path = randomPath();
			const earlier = Array.from({ length: 1 + pick(3) }, randomPath);
			const covering = findCoveringPaths(path, earlier);

			if (
				(covering !== undefined) !==
					isCoveredByReference(path, earlier) ||
				(covering !== undefined &&
					!isCoveredByReference(path, covering))
			) {
				mismatches.push(`${path} <- ${earlier.join(" ")}`);
			}
		}

		expect(mismatches).toEqual([]);
	});
});
