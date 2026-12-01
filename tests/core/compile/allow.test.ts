import { describe, expect, it, spyOn } from "bun:test";

import { createAllow } from "@/core/compile/allow";
import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { NOT_FOUND } from "@/core/response";
import { compilePathPattern } from "@/utils/paths/compile-path-pattern";
import type { HttpMethod } from "@/utils/types/http-method";

import { random } from "../../helpers/random";
import { schema } from "../../helpers/schema";
import { appState, serveApp } from "../../helpers/serve-app";

const bareOf = (...paths: `/${string}`[]): string[] =>
	paths.map((path) => compilePathPattern(path).bare);

const allowOf = (entries: [HttpMethod, `/${string}`[]][]) =>
	createAllow(
		new Map(entries.map(([method, paths]) => [method, bareOf(...paths)])),
		new Map(entries),
	);

const tagged =
	(name: string, seen?: string[]) =>
	(
		context: {
			request: { raw: Request };
			response: { headers: Headers };
			route: string;
		},
		next: () => unknown,
	): unknown => {
		seen?.push(`${name} ${context.request.raw.method} ${context.route}`);
		context.response.headers.append("x-tag", name);

		return next();
	};

const UNSAFE_ESCAPE = /%(?:2f|5c|00)/iu;

const routeA = (): AnyModule => new Module().route("GET", "/a", () => ok("a"));

const longPath = (index: number): `/${string}` =>
	`/${"long".repeat(40)}/${index}`;

const PARTITION_METHODS: readonly HttpMethod[] = [
	"DELETE",
	"GET",
	"PATCH",
	"POST",
];

const PARTITION_WORDS = ["a", "users", "café", "v1", "x.y"];

const createLargeTable = (
	next: () => number,
): Map<HttpMethod, `/${string}`[]> => {
	const table = new Map<HttpMethod, `/${string}`[]>();

	for (let i = 0; i < 3000; i++) {
		const kind = i % 7;
		const word =
			PARTITION_WORDS[Math.floor(next() * PARTITION_WORDS.length)]!;
		const path: `/${string}` =
			kind === 0
				? `/api/r${i}/:id`
				: kind === 1
					? `/api/r${i}/search/:q?`
					: kind === 2
						? `/api/r${i}/files/...rest`
						: kind === 3
							? `/api/${word}/r${i}`
							: kind === 4
								? `/api/:tenant/r${i}`
								: kind === 5
									? `/api/r${i}`
									: `/api/r${i}/tail/...rest?`;
		const method =
			PARTITION_METHODS[Math.floor(next() * PARTITION_METHODS.length)]!;
		const paths = table.get(method);

		if (paths === undefined) {
			table.set(method, [path]);
		} else {
			paths.push(path);
		}
	}

	table.set("HEAD", table.get("GET")!);

	return table;
};

const unsplitList = (
	table: Map<HttpMethod, `/${string}`[]>,
): ((url: string) => string) => {
	const regexps = [...table.keys()]
		.toSorted()
		.map(
			(method) =>
				[
					method,
					bareOf(...table.get(method)!).map(
						(bare) =>
							new RegExp(
								String.raw`^(?:https?:\/\/[^\s\/]+)?(?:${bare})(?![^?#])`,
								"u",
							),
					),
				] as const,
		);

	return (url) => {
		let allow = "";

		for (const [method, list] of regexps) {
			if (list.some((regexp) => regexp.test(url))) {
				allow += `${method}, `;
			}
		}

		return allow === "" ? "" : `${allow}OPTIONS`;
	};
};

describe("core/compile/allow", () => {
	describe("createAllow", () => {
		it("should list the matching methods alphabetically with OPTIONS last", () => {
			const allow = allowOf([
				["PUT", ["/a"]],
				["GET", ["/a"]],
				["DELETE", ["/a", "/b"]],
				["HEAD", ["/a"]],
			]);

			expect(allow.list("http://localhost/a")).toBe(
				"DELETE, GET, HEAD, PUT, OPTIONS",
			);
			expect(allow.list("http://localhost/b")).toBe("DELETE, OPTIONS");
		});

		it("should list every method of overlapping patterns", () => {
			const allow = allowOf([
				["GET", ["/users/:id"]],
				["POST", ["/users/me"]],
			]);

			expect(allow.list("http://localhost/users/me")).toBe(
				"GET, POST, OPTIONS",
			);
			expect(allow.list("http://localhost/users/1")).toBe("GET, OPTIONS");
		});

		it("should ignore the query and the fragment of the url", () => {
			const allow = allowOf([["GET", ["/a"]]]);

			expect(allow.list("http://localhost/a?b=1")).toBe("GET, OPTIONS");
			expect(allow.list("http://localhost/a#b")).toBe("GET, OPTIONS");
			expect(allow.list("http://localhost/ab")).toBe("");
		});

		it("should list nothing for an unmatched url", () => {
			const allow = allowOf([["GET", ["/a"]]]);

			expect(allow.list("http://localhost/b")).toBe("");
			expect(allow.list("http://localhost/a/b")).toBe("");
		});

		it("should list nothing without patterns", () => {
			const allow = createAllow(new Map(), new Map());

			expect(allow.list("http://localhost/a")).toBe("");
		});

		it("should answer an unmatched url with a fresh 404 in memory", () => {
			const allow = allowOf([["GET", ["/a"]]]);
			const request = new Request("http://localhost/b", {
				method: "DELETE",
			});

			const first = allow.miss(request);
			const second = allow.miss(request);

			first.headers.set("x-mutated", "v1");

			expect(first.status).toBe(404);
			expect(first).not.toBe(NOT_FOUND);
			expect(first).not.toBe(second);
			expect(second.headers.get("x-mutated")).toBeNull();
		});

		it("should answer an unmatched url with the shared 404 when served", () => {
			const allow = allowOf([["GET", ["/a"]]]);
			const request = new Request("http://localhost/b");

			expect(allow.sharedMiss(request)).toBe(NOT_FOUND);
			expect(allow.sharedMiss(request)).toBe(NOT_FOUND);
		});

		it("should answer a matched url of another method with a 405 and its allow header", async () => {
			const allow = allowOf([["GET", ["/a"]]]);
			const request = new Request("http://localhost/a", {
				method: "DELETE",
			});

			for (const result of [
				allow.miss(request),
				allow.sharedMiss(request),
			]) {
				expect(result.status).toBe(405);
				expect(result.headers.get("allow")).toBe("GET, OPTIONS");
				expect(await result.text()).toBe("");
			}

			expect(allow.miss(request)).not.toBe(allow.miss(request));
			expect(allow.sharedMiss(request)).not.toBe(
				allow.sharedMiss(request),
			);
		});

		it("should answer a matched OPTIONS request with a 204 and its allow header", () => {
			const allow = allowOf([["GET", ["/a"]]]);
			const request = new Request("http://localhost/a", {
				method: "OPTIONS",
			});

			for (const result of [
				allow.miss(request),
				allow.sharedMiss(request),
			]) {
				expect(result.status).toBe(204);
				expect(result.headers.get("allow")).toBe("GET, OPTIONS");
			}
		});
	});

	describe("method not allowed", () => {
		it("should answer 405 with allow for native and fallback routes in memory and over the network", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/native", () => ok("native"))
					.route("GET", "/fallback/:id?", () => ok("fallback"))
					.route("POST", "/other", () => ok("other")),
			);

			expect(appState(server.app).routes["/native"]?.GET).toBeDefined();
			expect(
				appState(server.app).routes["/fallback/:id?"],
			).toBeUndefined();

			for (const method of ["DELETE", "POST"]) {
				for (const path of [
					"/native",
					"/fallback",
					"/fallback/1",
				] as const) {
					const live = await server.fetch(path, { method });
					const direct = await server.app.fetch(
						new Request(server.url(path), { method }),
					);

					for (const result of [live, direct]) {
						expect(result.status).toBe(405);
						expect(result.headers.get("allow")).toBe(
							"GET, HEAD, OPTIONS",
						);
						expect(await result.text()).toBe("");
					}
				}
			}
		});

		it("should keep the allow header on two consecutive 405 over the network", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("a"))
					.route("DELETE", "/b", () => ok("b")),
			);

			const first = await server.fetch("/a", { method: "DELETE" });
			const second = await server.fetch("/a", { method: "DELETE" });
			const third = await server.fetch("/a", { method: "PATCH" });
			const fourth = await server.fetch("/a", { method: "PATCH" });

			for (const result of [first, second, third, fourth]) {
				expect(result.status).toBe(405);
				expect(result.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			}
		});

		it("should answer a method without any table with 405 or 404", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("a")),
			);

			for (const [path, status, allow] of [
				["/a", 405, "GET, HEAD, OPTIONS"],
				["/b", 404, null],
			] as const) {
				const live = await server.fetch(path, { method: "QUERY" });
				const direct = await server.app.fetch(
					new Request(server.url(path), { method: "QUERY" }),
				);

				for (const result of [live, direct]) {
					expect(result.status).toBe(status);
					expect(result.headers.get("allow")).toBe(allow);
				}
			}
		});

		it("should answer 405 for a method without any table before the first compile", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", () => ok("a")),
			);

			const result = await app.fetch(
				new Request("http://localhost/a", { method: "QUERY" }),
			);

			expect(result.status).toBe(405);
			expect(result.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
		});

		it("should answer 405 with the headers staged by a middleware before its routes", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (context, next) => {
						context.response.headers.set(
							"access-control-allow-origin",
							"*",
						);

						return next();
					})
					.route("GET", "/a", () => ok("a")),
			);

			for (const send of [
				(method: string) => server.fetch("/a", { method }),
				(method: string) =>
					server.app.fetch(new Request(server.url("/a"), { method })),
			]) {
				const hit = await send("GET");
				const miss = await send("DELETE");

				expect(hit.status).toBe(200);
				expect(hit.headers.get("access-control-allow-origin")).toBe(
					"*",
				);
				expect(miss.status).toBe(405);
				expect(miss.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
				expect(miss.headers.get("access-control-allow-origin")).toBe(
					"*",
				);
			}
		});

		it("should answer 405 to every other method under a catch-all GET", async () => {
			await using server = serveApp(
				new Module().route("GET", "/...path?", () => ok("catch-all")),
			);

			for (const path of ["/x", "/", "/x/y", "/x/", "/a//b"] as const) {
				const live = await server.fetch(path, { method: "DELETE" });
				const direct = await server.app.fetch(
					new Request(server.url(path), { method: "DELETE" }),
				);

				for (const result of [live, direct]) {
					expect(result.status).toBe(405);
					expect(result.headers.get("allow")).toBe(
						"GET, HEAD, OPTIONS",
					);
				}
			}
		});

		it("should answer 405 with only OPTIONS to the other methods of a route declared only for OPTIONS", async () => {
			await using server = serveApp(
				new Module()
					.route("OPTIONS", "/only", () => ok("only"))
					.route("OPTIONS", "/params/:id", () => ok("params"))
					.route("GET", "/a", () => ok("a")),
			);

			for (const [method, path] of [
				["GET", "/only"],
				["DELETE", "/only"],
				["PURGE", "/only"],
				["PUT", "/params/1"],
			] as const) {
				const live = await server.fetch(path, { method });
				const direct = await server.app.fetch(
					new Request(server.url(path), { method }),
				);

				expect([live.status, live.headers.get("allow")]).toEqual([
					405,
					"OPTIONS",
				]);
				expect([direct.status, direct.headers.get("allow")]).toEqual([
					405,
					"OPTIONS",
				]);
			}

			const declared = await server.fetch("/only", { method: "OPTIONS" });

			expect(await declared.text()).toBe("only");
		});
	});

	describe("event stream routes", () => {
		it("should answer OPTIONS and 405 on an SSE path without calling the generator", async () => {
			let calls = 0;
			const module = new Module().sse(
				"GET",
				"/events",
				async function* () {
					calls++;

					yield { data: 1 };
				},
			);

			await using server = serveApp(module);

			const app = new Cudenix(module);

			for (const fetch of [
				(init: RequestInit) => server.fetch("/events", init),
				(init: RequestInit) =>
					app.fetch(new Request("http://localhost/events", init)),
			]) {
				const options = await fetch({ method: "OPTIONS" });
				const post = await fetch({ method: "POST" });

				expect(options.status).toBe(204);
				expect(options.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
				expect(post.status).toBe(405);
				expect(post.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			}

			expect(calls).toBe(0);
		});
	});

	describe("websocket routes", () => {
		it("should answer OPTIONS on a websocket path with the shared prefix of its fallback and of other methods", async () => {
			const module = new Module()
				.middleware(async (context, next) => {
					const done = await next();
					context.response.headers.set("x-shared", "1");

					return done;
				})
				.route("POST", "/chat", ok("posted"))
				.ws("/chat", {})
				.route("GET", "/chat", ok("history"))
				.ws("/alone", {});

			await using server = serveApp(module);

			const app = new Cudenix(module);

			for (const fetch of [
				(path: `/${string}`) =>
					server.fetch(path, { method: "OPTIONS" }),
				(path: `/${string}`) =>
					app.fetch(
						new Request(`http://localhost${path}`, {
							method: "OPTIONS",
						}),
					),
			]) {
				const chat = await fetch("/chat");
				const alone = await fetch("/alone");

				expect(chat.status).toBe(204);
				expect(chat.headers.get("allow")).toBe(
					"GET, HEAD, POST, OPTIONS",
				);
				expect(chat.headers.get("x-shared")).toBe("1");
				expect(alone.status).toBe(204);
				expect(alone.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			}

			const options = appState(app.compile()).methods.OPTIONS!.endpoints;

			expect(options.map((endpoint) => endpoint.route.socket)).toEqual([
				undefined,
				undefined,
			]);
		});
	});

	describe("not found", () => {
		it("should answer every in-memory 404 with a distinct response", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("a")),
			);

			for (const method of ["GET", "QUERY"]) {
				const first = await server.app.fetch(
					new Request(server.url("/missing"), { method }),
				);
				const second = await server.app.fetch(
					new Request(server.url("/missing"), { method }),
				);

				first.headers.set("x-mutated", "v1");

				expect(first.status).toBe(404);
				expect(second.status).toBe(404);
				expect(first).not.toBe(second);
				expect(first).not.toBe(NOT_FOUND);
				expect(second.headers.get("x-mutated")).toBeNull();
			}
		});

		it("should answer a distinct in-memory 404 when a matched route rejects an unsafe rest param", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/files/...path", (context) =>
						ok(context.request.params.path.join("|")),
					)
					.route("GET", "/static/...path", ok("static")),
			);

			for (const path of ["/files/a%2Fb", "/static/a%2Fb"]) {
				const first = await app.fetch(
					new Request(`http://localhost${path}`),
				);
				const second = await app.fetch(
					new Request(`http://localhost${path}`),
				);

				first.headers.set("x-mutated", "v1");

				expect([first.status, second.status]).toEqual([404, 404]);
				expect(first).not.toBe(second);
				expect(first).not.toBe(NOT_FOUND);
				expect(second.headers.get("x-mutated")).toBeNull();
			}
		});

		it("should answer a distinct in-memory 404 beside a module whose routes run a middleware", async () => {
			const app = new Cudenix(
				new Module().use(
					new Module()
						.middleware((_context, next) => next())
						.route("GET", "/a", ok("a")),
				),
			);

			const first = await app.fetch(
				new Request("http://localhost/missing"),
			);
			const second = await app.fetch(
				new Request("http://localhost/missing"),
			);

			first.headers.set("x-mutated", "v1");

			expect([first.status, second.status]).toEqual([404, 404]);
			expect(first).not.toBe(NOT_FOUND);
			expect(second.headers.get("x-mutated")).toBeNull();
		});

		it("should answer a network 404 from the shared response", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("a")),
			);
			const request = new Request(server.url("/missing"));

			const live = await server.fetch("/missing");
			const noTable = await server.fetch("/missing", { method: "QUERY" });

			expect(appState(server.app).serverMiss(request)).toBe(NOT_FOUND);
			expect(live.status).toBe(404);
			expect(noTable.status).toBe(404);
			expect(NOT_FOUND.headers.get("allow")).toBeNull();
		});

		it("should answer a miss with the Allow list of the app, none for a url no route matches", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/a", ok("a"))
					.route("POST", "/a/:id", ok("post"))
					.route("OPTIONS", "/only", ok("options"))
					.route("GET", "/files/...path?", ok("files")),
			).compile();
			const { miss } = appState(app);
			const allowList = async (url: string): Promise<null | string> => {
				const answered = await miss(
					new Request(new URL(url, "http://localhost").href, {
						method: "PURGE",
					}),
				);

				return answered.headers.get("allow");
			};

			expect(await allowList("http://localhost/a")).toBe(
				"GET, HEAD, OPTIONS",
			);
			expect(await allowList("/a/1")).toBe("POST, OPTIONS");
			expect(await allowList("/only")).toBe("OPTIONS");
			expect(await allowList("/files/a/")).toBe("GET, HEAD, OPTIONS");
			expect(await allowList("/files/a%2Fb")).toBeNull();
			expect(await allowList("/missing")).toBeNull();
		});
	});

	describe("partition", () => {
		it("should list a table of 1 536 alternatives or more like its unsplit RegExps", () => {
			const table = createLargeTable(random(11));
			const allow = allowOf([...table]);
			const expected = unsplitList(table);
			const urls = [
				"http://localhost/",
				"http://localhost/api",
				"http://localhost/api/",
				"http://localhost/nope/x",
				"/api/r1/search",
				"/api/acme/r4?x=/api/r0/1",
				"/api/r0/1#/api/r2",
			];

			for (const paths of table.values()) {
				for (let i = 0; i < paths.length; i += 7) {
					const url = paths[i]!.replaceAll(/:\w+\??/gu, "v")
						.replace(/\.\.\.rest\??/u, "a/b")
						.replace("café", "caf%C3%A9");

					urls.push(
						`http://localhost${url}`,
						`http://localhost${url}/`,
						`http://localhost${url}/extra`,
						`http://localhost${url}//extra/`,
						`http://localhost${url}/a%2Fb`,
						`https://example.com:8080${url}?q=1`,
						url,
					);

					if (paths[i]!.includes(":")) {
						urls.push(
							`http://localhost${paths[i]!.replaceAll(/:\w+\??/gu, "r5")}`,
						);
					}
				}
			}

			for (const url of urls) {
				expect({ list: allow.list(url), url }).toEqual({
					list: expected(url),
					url,
				});
			}
		});

		it("should list a key in the place of a param like the unsplit RegExps", () => {
			const table = new Map<HttpMethod, `/${string}`[]>([
				[
					"GET",
					Array.from(
						{ length: 6000 },
						(_, i): `/${string}` => `/api/r${i}`,
					),
				],
				["POST", ["/api/:tenant/items"]],
			]);
			const allow = allowOf([...table]);
			const expected = unsplitList(table);

			for (const url of [
				"http://localhost/api/r7/items",
				"http://localhost/api/v/items",
				"http://localhost/api/r7",
				"/api/r5999/items",
			]) {
				expect({ list: allow.list(url), url }).toEqual({
					list: expected(url),
					url,
				});
			}
		});

		it("should list a table of few routes too long for one RegExp", () => {
			const long = "segment".repeat(60);
			const allow = allowOf([
				[
					"GET",
					Array.from(
						{ length: 1000 },
						(_, i): `/${string}` => `/${long}/${i}`,
					),
				],
				["POST", [`/${long}/7`]],
			]);

			expect([
				allow.list(`http://localhost/${long}/7`),
				allow.list(`http://localhost/${long}/8`),
				allow.list(`http://localhost/${long}/x`),
			]).toEqual(["GET, POST, OPTIONS", "GET, OPTIONS", ""]);
		});
	});

	describe("unsafe rest escapes", () => {
		it("should list a rest url only when some method dispatches it", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/files/...path", (context) =>
						ok(context.request.params.path.join("|")),
					)
					.route("PUT", "/files/:name/...rest?", () => ok("put"))
					.route("DELETE", "/files/a/:name", () => ok("delete"))
					.route("GET", "/files/:name/:tail", () => ok("pair"))
					.route("OPTIONS", "/files/...path", () => ok("options")),
			).compile();
			const next = random(7);
			const pieces = [
				"a",
				"%2F",
				"%2f",
				"%5C",
				"%5c",
				"%00",
				"%41",
				"b%2Fc",
			];
			const urls = ["/files/a", "/files/a%2Fb", "/files/a/b%5cc"];

			for (let i = 0; i < 60; i++) {
				const segments = Array.from(
					{ length: 1 + Math.floor(next() * 3) },
					() => pieces[Math.floor(next() * pieces.length)]!,
				);

				urls.push(`/files/${segments.join("/")}`);
			}

			for (const url of urls) {
				const dispatched: string[] = [];

				for (const method of ["DELETE", "GET", "PUT"]) {
					const response = await app.fetch(
						new Request(`http://localhost${url}`, { method }),
					);

					if (response.status === 200) {
						dispatched.push(method);
					}
				}

				const allow = [...dispatched];

				if (dispatched.includes("GET")) {
					allow.splice(allow.indexOf("GET") + 1, 0, "HEAD");
				}

				const probe = await app.fetch(
					new Request(`http://localhost${url}`, { method: "PATCH" }),
				);
				const options = await app.fetch(
					new Request(`http://localhost${url}`, {
						method: "OPTIONS",
					}),
				);

				expect({
					allow: probe.headers.get("allow"),
					options: options.status,
					status: probe.status,
					url,
				}).toEqual({
					allow:
						dispatched.length === 0
							? null
							: [...allow, "OPTIONS"].join(", "),
					options: UNSAFE_ESCAPE.test(url)
						? dispatched.length === 0
							? 404
							: 204
						: 200,
					status: dispatched.length === 0 ? 404 : 405,
					url,
				});
			}
		});

		it("should hand a url a rest refuses to the routes after it, in memory and served", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/live/...path", (context) =>
						ok(context.request.params.path.join("|")),
					)
					.route("GET", "/static/...path", ok("static"))
					.ws("/socket/...path", {})
					.route("OPTIONS", "/docs/...path?", () => ok("options"))
					.route("GET", "/:dir/:name", (context) =>
						ok(
							`${context.request.params.dir} ${context.request.params.name}`,
						),
					),
			);

			for (const prefix of ["live", "static", "socket", "docs"]) {
				for (const tail of ["a%2Fb", "a%5Cb", "a%00b"]) {
					const path = `/${prefix}/${tail}` as const;
					const name = decodeURIComponent(tail);

					for (const [method, status, allow, body] of [
						["GET", 200, null, `${prefix} ${name}`],
						["HEAD", 200, null, ""],
						["OPTIONS", 204, "GET, HEAD, OPTIONS", ""],
						["PATCH", 405, "GET, HEAD, OPTIONS", ""],
					] as const) {
						for (const response of [
							await server.app.fetch(
								new Request(server.url(path), { method }),
							),
							await server.fetch(path, { method }),
						]) {
							expect([
								path,
								method,
								response.status,
								response.headers.get("allow"),
								await response.text(),
							]).toEqual([path, method, status, allow, body]);
						}
					}
				}
			}
		});

		it("should run the prefix of the route after a refusing rest on a 405", async () => {
			const seen: string[] = [];
			const app = new Cudenix(
				new Module()
					.middleware(tagged("root", seen) as never)
					.route("OPTIONS", "/docs/...path", () => ok("options"))
					.route("GET", "/:dir/:name", () => ok("pair")),
			);

			for (const [method, status, route] of [
				["DELETE", 405, "/:dir/:name"],
				["OPTIONS", 204, "/:dir/:name"],
			] as const) {
				const response = await app.fetch(
					new Request("http://localhost/docs/a%2Fb", { method }),
				);

				expect([
					response.status,
					response.headers.get("allow"),
					response.headers.get("x-tag"),
				]).toEqual([status, "GET, HEAD, OPTIONS", "root"]);
				expect(seen.splice(0)).toEqual([`root ${method} ${route}`]);
			}
		});

		it("should hand the prefix of the route after a refusing rest its own params on a 405", async () => {
			const seen: unknown[] = [];
			const app = new Cudenix(
				new Module()
					.middleware(((
						context: { request: { params: unknown } },
						next: () => unknown,
					) => {
						seen.push(context.request.params);

						return next();
					}) as never)
					.route("OPTIONS", "/docs/...path", () => ok("options"))
					.route("GET", "/:dir/:name", () => ok("pair")),
			);
			const response = await app.fetch(
				new Request("http://localhost/docs/a%2Fb", {
					method: "DELETE",
				}),
			);

			expect(response.status).toBe(405);
			expect(seen).toEqual([{ dir: "docs", name: "a/b" }]);
		});

		it("should stamp the date on a served HEAD that a refusing rest hands to the route after it", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/static/...path", ok("static"))
					.route("GET", "/:dir/:name", () => ok("pair")),
			);
			const response = await server.fetch("/static/a%2Fb", {
				method: "HEAD",
			});

			expect(response.status).toBe(200);
			expect(response.headers.get("date")).toMatch(/ GMT$/u);
		});

		it("should answer 404 to every method on a precomputed or socket rest route", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/static/...path", ok("static"))
					.route("GET", "/optional/...path?", ok("static"))
					.route("GET", "/mixed/:id/...path", ok("static"))
					.ws("/socket/...path", {})
					.ws("/fallback/...path", {})
					.route("GET", "/fallback/...path", ok("static")),
			);

			for (const prefix of [
				"/static",
				"/optional",
				"/mixed/1",
				"/socket",
				"/fallback",
			] as const) {
				for (const tail of ["a%2Fb", "a%5cb", "x/a%00b"]) {
					const path = `${prefix}/${tail}` as const;

					for (const method of ["GET", "HEAD", "OPTIONS", "PATCH"]) {
						const direct = await server.app.fetch(
							new Request(server.url(path), { method }),
						);
						const live = await server.fetch(path, { method });

						expect({ method, path, status: direct.status }).toEqual(
							{ method, path, status: 404 },
						);
						expect({ method, path, status: live.status }).toEqual({
							method,
							path,
							status: 404,
						});
					}
				}

				const allowed = await server.app.fetch(
					new Request(server.url(`${prefix}/a/b`), {
						method: "PATCH",
					}),
				);

				expect(allowed.status).toBe(405);
			}
		});
	});

	describe("misses through the chain", () => {
		it("should run the root links before the first route on a 404 and the prefix of the path on a 405, in memory, served and native", async () => {
			const seen: string[] = [];

			await using server = serveApp(
				new Module()
					.middleware(tagged("root", seen) as never)
					.route("GET", "/native", () => ok("native"))
					.route("GET", "/fallback/:id?", () => ok("fallback"))
					.route("POST", "/only", () => ok("post")),
			);

			for (const [path, method, status, allow, route] of [
				["/nope", "GET", 404, null, ""],
				["/nope", "OPTIONS", 404, null, ""],
				["/native", "DELETE", 405, "GET, HEAD, OPTIONS", "/native"],
				[
					"/fallback/1",
					"PATCH",
					405,
					"GET, HEAD, OPTIONS",
					"/fallback/:id?",
				],
				["/only", "GET", 405, "POST, OPTIONS", "/only"],
			] as const) {
				for (const response of [
					await server.app.fetch(
						new Request(server.url(path), { method }),
					),
					await server.fetch(path, { method }),
				]) {
					expect([
						path,
						method,
						response.status,
						response.headers.get("allow"),
						response.headers.get("x-tag"),
						await response.text(),
					]).toEqual([path, method, status, allow, "root", ""]);
				}

				expect(seen.splice(0)).toEqual([
					`root ${method} ${route}`,
					`root ${method} ${route}`,
				]);
			}
		});

		it("should answer a served HEAD 404 and 405 through the chain with a Date and no body", async () => {
			await using server = serveApp(
				new Module()
					.middleware(tagged("root") as never)
					.route("POST", "/only", () => ok("post")),
			);

			for (const [path, status] of [
				["/nope", 404],
				["/only", 405],
			] as const) {
				const served = await server.fetch(path, { method: "HEAD" });
				const explicit = await server.app.fetch(
					new Request(server.url(path), { method: "HEAD" }),
					server.app.server,
				);
				const memory = await server.app.fetch(
					new Request(server.url(path), { method: "HEAD" }),
				);

				for (const response of [served, explicit]) {
					expect([
						path,
						response.status,
						response.headers.get("x-tag"),
						response.headers.has("date"),
						await response.text(),
					]).toEqual([path, status, "root", true, ""]);
				}

				expect([memory.status, memory.headers.get("x-tag")]).toEqual([
					status,
					"root",
				]);
			}
		});

		it("should stamp the Date on a served HEAD 404 and on the 405 of a path without links in an app with links elsewhere", async () => {
			await using server = serveApp(
				new Module()
					.route("POST", "/plain", () => ok("plain"))
					.group((module) =>
						module
							.middleware(tagged("scoped") as never)
							.route("POST", "/only", () => ok("only")),
					),
			);

			const response = await server.fetch("/plain", { method: "HEAD" });
			const missing = await server.fetch("/nope", { method: "HEAD" });
			const absent = await server.fetch("/nope");

			expect([
				response.status,
				response.headers.get("allow"),
				response.headers.get("x-tag"),
				response.headers.has("date"),
			]).toEqual([405, "POST, OPTIONS", null, true]);
			expect([
				missing.status,
				missing.headers.has("date"),
				absent.status,
			]).toEqual([404, true, 404]);
		});

		it("should run on a 404 only the links every route runs first", async () => {
			const seen: string[] = [];
			const plain = new Module()
				.middleware(tagged("plain", seen) as never)
				.use(new Module().middleware(tagged("nested", seen) as never));
			const app = new Cudenix(
				new Module()
					.middleware(tagged("root", seen) as never)
					.store(() => {
						seen.push("store");

						return { a: 1 };
					})
					.use(plain)
					.use(plain)
					.group(
						(module) =>
							module
								.middleware(tagged("group", seen) as never)
								.route("GET", "/a", () => ok("a")),
						{ prefix: "/g" },
					)
					.middleware(tagged("after", seen) as never)
					.use(
						new Module()
							.middleware(tagged("scoped", seen) as never)
							.use(
								new Module().route("GET", "/u", () => ok("u")),
							),
					)
					.route("GET", "/late", () => ok("late")),
			);

			for (const [path, method, links] of [
				["/nope", "GET", ["root", "store", "plain", "nested"]],
				[
					"/g/a",
					"DELETE",
					["root", "store", "plain", "nested", "group"],
				],
				[
					"/u",
					"DELETE",
					["root", "store", "plain", "nested", "after", "scoped"],
				],
			] as const) {
				const response = await app.fetch(
					new Request(`http://localhost${path}`, { method }),
				);

				expect([
					path,
					response.status,
					seen.splice(0).map((entry) => entry.split(" ")[0]),
				]).toEqual([path, method === "GET" ? 404 : 405, [...links]]);
			}
		});

		it("should run no link on a 404 when the root starts with a route, a group, a used module with routes or a validator", async () => {
			const seen: string[] = [];

			for (const module of [
				new Module()
					.route("GET", "/a", () => ok("a"))
					.middleware(tagged("late", seen) as never),
				new Module()
					.group((group) => group)
					.middleware(tagged("late", seen) as never)
					.route("GET", "/a", () => ok("a")),
				new Module()
					.use(
						new Module().use(
							new Module().group((group) =>
								group.route("GET", "/b", () => ok("b")),
							),
						),
					)
					.middleware(tagged("late", seen) as never)
					.use(routeA()),
				new Module()
					.use(
						new Module()
							.validator({ request: { query: schema() } })
							.middleware(tagged("late", seen) as never),
					)
					.use(routeA()),
				new Module()
					.validator({ request: { headers: schema() } })
					.middleware(tagged("late", seen) as never)
					.route("GET", "/a", () => ok("a")),
			]) {
				const app = new Cudenix(module as AnyModule);
				const missing = await app.fetch(
					new Request("http://localhost/nope"),
				);

				expect([missing.status, missing.headers.get("x-tag")]).toEqual([
					404,
					null,
				]);
			}

			expect(seen).toEqual([]);
		});

		it("should run on a 404 the root links after a used module without routes, up to its validator", async () => {
			const seen: string[] = [];

			for (const [module, links] of [
				[
					new Module()
						.use(
							new Module().middleware(
								tagged("inner", seen) as never,
							),
						)
						.middleware(tagged("after", seen) as never)
						.route("GET", "/a", () => ok("a")),
					["inner", "after"],
				],
				[
					new Module()
						.use(
							new Module().validator({
								request: { query: schema() },
							}),
						)
						.middleware(tagged("after", seen) as never)
						.route("GET", "/a", () => ok("a")),
					[],
				],
			] as const) {
				const response = await new Cudenix(module as AnyModule).fetch(
					new Request("http://localhost/missing"),
				);

				expect([
					response.status,
					seen.splice(0).map((entry) => entry.split(" ")[0]),
				]).toEqual([404, [...links]]);
			}
		});

		it.each([
			[
				"a middleware",
				(module: AnyModule): AnyModule =>
					module.middleware(() => fail("denied", { status: 401 })),
			],
			[
				"a store",
				(module: AnyModule): AnyModule =>
					module.store(() => fail("denied", { status: 401 })),
			],
			[
				"a middleware one use deeper",
				(module: AnyModule): AnyModule =>
					new Module().use(
						module.middleware(() =>
							fail("denied", { status: 401 }),
						),
					),
			],
		] as const)(
			"should not run on a 404 the links of a used module that declares routes, with %s",
			async (_, guarded) => {
				await using server = serveApp(
					new Module()
						.use(
							guarded(new Module()).route("GET", "/a", () =>
								ok("a"),
							),
						)
						.route("GET", "/b", () => ok("b")),
				);

				for (const [path, method, status] of [
					["/missing", "GET", 404],
					["/missing", "HEAD", 404],
					["/b", "DELETE", 405],
					["/b", "GET", 200],
				] as const) {
					for (const response of [
						await server.app.fetch(
							new Request(server.url(path), { method }),
						),
						await server.fetch(path, { method }),
					]) {
						expect([path, method, response.status]).toEqual([
							path,
							method,
							status,
						]);
					}
				}
			},
		);

		it("should answer a 405 without links when the path shares none before its first validator", async () => {
			const seen: string[] = [];
			const app = new Cudenix(
				new Module()
					.validator({ request: { headers: schema() } })
					.middleware(tagged("late", seen) as never)
					.route("GET", "/a", () => ok("a")),
			);
			const response = await app.fetch(
				new Request("http://localhost/a", { method: "DELETE" }),
			);

			expect([
				response.status,
				response.headers.get("allow"),
				response.headers.get("x-tag"),
				seen,
			]).toEqual([405, "GET, HEAD, OPTIONS", null, []]);
		});

		it("should hand a 405 the params of its path and the route its OPTIONS declares", async () => {
			const app = new Cudenix(
				new Module()
					.group(
						(module) =>
							module
								.store((context) => ({
									user: context.request.params.id,
								}))
								.middleware((context, next) => {
									context.response.headers.set(
										"x-user",
										context.store.user,
									);

									return next();
								})
								.route("GET", "/", () => ok("user")),
						{ prefix: "/users/:id" },
					)
					.route("OPTIONS", "/declared/:id", () => ok("declared"))
					.group(
						(module) =>
							module
								.middleware(tagged("declared") as never)
								.route("OPTIONS", "/:id", () => ok("scoped"))
								.route("GET", "/:id", () => ok("got")),
						{ prefix: "/scoped" },
					),
			);

			const user = await app.fetch(
				new Request("http://localhost/users/7", { method: "DELETE" }),
			);
			const declared = await app.fetch(
				new Request("http://localhost/declared/1", { method: "GET" }),
			);
			const declaredScope = await app.fetch(
				new Request("http://localhost/scoped/1", { method: "DELETE" }),
			);

			expect([
				user.status,
				user.headers.get("x-user"),
				user.headers.get("allow"),
			]).toEqual([405, "7", "GET, HEAD, OPTIONS"]);
			expect([declared.status, declared.headers.get("allow")]).toEqual([
				405,
				"OPTIONS",
			]);
			expect([
				declaredScope.status,
				declaredScope.headers.get("x-tag"),
				await declaredScope.text(),
			]).toEqual([405, "declared", ""]);
		});

		it("should let a boundary catch a link that throws on a 404 and a middleware answer its own 404 without touching the 405", async () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);
			const app = new Cudenix(
				new Module()
					.middleware(async (_context, next) => {
						try {
							return await next();
						} catch {
							return fail("internal", { status: 500 });
						}
					})
					.middleware(async (context, next) => {
						if (context.request.raw.headers.has("x-throw")) {
							throw new Error("boom");
						}

						const result = await next();

						return context.route === ""
							? fail({ error: "not_found" }, { status: 404 })
							: result;
					})
					.route("GET", "/a", () => ok("a")),
			);

			try {
				const thrown = await app.fetch(
					new Request("http://localhost/nope", {
						headers: { "x-throw": "1" },
					}),
				);
				const missing = await app.fetch(
					new Request("http://localhost/nope"),
				);
				const notAllowed = await app.fetch(
					new Request("http://localhost/a", { method: "DELETE" }),
				);

				expect([thrown.status, await thrown.text()]).toEqual([
					500,
					"internal",
				]);
				expect([missing.status, await missing.json()]).toEqual([
					404,
					{ error: "not_found" },
				]);
				expect([notAllowed.status, await notAllowed.text()]).toEqual([
					405,
					"",
				]);
				expect(errors).not.toHaveBeenCalled();
			} finally {
				errors.mockRestore();
			}
		});

		it("should answer 500 when a link of a miss throws outside any boundary", async () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);
			const app = new Cudenix(
				new Module()
					.middleware(() => {
						throw new Error("boom");
					})
					.route("GET", "/a", () => ok("a")),
			);

			try {
				for (const [path, method] of [
					["/nope", "GET"],
					["/a", "DELETE"],
				] as const) {
					const response = await app.fetch(
						new Request(`http://localhost${path}`, { method }),
					);

					expect([path, response.status]).toEqual([path, 500]);
				}
			} finally {
				errors.mockRestore();
			}
		});

		it("should keep the 404 and 405 of an app without links and serve its shared 404", async () => {
			await using server = serveApp(
				new Module()
					.group(
						(module) =>
							module
								.validator({ request: { query: schema() } })
								.middleware(tagged("late") as never)
								.route("GET", "/a", () => ok("a")),
						{ prefix: "/g" },
					)
					.route("GET", "/b", () => ok("b")),
			);
			const state = appState(server.app);
			const request = new Request(server.url("/nope"));

			expect(state.serverMiss(request)).toBe(NOT_FOUND);
			expect(state.serverMiss(request)).toBe(NOT_FOUND);
			expect(state.serverMethods.GET!.miss).toBe(state.serverMiss);
			expect(state.methods.GET!.miss).toBe(state.miss);

			const missing = state.miss(request) as Response;
			const notAllowed = state.miss(
				new Request(server.url("/g/a"), { method: "DELETE" }),
			) as Response;

			expect(missing).not.toBe(NOT_FOUND);
			expect([missing.status, notAllowed.status]).toEqual([404, 405]);
			expect(notAllowed.headers.get("x-tag")).toBeNull();
		});

		it("should resolve the misses once for the tables a later listen builds and the served HEAD table", async () => {
			const app = new Cudenix(
				new Module()
					.middleware(tagged("root") as never)
					.route("GET", "/a", () => ok("a")),
			);
			const memory = await app.fetch(
				new Request("http://localhost/nope"),
			);
			const state = appState(app);

			await using server = serveApp(
				new Module()
					.middleware(tagged("root") as never)
					.route("GET", "/a", () => ok("a")),
			);
			const explicit = await server.app.fetch(
				new Request(server.url("/nope"), { method: "HEAD" }),
				server.app.server,
			);
			const served = await server.fetch("/nope");
			const listened = state.miss;

			state.serve?.();

			expect([
				memory.headers.get("x-tag"),
				explicit.headers.get("x-tag"),
				served.headers.get("x-tag"),
			]).toEqual(["root", "root", "root"]);
			expect(state.serverMethods.GET!.miss).toBe(state.serverMiss);
			expect(state.miss).toBe(listened);
			expect(appState(server.app).servedHead()!.miss).toBe(
				appState(server.app).serverMiss,
			);
		});

		it("should tell a prefixed path from an unprefixed one that it overlaps", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/a/b", () => ok("b"))
					.group(
						(module) =>
							module
								.middleware(tagged("scoped") as never)
								.route("GET", "/:id", () => ok("id")),
						{ prefix: "/a" },
					)
					.route("HEAD", "/head", () => ok("head")),
			);

			for (const [path, method, status, tag, allow] of [
				["/a/b", "DELETE", 405, null, "GET, HEAD, OPTIONS"],
				["/a/c", "DELETE", 405, "scoped", "GET, HEAD, OPTIONS"],
				["/head", "GET", 405, null, "HEAD, OPTIONS"],
				["/head", "OPTIONS", 204, null, "HEAD, OPTIONS"],
				["/nope", "GET", 404, null, null],
			] as const) {
				const response = await app.fetch(
					new Request(`http://localhost${path}`, { method }),
				);

				expect([
					path,
					method,
					response.status,
					response.headers.get("x-tag"),
					response.headers.get("allow"),
				]).toEqual([path, method, status, tag, allow]);
			}
		});

		it.each([
			["a root middleware and a scoped one", true],
			["only a scoped middleware", false],
		])(
			"should answer the misses of a table of 1 536 alternatives or more with %s",
			async (_, rooted) => {
				let module: AnyModule = rooted
					? new Module().middleware(tagged("root") as never)
					: new Module();

				for (let i = 0; i < 1600; i++) {
					module = module.route("GET", longPath(i), () => ok(i));
				}

				const app = new Cudenix(
					module
						.group(
							(group) =>
								group
									.middleware(tagged("scoped") as never)
									.route("GET", "/:id", () => ok("id")),
							{ prefix: "/s" },
						)
						.route("HEAD", "/head", () => ok("head")),
				);
				const root = rooted ? "root" : null;

				for (const [path, method, status, tag, allow] of [
					["/nope", "GET", 404, root, null],
					[longPath(3), "DELETE", 405, root, "GET, HEAD, OPTIONS"],
					[
						"/s/1",
						"DELETE",
						405,
						rooted ? "root, scoped" : "scoped",
						"GET, HEAD, OPTIONS",
					],
					["/head", "GET", 405, root, "HEAD, OPTIONS"],
				] as const) {
					const response = await app.fetch(
						new Request(`http://localhost${path}`, { method }),
					);

					expect([
						path,
						response.status,
						response.headers.get("x-tag"),
						response.headers.get("allow"),
					]).toEqual([path, status, tag, allow]);
				}
			},
		);

		it("should answer the 404 of an unsafe rest param through the root links", async () => {
			await using server = serveApp(
				new Module()
					.middleware(tagged("root") as never)
					.route("GET", "/files/...path", (context) =>
						ok(context.request.params.path.join("/")),
					)
					.route("GET", "/assets/...path", ok("asset"))
					.ws("/live/...path", {}),
			);

			for (const path of [
				"/files/%2e%2e/x",
				"/assets/%2e%2e/x",
				"/live/%2e%2e/x",
			] as const) {
				for (const method of ["GET", "HEAD"]) {
					for (const response of [
						await server.app.fetch(
							new Request(server.url(path), { method }),
						),
						await server.fetch(path, { method }),
					]) {
						expect([
							path,
							method,
							response.status,
							response.headers.get("x-tag"),
						]).toEqual([path, method, 404, "root"]);
					}
				}
			}
		});

		it("should hand the root links the params of a param root prefix on a 405 and a 404 under it, and run none outside it, in memory and served", async () => {
			const seen: string[] = [];

			await using server = serveApp(
				new Module({ prefix: "/orgs/:org" })
					.store(({ request }) => {
						seen.push(request.params.org.toUpperCase());

						return { org: request.params.org };
					})
					.route("GET", "/x", ({ store }) => ok(store.org))
					.route("GET", "/files/...path", ({ request }) =>
						ok(request.params.path.join("|")),
					)
					.route("PUT", "/files/:name", () => ok("put")),
			);

			for (const [path, method, status, links] of [
				["/orgs/acme/x", "GET", 200, ["ACME"]],
				["/orgs/acme/x", "POST", 405, ["ACME"]],
				["/orgs/acme/nope", "GET", 404, ["ACME"]],
				["/orgs/a%20b/nope", "GET", 404, ["A B"]],
				["/orgs/acme", "HEAD", 404, ["ACME"]],
				["/orgs/acme/files/a%2Fb", "GET", 405, ["ACME"]],
				["/orgs/acme/files/a/b%2Fc", "GET", 404, ["ACME"]],
				["/orgs", "GET", 404, []],
				["/nope", "HEAD", 404, []],
				["/", "GET", 404, []],
			] as const) {
				for (const send of [
					() =>
						server.app.fetch(
							new Request(server.url(path), { method }),
						),
					() => server.fetch(path, { method }),
				]) {
					const response = await send();

					expect([
						path,
						method,
						response.status,
						seen.splice(0),
					]).toEqual([path, method, status, [...links]]);
				}
			}
		});

		it("should hand the root links the params of a rest root prefix on a 404 under it", async () => {
			const seen: string[] = [];
			const app = new Cudenix(
				new Module({ prefix: "/orgs/...org" })
					.store(({ request }) => {
						seen.push(
							(
								request as unknown as {
									params: { org: string[] };
								}
							).params.org.join("|"),
						);

						return { seen: true };
					})
					.route("GET", "/x", () => ok("x")),
			);

			for (const [path, links] of [
				["/orgs/acme/nope", ["acme|nope"]],
				["/nope", []],
			] as const) {
				const response = await app.fetch(
					new Request(`http://localhost${path}`),
				);

				expect([path, response.status, seen.splice(0)]).toEqual([
					path,
					404,
					[...links],
				]);
			}
		});
	});
});
