import { describe, expect, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { ok } from "@/core/reply";
import { compilePathPattern } from "@/utils/paths/compile-path-pattern";
import { expandOptionalPath } from "@/utils/paths/expand-optional-path";

import { random } from "../../helpers/random";

const COVER_SEGMENTS = ["a", "b", "z", ""] as const;
// "w" stands for every value no route names, so a param is never covered by statics alone
const URL_SEGMENTS = [...COVER_SEGMENTS, "w"] as const;

const coverUrls = (() => {
	const all: string[] = [];

	let level: string[][] = [[]];

	for (let length = 1; length <= 5; length++) {
		const next: string[][] = [];

		for (const prefix of level) {
			for (const segment of URL_SEGMENTS) {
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

const randomRoutePath = (pick: (limit: number) => number): string => {
	const parts: string[] = [];
	const count = 1 + pick(3);

	for (let i = 0; i < count; i++) {
		const kind = pick(8);

		parts.push(
			kind < 3
				? COVER_SEGMENTS[pick(i === count - 1 ? 4 : 2)]!
				: kind < 5
					? `:p${i}${kind === 4 ? "?" : ""}`
					: kind < 7
						? `...r${i}${kind === 6 ? "?" : ""}`
						: "a",
		);
	}

	const path = `/${parts.join("/")}`;

	try {
		compilePathPattern(path);

		return path;
	} catch {
		return randomRoutePath(pick);
	}
};

const matcherOf = (path: string): RegExp =>
	new RegExp(`^${compilePathPattern(path).pattern}$`, "u");

const deadRoutes = (paths: readonly string[]): string[] => {
	const compiled = paths.map((path, index) => ({
		forms: expandOptionalPath(path).map((form) => matcherOf(form)),
		index,
		matcher: matcherOf(path),
		path,
		ranks: compilePathPattern(path).ranks,
	}));
	const sorted = compiled.toSorted((a, b) => {
		for (let i = 0; i < Math.min(a.ranks.length, b.ranks.length); i++) {
			if (a.ranks[i] !== b.ranks[i]) {
				return a.ranks[i]! - b.ranks[i]!;
			}
		}

		return a.ranks.length - b.ranks.length || a.index - b.index;
	});

	return sorted
		.filter((route, position) =>
			route.forms.some((form) =>
				coverUrls.every(
					(url) =>
						!form.test(url) ||
						sorted
							.slice(0, position)
							.some((earlier) => earlier.matcher.test(url)),
				),
			),
		)
		.map((route) => route.path);
};
describe("core/compile/duplicates", () => {
	it.each([
		[
			"two static routes",
			() =>
				new Module()
					.route("GET", "/same", ok("first"))
					.route("GET", "/same", ok("second")),
			'duplicate route "GET /same": "GET /same" already matches it',
		],
		[
			"two param routes with different names",
			() =>
				new Module()
					.route("GET", "/same/:x", ok("first"))
					.route("GET", "/same/:y", ok("second")),
			'duplicate route "GET /same/:y": "GET /same/:x" already matches it',
		],
		[
			"a module used twice",
			() => {
				const used = new Module().route("POST", "/a", ok("a"));

				return new Module().use(used).use(used);
			},
			'duplicate route "POST /a": "POST /a" already matches it',
		],
		[
			"two paths that normalize to the same route",
			() =>
				new Module()
					.route("GET", "/a/b", ok("first"))
					.use(
						new Module({ prefix: "/a/" }).route(
							"GET",
							"//b",
							ok("second"),
						),
					),
			'duplicate route "GET /a/b": "GET /a/b" already matches it',
		],
		[
			"an optional first segment that a static and a param with a rest cover",
			() =>
				new Module()
					.route("GET", "/:p/...r", ok("rest"))
					.route("GET", "/a", ok("static"))
					.route("GET", "/:p?/a", ok("optional")),
			'duplicate route "GET /:p?/a": "GET /a" and "GET /:p/...r" already match it',
		],
	] as const)("should throw for %s", (_, module, message) => {
		expect(() => new Cudenix(module()).compile()).toThrow(message);
	});

	it("should reject a route exactly when earlier routes answer every url it matches", () => {
		const next = random(0x5e_ed);
		const pick = (limit: number): number => Math.floor(next() * limit);
		const mismatches: string[] = [];

		for (let trial = 0; trial < 600; trial++) {
			const paths = Array.from({ length: 2 + pick(5) }, () =>
				randomRoutePath(pick),
			);
			let module: AnyModule = new Module();

			for (const path of paths) {
				module = module.route("GET", path as "/a", ok(path));
			}

			const dead = deadRoutes(paths);

			let thrown: string | undefined;

			try {
				new Cudenix(module).compile();
			} catch (error) {
				thrown = (error as Error).message;
			}

			const named = /^(?:duplicate )?route "GET (?<path>[^"]+)"/u.exec(
				thrown ?? "",
			)?.groups?.path;

			if (
				(thrown === undefined) !== (dead.length === 0) ||
				(named !== undefined && !dead.includes(named))
			) {
				mismatches.push(`${paths.join(" ")} -> ${thrown ?? "ok"}`);
			}
		}

		expect(mismatches).toEqual([]);
	});

	it("should reject a second GET on the path of a ws route", () => {
		const module = new Module()
			.ws("/w", {})
			.route("GET", "/w", ok("first"))
			.route("GET", "/w", ok("second"));

		expect(() => new Cudenix(module).compile()).toThrow(
			'duplicate route "GET /w": "GET /w" already matches it',
		);
	});

	it("should accept a declared HEAD next to its GET and the synthetic OPTIONS of every pattern", async () => {
		const app = new Cudenix(
			new Module()
				.route("GET", "/a", ok("get"))
				.route("HEAD", "/a", ok(null))
				.route("POST", "/a", ok("post"))
				.route("GET", "/u/:id", ok("user"))
				.route("DELETE", "/u/:uid", ok("deleted")),
		).compile();

		const head = await app.fetch(
			new Request("http://localhost/a", { method: "HEAD" }),
		);
		const options = await app.fetch(
			new Request("http://localhost/u/1", { method: "OPTIONS" }),
		);

		expect(head.status).toBe(204);
		expect(options.status).toBe(204);
		expect(options.headers.get("allow")).toBe("DELETE, GET, HEAD, OPTIONS");
	});
});
