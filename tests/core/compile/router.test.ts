import { describe, expect, it } from "bun:test";

import {
	createMethodData,
	dispatch,
	type Endpoint,
	find,
	type MethodData,
	type RouterEntry,
} from "@/core/compile/router";
import { Cudenix } from "@/core/cudenix";
import { parseParams } from "@/core/handle";
import { type AnyModule, Module } from "@/core/module";
import { ok } from "@/core/reply";
import type { AnyRoute } from "@/core/route";
import { compilePathPattern } from "@/utils/paths/compile-path-pattern";

import { random } from "../../helpers/random";

interface Hit {
	index: number;
	params: Record<string, unknown> | undefined;
}

const ORIGIN = "http://localhost";

const MISS = { index: -1, params: undefined };

const miss = (): Response => MISS as unknown as Response;

const createEntries = (
	paths: readonly string[],
	unmarked: ReadonlySet<number> = new Set(),
): RouterEntry[] =>
	paths.map((path, index) => {
		const { bare, paramFlags, paramKeys, pattern } =
			compilePathPattern(path);
		const isMarked = !unmarked.has(index);

		return {
			chain: [],
			createDispatch: isMarked
				? (endpoint: Endpoint): Endpoint["dispatch"] =>
						((
							request: Request,
							_server: unknown,
							match?: RegExpExecArray,
						) => ({
							index,
							params:
								paramKeys.length === 0
									? undefined
									: parseParams(endpoint, request, match),
						})) as unknown as Endpoint["dispatch"]
				: undefined,
			notFound: miss,
			paramFlags,
			paramKeys,
			path,
			pattern: isMarked ? pattern : bare,
			response: undefined,
			route: { path } as unknown as AnyRoute,
		};
	});

const resolve = (methodData: MethodData, url: string): Hit =>
	dispatch(methodData, { url } as Request, undefined) as unknown as Hit;

const reference = (paths: readonly string[], url: string): Hit => {
	for (let index = 0; index < paths.length; index++) {
		const { paramFlags, paramKeys, pattern } = compilePathPattern(
			paths[index]!,
		);
		const match = new RegExp(
			`^(?:https?:\\/\\/[^\\s\\/]+)?(?:${pattern})(?![^?#])`,
			"u",
		).exec(url);

		if (match !== null) {
			return {
				index,
				params:
					paramKeys.length === 0
						? undefined
						: parseParams(
								{
									matchOffset: 1,
									paramFlags,
									paramKeys,
								} as Endpoint,
								{ url } as Request,
								match,
							),
			};
		}
	}

	return MISS;
};

const STATIC_WORDS = ["a", "b", "users", "v1", "café", "x.y", "item-1"];

const createTable = (
	shape: string,
	size: number,
	next: () => number,
): string[] => {
	const paths = new Set<string>();

	while (paths.size < size) {
		const index = paths.size;
		const pick = (list: readonly string[]): string =>
			list[Math.floor(next() * list.length)]!;
		const tail = [
			pick(STATIC_WORDS),
			`:p${index}`,
			`:o${index}?`,
			`...r${index}`,
			`...q${index}?`,
		];
		const segments: string[] = [];

		if (shape === "api") {
			segments.push("api", "v1", `r${index}`);
		} else if (shape === "dynamic-first" && index % 2 === 0) {
			segments.push(`:d${index}`, `r${index}`);
		} else if (shape === "param-prefix") {
			segments.push(":tenant", `r${index}`);
		} else {
			segments.push(`r${index}`);
		}

		const extra = Math.floor(next() * 3);

		let hasRest = false;

		for (let i = 0; i < extra; i++) {
			const segment = pick(hasRest ? tail.slice(0, 3) : tail);

			hasRest ||= segment.startsWith("...");
			segments.push(segment.replace(/\d+/u, `${index}x${i}`));
		}

		const path = `/${segments.join("/")}${next() < 0.1 ? "/" : ""}`;

		paths.add(path);
	}

	return [...paths];
};

const sampleValue = (segment: string, next: () => number): string => {
	if (segment.startsWith("...")) {
		return Array.from(
			{ length: 1 + Math.floor(next() * 3) },
			(_, i) => `s${i}%20`,
		).join("/");
	}

	if (segment.startsWith(":")) {
		return next() < 0.5 ? "v" : "caf%C3%A9";
	}

	return segment === "café"
		? next() < 0.5
			? "caf%C3%A9"
			: "caf%c3%a9"
		: segment;
};

const createUrls = (paths: readonly string[], next: () => number): string[] => {
	const urls = [
		`${ORIGIN}/`,
		`${ORIGIN}/nope`,
		`${ORIGIN}/api/v1/nope/x`,
		"/r1",
	];

	for (const path of paths) {
		const segments = path.split("/").slice(1);
		const built = segments
			.filter((segment) => !(segment.endsWith("?") && next() < 0.5))
			.map((segment) =>
				sampleValue(
					segment.endsWith("?") ? segment.slice(0, -1) : segment,
					next,
				),
			)
			.join("/");

		urls.push(
			`${ORIGIN}/${built}`,
			`${ORIGIN}/${built}?x=/a/b`,
			`${ORIGIN}/${built}#/frag`,
			`${ORIGIN}/${built}/`,
			`${ORIGIN}/${built}/extra`,
			`/${built}`,
		);
	}

	return urls;
};

const natives = (count: number): string[] =>
	Array.from({ length: count }, (_, i) => `/api/v1/s${i}/:id`);

const createApp = (): Cudenix<AnyModule> => {
	let module: AnyModule = new Module()
		.route("GET", "/api", () => ok("api root"))
		.route("GET", "/api/café", () => ok("café"))
		.route("GET", "/api/files/...rest", (context) =>
			ok(`rest ${context.request.params.rest.join("+")}`),
		)
		.route("GET", "/api/...all", (context) =>
			ok(`all ${context.request.params.all.join("+")}`),
		);

	for (let i = 0; i < 40; i++) {
		module = module.route("GET", `/api/r${i}/:id`, () => ok(`r${i}`));
	}

	return new Cudenix<AnyModule>(module);
};

describe("core/compile/router", () => {
	describe("partition", () => {
		for (const shape of [
			"distinct",
			"api",
			"dynamic-first",
			"served",
			"param-prefix",
		]) {
			for (const size of [10, 50, 200]) {
				it(`should resolve every url of a ${shape} table of ${size} routes like one anchored RegExp`, () => {
					const next = random(size * 7 + shape.length);
					const paths = createTable(shape, size, next);
					const unmarked = new Set<number>();

					if (shape === "served") {
						for (let i = 0; i < size; i += 3) {
							unmarked.add(i);
						}
					}

					const full = createMethodData(
						"GET",
						createEntries(paths),
						miss,
					);
					const methodData = createMethodData(
						"GET",
						createEntries(paths, unmarked),
						miss,
						full,
					);

					if (shape !== "dynamic-first" || size !== 50) {
						expect(methodData.buckets !== undefined).toBe(
							size >= 50,
						);
					}

					for (const url of createUrls(paths, next)) {
						expect({ url, ...resolve(methodData, url) }).toEqual({
							url,
							...reference(paths, url),
						});
					}
				});
			}
		}

		it("should keep a table under 48 captures on the anchored RegExp", () => {
			const paths = Array.from({ length: 47 }, (_, i) => `/r${i}`);

			expect(
				createMethodData("GET", createEntries(paths), miss).buckets,
			).toBe(undefined);
		});

		it("should partition a table of 48 captures whose largest bucket is at most half", () => {
			const paths = Array.from({ length: 48 }, (_, i) => `/r${i}`);
			const methodData = createMethodData(
				"GET",
				createEntries(paths),
				miss,
			);

			expect(methodData.buckets?.size).toBe(48);
			expect(resolve(methodData, `${ORIGIN}/r47`).index).toBe(47);
			expect(resolve(methodData, `${ORIGIN}/r48`)).toEqual(MISS);
		});

		it("should partition a table whose largest bucket holds more than half when it still drops 48 captures", () => {
			const everywhere = Array.from(
				{ length: 30 },
				(_, i) => `/:x/e${i}`,
			);
			const kept = createMethodData(
				"GET",
				createEntries([
					...everywhere,
					...Array.from({ length: 30 }, (_, i) => `/k${i}`),
				]),
				miss,
			);
			const paths = [
				...everywhere,
				...Array.from({ length: 60 }, (_, i) => `/k${i}`),
			];
			const partitioned = createMethodData(
				"GET",
				createEntries(paths),
				miss,
			);

			expect(kept.buckets).toBeUndefined();
			expect(partitioned.buckets?.size).toBe(60);
			expect(resolve(partitioned, `${ORIGIN}/k59`).index).toBe(89);
			expect(resolve(partitioned, `${ORIGIN}/k1/e3`)).toEqual({
				index: 3,
				params: { x: "k1" },
			});
		});

		it("should keep the anchored RegExp when one bucket holds more than half of the captures", () => {
			const paths = [
				...Array.from({ length: 40 }, (_, i) => `/big/r${i}`),
				...Array.from({ length: 10 }, (_, i) => `/r${i}`),
			];

			expect(
				createMethodData("GET", createEntries(paths), miss).buckets,
			).toBe(undefined);
		});

		it("should key a table by its first diverging static segment", () => {
			const paths = Array.from({ length: 48 }, (_, i) => `/api/v1/r${i}`);
			const methodData = createMethodData(
				"GET",
				createEntries(paths),
				miss,
			);

			expect(methodData.depth).toBe(2);
			expect(resolve(methodData, `${ORIGIN}/api/v1/r3?x=/r4`).index).toBe(
				3,
			);
			expect(resolve(methodData, `${ORIGIN}/api`)).toEqual(MISS);
		});

		it("should give routes found in every bucket their own capture offsets", () => {
			const paths = [
				...Array.from({ length: 30 }, (_, i) => `/r${i}/:a`),
				"/:x/:y/:z",
			];
			const methodData = createMethodData(
				"GET",
				createEntries(paths),
				miss,
			);

			expect(methodData.buckets).toBeDefined();
			expect(resolve(methodData, `${ORIGIN}/r7/v`)).toEqual({
				index: 7,
				params: { a: "v" },
			});
			expect(resolve(methodData, `${ORIGIN}/r7/v/w`)).toEqual({
				index: 30,
				params: { x: "r7", y: "v", z: "w" },
			});
			expect(resolve(methodData, `${ORIGIN}/q/v/w`)).toEqual({
				index: 30,
				params: { x: "q", y: "v", z: "w" },
			});
		});

		it("should answer a url of an unknown key without a route found everywhere as a miss", () => {
			const paths = Array.from({ length: 48 }, (_, i) => `/r${i}`);
			const methodData = createMethodData(
				"GET",
				createEntries(paths),
				miss,
			);

			expect(resolve(methodData, `${ORIGIN}/unknown`)).toEqual(MISS);
		});
	});

	describe("partition by source size", () => {
		it("should partition a served table of unmarked natives once its source reaches 64 KiB", () => {
			const large = natives(3000);
			const full = createMethodData("GET", createEntries(large), miss);
			const served = createMethodData(
				"GET",
				createEntries(large, new Set(large.keys())),
				miss,
				full,
			);
			const small = natives(100);
			const smallServed = createMethodData(
				"GET",
				createEntries(small, new Set(small.keys())),
				miss,
				createMethodData("GET", createEntries(small), miss),
			);

			expect(served.buckets?.size).toBe(3000);
			expect(smallServed.buckets).toBeUndefined();
			expect(resolve(served, `${ORIGIN}/api/v1/s2999/7`)).toEqual({
				index: 2999,
				params: { id: "7" },
			});
			expect(resolve(served, `${ORIGIN}/api/v1/s2999/7/x`)).toEqual(MISS);
			expect(resolve(served, `${ORIGIN}/nope/x/y`)).toEqual(MISS);
		});

		it("should partition a 64 KiB table even when one bucket holds most of its captures", () => {
			const large = [
				...natives(3000),
				...Array.from(
					{ length: 10 },
					(_, i) => `/api/v1/big/r${i}/:id`,
				),
			];
			const unmarked = new Set(large.keys().filter((i) => i < 3000));
			const served = createMethodData(
				"GET",
				createEntries(large, unmarked),
				miss,
				createMethodData("GET", createEntries(large), miss),
			);

			expect(served.buckets?.size).toBe(3001);
			expect(resolve(served, `${ORIGIN}/api/v1/big/r9/7`)).toEqual({
				index: 3009,
				params: { id: "7" },
			});
		});

		it("should resolve a table that starts with a param by the static after it", () => {
			const paths = Array.from(
				{ length: 48 },
				(_, i) => `/:tenant/r${i}`,
			);
			const methodData = createMethodData(
				"GET",
				createEntries(paths),
				miss,
			);

			expect(methodData.depth).toBe(1);
			expect(resolve(methodData, `${ORIGIN}/acme/r47`)).toEqual({
				index: 47,
				params: { tenant: "acme" },
			});
			expect(resolve(methodData, `${ORIGIN}/acme`)).toEqual(MISS);
		});

		it.each([
			[
				"a shorter required-param route second",
				["/:a/:b", "/:c"],
				["/u", "/u/v", "/u/k3"],
			],
			[
				"a rest route between required-param routes",
				["/:a/x", "/...rest", "/:b/y"],
				["/u/x/extra", "/u/x", "/u", "/u/k7"],
			],
		])(
			"should resolve a table with %s like one anchored RegExp",
			(_, head, urls) => {
				const paths = [
					...head,
					...Array.from(
						{ length: 50 },
						(_filler, i) => `/:f${i}/k${i}`,
					),
				];
				const methodData = createMethodData(
					"GET",
					createEntries(paths),
					miss,
				);

				for (const url of urls) {
					expect({
						url,
						...resolve(methodData, `${ORIGIN}${url}`),
					}).toEqual({ url, ...reference(paths, `${ORIGIN}${url}`) });
				}
			},
		);

		it("should leave the RegExp of each bucket to its first request", () => {
			const methodData = createMethodData(
				"GET",
				createEntries([
					...Array.from({ length: 30 }, (_, i) => `/r${i}/:a`),
					"/:x/:y/:z",
				]),
				miss,
			);
			const compiled = (): string[] =>
				[...methodData.buckets!]
					.filter(([, bucket]) => bucket.regexp !== undefined)
					.map(([key]) => key);

			expect([compiled(), methodData.regexp]).toEqual([[], undefined]);
			expect(resolve(methodData, `${ORIGIN}/r7/v`).index).toBe(7);
			expect([compiled(), methodData.regexp]).toEqual([
				["r7"],
				undefined,
			]);
			expect(find(methodData, `${ORIGIN}/r3/v/w`)?.path).toBe(
				"/:x/:y/:z",
			);
			expect(find(methodData, `${ORIGIN}/q/v/w`)?.path).toBe("/:x/:y/:z");
			expect(compiled()).toEqual(["r3", "r7"]);
			expect(methodData.regexp).toBeInstanceOf(RegExp);
		});

		it("should stop the common prefix at an optional param", () => {
			const paths = Array.from({ length: 48 }, (_, i) =>
				i === 0 ? "/:tenant?/r0" : `/:tenant/r${i}`,
			);

			expect(
				createMethodData("GET", createEntries(paths), miss).buckets,
			).toBeUndefined();
		});
	});

	describe("backtracking", () => {
		it("should reject a 16 KiB url against a rest after 20 optional params within 50 ms", () => {
			const path = `/x${Array.from({ length: 20 }, (_, i) => `/:o${i}?`).join("")}/...rest`;
			const methodData = createMethodData(
				"GET",
				createEntries([path]),
				miss,
			);
			const url = `${ORIGIN}/x/${"a/".repeat(8192)}`;
			const started = performance.now();

			expect(resolve(methodData, url)).toEqual(MISS);
			expect(performance.now() - started).toBeLessThan(50);
		});
	});

	describe("partitioned app", () => {
		it.each([
			["/api", "api root"],
			["/api/caf%C3%A9", "café"],
			["/api/zzz/q", "all zzz+q"],
			["/api/files/a/b", "rest a+b"],
			["/api/r3/7", "r3"],
		])("should answer GET %s with %j", async (path, body) => {
			const response = await createApp().fetch(
				new Request(`${ORIGIN}${path}`),
			);

			expect(response.status).toBe(200);
			expect(await response.text()).toBe(body);
		});
	});

	describe("find", () => {
		it.each(["flat", "api", "dynamic-first", "param-prefix"])(
			"should find the endpoint that dispatch picks in a %s table",
			(shape) => {
				const next = random(shape.length);

				for (const size of [8, 120]) {
					const paths = createTable(shape, size, next);
					const methodData = createMethodData(
						"GET",
						createEntries(paths),
						miss,
					);

					for (const url of createUrls(paths, next)) {
						const found = find(methodData, url);

						expect([url, found?.path]).toEqual([
							url,
							paths[resolve(methodData, url).index],
						]);
					}
				}
			},
		);
	});

	describe("unmarked entries", () => {
		it("should delegate a hit on an unmarked entry to the full table", () => {
			const paths = ["/a/:id", "/b/...rest"];
			const full = createMethodData("GET", createEntries(paths), miss);
			const served = createMethodData(
				"GET",
				createEntries(paths, new Set([0])),
				miss,
				full,
			);

			expect(resolve(served, `${ORIGIN}/a/7`)).toEqual({
				index: 0,
				params: { id: "7" },
			});
			expect(resolve(served, `${ORIGIN}/b/x/y`)).toEqual({
				index: 1,
				params: { rest: ["x", "y"] },
			});
			expect(resolve(served, `${ORIGIN}/c`)).toEqual(MISS);
		});
	});
});
