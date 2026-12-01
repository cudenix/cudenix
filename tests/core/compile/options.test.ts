import { describe, expect, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { ok } from "@/core/reply";
import { cors } from "@/ecosystem/plugins/cors/cors";

import { schema } from "../../helpers/schema";
import { appState, serveApp } from "../../helpers/serve-app";

const A = "https://a.example";
const B = "https://b.example";

const PREFIX_SHAPES: [string, AnyModule][] = [
	[
		"are one declared chain",
		new Module().route("GET", "/a", ok("a")).route("POST", "/b", ok("b")),
	],
	[
		"are as long as the shared prefix",
		new Module()
			.route("GET", "/a", ok("a"))
			.group((group) => group.route("POST", "/b", ok("b"))),
	],
	[
		"add a validator after the shared prefix",
		new Module()
			.route("GET", "/a", ok("a"))
			.group((group) =>
				group
					.validator({ request: { query: schema() } })
					.route("POST", "/b", ok("b")),
			),
	],
	[
		"add a middleware after the shared prefix",
		new Module()
			.route("GET", "/a", ok("a"))
			.group((group) =>
				group
					.middleware((_context, next) => next())
					.route("POST", "/b", ok("b")),
			),
	],
];

const preflights = async (
	module: AnyModule,
	cases: readonly (readonly [
		path: `/${string}`,
		method: string | undefined,
		origin: string,
		allowed: null | string,
	])[],
): Promise<void> => {
	await using server = serveApp(module);

	for (const [path, method, origin, allowed] of cases) {
		const headers: Record<string, string> = { origin };

		if (method !== undefined) {
			headers["access-control-request-method"] = method;
		}

		const live = await server.fetch(path, { headers, method: "OPTIONS" });
		const direct = await server.app.fetch(
			new Request(server.url(path), { headers, method: "OPTIONS" }),
		);

		for (const response of [live, direct]) {
			expect([
				path,
				method,
				response.status,
				response.headers.get("access-control-allow-origin"),
			]).toEqual([path, method, 204, allowed]);
		}
	}
};

const headerReads = async (
	module: AnyModule,
	path: `/${string}`,
): Promise<number> => {
	const app = new Cudenix(module);
	const reads = { count: 0 };

	for (let i = 0; i < 2; i++) {
		const request = new Request(`http://localhost${path}`, {
			method: "OPTIONS",
		});
		const { headers } = request;

		Object.defineProperty(request, "headers", {
			get: () => {
				reads.count++;

				return headers;
			},
		});

		const response = await app.fetch(request);

		expect(response.status).toBe(204);
	}

	return reads.count;
};

const scoped = (path: `/${string}`) =>
	new Module().group((group) =>
		group
			.middleware((_context, next) => next())
			.route("GET", path, ok("get")),
	);

const chained = () =>
	new Module().middleware((context, next) => {
		context.response.headers.set("x-chain", "ws");

		return next();
	});

describe("core/compile/options", () => {
	describe("automatic OPTIONS", () => {
		it("should run the shared middlewares before the first validator and set allow", async () => {
			const calls: string[] = [];
			const query = schema<Record<string, string>>();
			const module = new Module()
				.middleware(async (context, next) => {
					calls.push(`outer ${context.request.raw.method}`);
					context.response.headers.set("x-outer", "v1");

					return next();
				})
				.validator({ request: { query } })
				.middleware(async (context, next) => {
					calls.push(`inner ${context.request.raw.method}`);

					return next();
				})
				.route("GET", "/items/:id", () => ok("get"))
				.route("POST", "/items/:id", () => ok("post"));

			await using server = serveApp(module);

			expect(
				appState(server.app).routes["/items/:id"]?.OPTIONS,
			).toBeDefined();

			for (const result of [
				await server.fetch("/items/1", { method: "OPTIONS" }),
				await server.app.fetch(
					new Request(server.url("/items/1"), { method: "OPTIONS" }),
				),
			]) {
				expect(result.status).toBe(204);
				expect(result.headers.get("allow")).toBe(
					"GET, HEAD, POST, OPTIONS",
				);
				expect(result.headers.get("x-outer")).toBe("v1");
				expect(await result.text()).toBe("");
			}

			expect(calls).toEqual(["outer OPTIONS", "outer OPTIONS"]);
			expect(query.inputs).toEqual([]);
			expect(server.fallbackCalls()).toBe(0);
		});

		it("should skip a middleware that only some routes of the pattern share", async () => {
			const calls: string[] = [];
			const shared = new Module().middleware(async (_, next) => {
				calls.push("shared");

				return next();
			});
			const own = new Module().middleware(async (_, next) => {
				calls.push("own");

				return next();
			});

			await using server = serveApp(
				new Module()
					.use(shared)
					.route("DELETE", "/a/:other", () => ok("delete"))
					.group((group) =>
						group
							.use(own)
							.route("DELETE", "/b/:id", () => ok("delete")),
					)
					.route("GET", "/b/:other", () => ok("get"))
					.use(own)
					.route("GET", "/a/:id", () => ok("get")),
			);

			for (const path of ["/a/1", "/b/1"] as const) {
				const result = await server.app.fetch(
					new Request(server.url(path), { method: "OPTIONS" }),
				);

				expect(result.status).toBe(204);
				expect(result.headers.get("allow")).toBe(
					"DELETE, GET, HEAD, OPTIONS",
				);
			}

			expect(calls).toEqual(["shared", "shared"]);
		});

		it("should add no synthetic route when every pattern declares OPTIONS", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("get"))
					.route("OPTIONS", "/a", () => ok("declared")),
			);

			const live = await server.fetch("/a", { method: "OPTIONS" });
			const direct = await server.app.fetch(
				new Request(server.url("/a"), { method: "OPTIONS" }),
			);

			expect(
				appState(server.app).methods.OPTIONS!.endpoints,
			).toHaveLength(1);
			expect(await live.text()).toBe("declared");
			expect(await direct.text()).toBe("declared");
		});

		it("should let a shared middleware answer the request itself", async () => {
			await using server = serveApp(
				new Module()
					.middleware((context, next) =>
						context.request.raw.method === "OPTIONS"
							? ok("preflight")
							: next(),
					)
					.route("GET", "/a", () => ok("a")),
			);

			for (const result of [
				await server.fetch("/a", { method: "OPTIONS" }),
				await server.app.fetch(
					new Request(server.url("/a"), { method: "OPTIONS" }),
				),
			]) {
				expect(result.status).toBe(200);
				expect(result.headers.get("allow")).toBeNull();
				expect(await result.text()).toBe("preflight");
			}
		});

		it("should expose the path of the first route of the pattern as context.route", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (context, next) => {
						context.response.headers.set("x-route", context.route);

						return next();
					})
					.route("GET", "/u/:id", () => ok("get"))
					.route("POST", "/u/:uid", () => ok("post")),
			);

			for (const result of [
				await server.fetch("/u/1", { method: "OPTIONS" }),
				await server.app.fetch(
					new Request(server.url("/u/1"), { method: "OPTIONS" }),
				),
			]) {
				expect(result.status).toBe(204);
				expect(result.headers.get("x-route")).toBe("/u/:id");
				expect(result.headers.get("allow")).toBe(
					"GET, HEAD, POST, OPTIONS",
				);
			}
		});

		it("should compose the same shared prefix for each pattern", async () => {
			let calls = 0;

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						calls++;

						return next();
					})
					.route("GET", "/a", () => ok("a"))
					.route("GET", "/b", () => ok("b")),
			);

			const { endpoints } = appState(server.app).methods.OPTIONS!;

			for (const path of ["/a", "/b"] as const) {
				const result = await server.app.fetch(
					new Request(server.url(path), { method: "OPTIONS" }),
				);

				expect(result.status).toBe(204);
				expect(result.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			}

			expect(endpoints).toHaveLength(2);
			expect(endpoints[0]!.chain).not.toBe(endpoints[1]!.chain);
			expect(endpoints[0]!.chain).toEqual(endpoints[1]!.chain);
			expect(calls).toBe(2);
		});

		it("should let a declared OPTIONS win and keep the synthetic ones out of Bun's table", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("get a"))
					.route("OPTIONS", "/a", () => ok("declared"))
					.route("GET", "/b", () => ok("get b"))
					.route("GET", "/c/:id", () => ok("get c"))
					.route("OPTIONS", "/c/:other", () => ok("declared c")),
			);

			expect(appState(server.app).routes["/a"]?.OPTIONS).toBeDefined();
			expect(appState(server.app).routes["/b"]?.GET).toBeDefined();
			expect(appState(server.app).routes["/b"]?.OPTIONS).toBeUndefined();

			for (const [path, status, body, allow] of [
				["/a", 200, "declared", null],
				["/c/1", 200, "declared c", null],
				["/b", 204, "", "GET, HEAD, OPTIONS"],
			] as const) {
				const live = await server.fetch(path, { method: "OPTIONS" });
				const direct = await server.app.fetch(
					new Request(server.url(path), { method: "OPTIONS" }),
				);

				for (const result of [live, direct]) {
					expect(result.status).toBe(status);
					expect(result.headers.get("allow")).toBe(allow);
					expect(await result.text()).toBe(body);
				}
			}

			expect(server.fallbackCalls()).toBe(1);
		});

		it("should answer an unmatched OPTIONS with 404", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("a")),
			);

			const live = await server.fetch("/b", { method: "OPTIONS" });
			const direct = await server.app.fetch(
				new Request(server.url("/b"), { method: "OPTIONS" }),
			);

			expect(live.status).toBe(404);
			expect(direct.status).toBe(404);
			expect(direct.headers.get("allow")).toBeNull();
		});

		it("should answer an unmatched OPTIONS with 404 when OPTIONS routes are declared", async () => {
			await using server = serveApp(
				new Module()
					.route("OPTIONS", "/a", () => ok("a"))
					.route("GET", "/b", () => ok("b")),
			);

			const live = await server.fetch("/c", { method: "OPTIONS" });
			const direct = await server.app.fetch(
				new Request(server.url("/c"), { method: "OPTIONS" }),
			);

			expect(live.status).toBe(404);
			expect(direct.status).toBe(404);
		});
	});

	describe("preflight", () => {
		it.each(PREFIX_SHAPES)(
			"should answer the automatic OPTIONS of routes whose chains %s",
			async (_, module) => {
				const app = new Cudenix(module);

				for (const [path, allow] of [
					["/a", "GET, HEAD, OPTIONS"],
					["/b", "POST, OPTIONS"],
				] as const) {
					const response = await app.fetch(
						new Request(`http://localhost${path}`, {
							headers: {
								"access-control-request-method": "GET",
								origin: A,
							},
							method: "OPTIONS",
						}),
					);

					expect([
						path,
						response.status,
						response.headers.get("allow"),
					]).toEqual([path, 204, allow]);
				}
			},
		);

		it("should run the cors of the route that answers a url a rest refuses", async () => {
			await preflights(
				new Module()
					.group((group) =>
						group
							.middleware(cors({ origin: A }))
							.route("GET", "/files/...path", ok("files")),
					)
					.group((group) =>
						group
							.middleware(cors({ origin: B }))
							.route("GET", "/:dir/:name", ok("pair")),
					),
				[
					["/files/a", "GET", A, A],
					["/files/a%2Fb", "GET", B, B],
					["/files/a%2Fb", "GET", A, null],
				],
			);
		});

		it("should run the cors of the group that declares the requested method on a shared path", async () => {
			await preflights(
				new Module()
					.group((group) =>
						group
							.middleware(cors({ origin: A }))
							.route("POST", "/same", ok("a")),
					)
					.group((group) =>
						group
							.middleware(cors({ origin: B }))
							.route("PUT", "/same", ok("b")),
					),
				[
					["/same", "POST", A, A],
					["/same", "PUT", B, B],
					["/same", "PUT", A, null],
					["/same", undefined, A, null],
				],
			);
		});

		it("should run one of two identical cors that the routes of a path do not share", async () => {
			await preflights(
				new Module()
					.group((group) =>
						group
							.middleware(cors({ origin: A }))
							.route("GET", "/tags/:id", ok("tag")),
					)
					.group((group) =>
						group
							.middleware(cors({ origin: A }))
							.route("PATCH", "/tags/:id", ok("patched")),
					),
				[
					["/tags/1", "PATCH", A, A],
					["/tags/1", "GET", A, A],
					["/tags/1", "HEAD", A, A],
				],
			);
		});

		it("should run the cors of the route that answers the requested method when a static of another method covers it", async () => {
			await preflights(
				new Module()
					.group((group) =>
						group
							.middleware((_context, next) => next())
							.route("DELETE", "/items/special", ok("deleted")),
					)
					.group((group) =>
						group
							.middleware(cors({ origin: A }))
							.route("GET", "/items/:id", ok("item")),
					),
				[
					["/items/special", "GET", A, A],
					["/items/special", "DELETE", A, null],
					["/items/1", "GET", A, A],
				],
			);
		});

		it("should fall back to the shared prefix for a method that no route of the url answers", async () => {
			await preflights(
				new Module()
					.route("GET", "/plain", ok("plain"))
					.group((group) =>
						group
							.middleware(cors({ origin: A }))
							.route("GET", "/a", ok("a"))
							.route("POST", "/b/:id", ok("b")),
					),
				[
					["/a", "PATCH", A, A],
					["/a", "POST", A, A],
					["/a", "constructor", A, A],
					["/a", "__proto__", A, A],
					["/a", "OPTIONS", A, A],
					["/plain", "GET", A, null],
				],
			);
		});

		it("should read the request headers of an automatic OPTIONS only when the route it would find depends on the requested method", async () => {
			expect(
				await headerReads(
					new Module()
						.middleware((_context, next) => next())
						.route("GET", "/a", ok("a"))
						.route("POST", "/b", ok("b")),
					"/a",
				),
			).toBe(0);
			expect(
				await headerReads(
					new Module()
						.middleware((_context, next) => next())
						.route("GET", "/a/:id", ok("a"))
						.route("POST", "/b", ok("b")),
					"/a/1",
				),
			).toBe(0);
			expect(
				await headerReads(
					new Module().route("POST", "/b", ok("b")).use(scoped("/a")),
					"/a",
				),
			).toBe(0);
			expect(
				await headerReads(
					new Module().route("POST", "/a", ok("b")).use(scoped("/a")),
					"/a",
				),
			).toBe(2);
			expect(
				await headerReads(
					new Module()
						.route("POST", "/b", ok("b"))
						.use(scoped("/a/:id")),
					"/a/1",
				),
			).toBe(2);
		});

		it("should run only the prefix before the first validator of the route it finds", async () => {
			const calls: string[] = [];

			await preflights(
				new Module().route("GET", "/a/:id", ok("a")).group((group) =>
					group
						.middleware((_context, next) => {
							calls.push("before validator");

							return next();
						})
						.validator({
							request: { body: schema<{ name: string }>() },
						})
						.middleware((_context, next) => {
							calls.push("after validator");

							return next();
						})
						.route("POST", "/a/:id", ok("posted")),
				),
				[
					["/a/1", "POST", A, null],
					["/a/1", "GET", A, null],
				],
			);

			expect(calls).toEqual(["before validator", "before validator"]);
		});
	});

	describe("websocket fallbacks", () => {
		it("should answer OPTIONS of a ws path with the GET of its fallback and without the ws chain", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/w", () => ok("page"))
					.use(chained().ws("/w", {})),
			);

			const response = await app.fetch(
				new Request("http://localhost/w", { method: "OPTIONS" }),
			);

			expect(response.status).toBe(204);
			expect(response.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			expect(response.headers.get("x-chain")).toBeNull();
		});

		it("should list the other methods of a ws path without the ws chain", async () => {
			const app = new Cudenix(
				new Module()
					.route("POST", "/other", () => ok("other"))
					.route("GET", "/w", () => ok("page"))
					.use(
						chained()
							.route("POST", "/w", () => ok("post"))
							.ws("/w", {}),
					),
			);

			const response = await app.fetch(
				new Request("http://localhost/w", { method: "OPTIONS" }),
			);

			expect(response.status).toBe(204);
			expect(response.headers.get("allow")).toBe(
				"GET, HEAD, POST, OPTIONS",
			);
			expect(response.headers.get("x-chain")).toBeNull();
		});
	});
});
