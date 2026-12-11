import { describe, expect, it, spyOn } from "bun:test";

import type { AppState, CompiledRoute } from "@/core/compile/compile";
import { degradeShadowedNatives, isNativePath, registerNativeRoute } from "@/core/compile/native";
import type { Endpoint } from "@/core/compile/router";
import { type AnyModule, Module } from "@/core/module";
import { ok } from "@/core/reply";
import { needsPathEncoding } from "@/utils/paths/encode-path-literal";

import { compareRouters } from "../../helpers/compare-routers";
import { rawRouters } from "../../helpers/raw-routers";
import { appState, serveApp } from "../../helpers/serve-app";

type NativeHandler = (request: Request, server: Bun.Server<unknown>) => Response;

interface Resolved {
	body: string;
	status: number;
}

const resolved = async (response: Response): Promise<Resolved> => ({
	body: await response.text(),
	status: response.status,
});

const compiledRoute = (path: string, native: boolean): CompiledRoute =>
	({ native, path }) as CompiledRoute;

const degraded = (...routes: [string, boolean][]): string[] => {
	const compiled = routes.map(([path, native]) => compiledRoute(path, native));

	degradeShadowedNatives(compiled);

	return compiled.filter((route) => route.native).map((route) => route.path);
};

const endpoint = (
	path: string,
	paramKeys: string[],
	response?: Response,
	method = "GET",
	dispatch: () => Promise<Response> | Response = () => new Response("dispatch"),
): Endpoint => ({ dispatch, paramKeys, path, response, route: { method } }) as unknown as Endpoint;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const TEXT = "static";

const fallback = (): Response => new Response("fallback");

const nativeRequest = (params: Record<string, string>): Request =>
	({ params }) as unknown as Request;

const reject = (): Promise<Response> => Promise.reject(new Error("late"));

const late = async (): Promise<never> => {
	await Bun.sleep(100);

	throw new Error("late");
};

const abortAfter = async (url: string): Promise<void> => {
	const controller = new AbortController();
	const pending = fetch(url, { signal: controller.signal });

	await Bun.sleep(20);
	controller.abort();
	await pending.catch(() => undefined);
};

describe("core/compile/native", () => {
	describe("isNativePath", () => {
		it("should accept paths that Bun matches like the router", () => {
			for (const path of [
				"/",
				"/a",
				"/a/b/c",
				"/users/:id",
				"/:a/:b",
				"/users/",
				"/a.b",
				"/a..b",
				"/a-b_c~d",
				"/a|b!$&'()*+,;=@",
				"/a%20b",
			]) {
				expect(isNativePath(path)).toBe(true);
			}
		});

		it("should reject paths that Bun cannot match like the router", () => {
			for (const path of [
				"/café",
				"/a/ü/b",
				"/users/:id?",
				"/a?b",
				"/files/*",
				"/files/*rest",
				"/files/...rest",
				"/files/...rest?",
				"/a...b",
				"/a b",
				"/a{b}",
				"/a#b",
				"/a\u007F",
				'/a"b',
				"/a^b",
				"/a`b",
				"/a<b>",
			]) {
				expect(isNativePath(path)).toBe(false);
			}
		});

		it("should accept a colon inside a static segment, which Bun reads literally", () => {
			for (const path of [
				"/files:batchGet/:id",
				"/users:search",
				"/opens/09:30",
				"/a:b",
				"/:id/v:id",
				"/files/:name/meta:x",
				"/v1/:shelf/books:batchGet",
			]) {
				expect(isNativePath(path)).toBe(true);
			}
		});
	});

	describe("encoded characters", () => {
		it("should reject exactly the code units a client encodes", () => {
			const mismatches: number[] = [];

			for (let charCode = 0; charCode <= 0xff_ff; charCode++) {
				const character = String.fromCharCode(charCode);

				if (
					character !== "/" &&
					isNativePath(`/a${character}b`) !== !needsPathEncoding(character)
				) {
					mismatches.push(charCode);
				}
			}

			expect(mismatches).toEqual([]);
		});
	});

	describe("degradeShadowedNatives", () => {
		it("should degrade a native preceded by a non-native that may match the same url", () => {
			expect(degraded(["/users/café", false], ["/users/:id", true])).toEqual([]);
			expect(degraded(["/x/...rest", false], ["/:p/y/z", true])).toEqual([]);
			expect(degraded(["/a/:b?", false], ["/a/:c", true])).toEqual([]);
		});

		it("should keep a native shorter than the required segments of a preceding non-native", () => {
			expect(degraded(["/a/b/:c", false], ["/a/:x", true])).toEqual(["/a/:x"]);
		});

		it("should keep a native that no preceding non-native can match", () => {
			expect(degraded(["/x/café", false], ["/y/:id", true])).toEqual(["/y/:id"]);
			expect(degraded(["/a/b/café", false], ["/:p/:q", true])).toEqual(["/:p/:q"]);
			expect(degraded(["/a/:b?", false], ["/a/:c/d", true])).toEqual(["/a/:c/d"]);
		});

		it("should only look at the routes that precede the native", () => {
			expect(degraded(["/users/:id", true], ["/users/café", false])).toEqual(["/users/:id"]);
			expect(degraded(["/a", true], ["/users/:id", true], ["/b", true])).toEqual([
				"/a",
				"/users/:id",
				"/b",
			]);
		});
	});

	describe("registerNativeRoute", () => {
		it("should register a settled static response as is", () => {
			const routes: AppState["routes"] = {};
			const response = new Response("static");
			registerNativeRoute(routes, "GET", endpoint("/a", [], response), fallback, TEXT);

			expect(routes["/a"]!.GET).toBe(response);
		});

		it("should register the dispatch of a streamed static response or a route without params", async () => {
			const routes: AppState["routes"] = {};
			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new Uint8Array([1]));
				},
			});
			const streamed = endpoint("/a", [], new Response(stream));
			const plain = endpoint("/a", []);
			const server = undefined as unknown as Bun.Server<unknown>;
			registerNativeRoute(routes, "GET", streamed, fallback, stream);
			registerNativeRoute(routes, "HEAD", plain, fallback, TEXT);

			for (const method of ["GET", "HEAD"] as const) {
				const handler = routes["/a"]![method] as unknown as NativeHandler;

				expect(await handler(nativeRequest({}), server).text()).toBe("dispatch");
			}
		});

		it("should register a body-less static HEAD declared as HEAD as its dispatch, without cloning or reading it", () => {
			const routes: AppState["routes"] = {};
			const upgrade = new Response(undefined, { status: 426 });
			const clone = spyOn(upgrade, "clone");
			const blob = spyOn(upgrade, "blob");
			const declared = endpoint("/a", [], upgrade, "HEAD");

			registerNativeRoute(routes, "HEAD", declared, fallback, undefined);

			expect(clone).not.toHaveBeenCalled();
			expect(blob).not.toHaveBeenCalled();
			expect(routes["/a"]!["HEAD"]).toBe(declared.dispatch);
		});

		it("should register the static HEAD derived from a GET that Bun does not serve as static as its dispatch, without cloning or reading it", () => {
			const routes: AppState["routes"] = {};
			const upgrade = new Response(undefined, { status: 426 });
			const clone = spyOn(upgrade, "clone");
			const blob = spyOn(upgrade, "blob");
			const handler = endpoint("/a", []);
			const derived = endpoint("/a", [], upgrade);
			const alone = endpoint("/b", [], upgrade);

			registerNativeRoute(routes, "GET", handler, fallback, undefined);
			registerNativeRoute(routes, "HEAD", derived, fallback, undefined);
			registerNativeRoute(routes, "HEAD", alone, fallback, undefined);

			expect(clone).not.toHaveBeenCalled();
			expect(blob).not.toHaveBeenCalled();
			expect(routes["/a"]!["GET"]).toBe(handler.dispatch);
			expect(routes["/a"]!["HEAD"]).toBe(derived.dispatch);
			expect(routes["/b"]!["HEAD"]).toBe(alone.dispatch);
		});

		it("should register the HEAD of a socket without a GET as a function and answer the same bodyless 426 served and in memory", async () => {
			await using server = serveApp(new Module().ws("/chat", {}));

			const served = await server.fetch("/chat", { method: "HEAD" });
			const memory = await server.app.fetch(
				new Request(server.url("/chat"), { method: "HEAD" }),
			);

			expect(appState(server.app).routes["/chat"]!["HEAD"]).toBeInstanceOf(Function);
			expect(served.headers.get("date")).toMatch(/ GMT$/u);
			expect(memory.headers.get("date")).toBeNull();

			for (const response of [served, memory]) {
				expect({
					body: await response.text(),
					connection: response.headers.get("connection"),
					length: response.headers.get("content-length"),
					status: response.status,
					tag: response.headers.get("etag"),
					type: response.headers.get("content-type"),
					upgrade: response.headers.get("upgrade"),
				}).toEqual({
					body: "",
					connection: "Upgrade",
					length: null,
					status: 426,
					tag: null,
					type: null,
					upgrade: "websocket",
				});
			}

			const conditional = await server.fetch("/chat", {
				headers: { "if-none-match": "*" },
				method: "HEAD",
			});

			expect(conditional.status).toBe(426);
			expect(conditional.headers.get("content-length")).toBeNull();
		});

		it("should read no body to register the routes of a socket", async () => {
			const blob = spyOn(Response.prototype, "blob");

			try {
				await using server = serveApp(new Module().ws("/echo", {}));

				const head = await server.fetch("/echo", { method: "HEAD" });

				expect(blob).not.toHaveBeenCalled();
				expect(head.status).toBe(426);
			} finally {
				blob.mockRestore();
			}
		});

		it("should hand Bun the dispatch itself, since it never rejects", async () => {
			const routes: AppState["routes"] = {};
			const server = undefined as unknown as Bun.Server<unknown>;
			const plain = endpoint("/a", [], undefined, "GET", reject);
			const params = endpoint("/b/:id", ["id"], undefined, "GET", reject);

			registerNativeRoute(routes, "GET", plain, fallback, TEXT);
			registerNativeRoute(routes, "GET", params, fallback, TEXT);

			expect(routes["/a"]!.GET).toBe(plain.dispatch as never);

			const handler = routes["/b/:id"]!.GET as unknown as (
				request: Request,
				server: Bun.Server<unknown>,
			) => Promise<Response>;
			const rejected: unknown = await handler(nativeRequest({ id: "1" }), server).catch(
				(error: unknown) => error,
			);

			expect((rejected as Error).message).toBe("late");
		});

		it("should leave the HEAD of a static GET to Bun without reading or hashing its body", () => {
			const routes: AppState["routes"] = {};
			const get = new Response("x".repeat(16_384));
			const blob = new Response(new Blob(["typed"], { type: "text/plain" }));
			const clone = spyOn(Response.prototype, "clone");
			const hash = spyOn(Bun.hash, "xxHash64");

			try {
				registerNativeRoute(routes, "GET", endpoint("/a", [], get), fallback, TEXT);
				registerNativeRoute(routes, "HEAD", endpoint("/a", [], get), fallback, TEXT);

				expect([clone.mock.calls.length, hash.mock.calls.length]).toEqual([0, 0]);
				expect(routes["/a"]!["GET"]).toBe(get);
				expect(routes["/a"]!["HEAD"]).toBeUndefined();

				registerNativeRoute(routes, "GET", endpoint("/b", [], blob), fallback, new Blob());
				clone.mockClear();
				registerNativeRoute(routes, "HEAD", endpoint("/b", [], blob), fallback, new Blob());

				expect(routes["/b"]!["GET"]).toBe(blob);
				expect(routes["/b"]!["HEAD"]).toBeUndefined();
				expect(clone).not.toHaveBeenCalled();
			} finally {
				clone.mockRestore();
				hash.mockRestore();
			}
		});

		it("should see Bun derive the HEAD of a static GET with its ETag, its 304, its 412 and a Date, and answer If-None-Match * with 304 without an ETag", async () => {
			const tag = `"${Bun.hash.xxHash64("static").toString(16).padStart(16, "0")}"`;
			const server = Bun.serve({
				fetch: () => new Response("fetch"),
				hostname: "127.0.0.1",
				port: 0,
				routes: {
					"/created": new Response("made", { status: 201 }),
					"/declared": new Response("x", { headers: { etag: '"mine"' } }),
					"/empty": new Response(""),
					"/empty-tag": new Response("x", { headers: { etag: '""' } }),
					"/plain": new Response("static", { headers: { "x-custom": "1" } }),
					"/sized": new Response("static", { headers: { "content-length": "6" } }),
				},
			});
			const head = async (
				path: string,
				headers?: Record<string, string>,
			): Promise<Response> => {
				const url = `http://127.0.0.1:${server.port}${path}`;
				const get = await fetch(url, { headers });
				const derived = await fetch(url, { headers, method: "HEAD" });

				await get.arrayBuffer();

				expect([
					path,
					headers,
					derived.status,
					[...derived.headers].filter(([name]) => name !== "date"),
				]).toEqual([
					path,
					headers,
					get.status,
					[...get.headers].filter(([name]) => name !== "date"),
				]);
				expect(derived.headers.get("date")).toMatch(/ GMT$/u);
				expect(await derived.text()).toBe("");

				return derived;
			};

			try {
				for (const condition of [tag, `W/${tag}`, `"other", ${tag}`, "*"]) {
					const notModified = await head("/plain", { "if-none-match": condition });

					expect(notModified.status).toBe(304);
					expect(notModified.headers.get("etag")).toBe(tag);
					expect(notModified.headers.get("x-custom")).toBe("1");
					expect(notModified.headers.get("content-length")).toBeNull();
				}

				for (const headers of [undefined, { "if-none-match": '"other"' }]) {
					const answered = await head("/plain", headers);

					expect(answered.status).toBe(200);
					expect(answered.headers.get("etag")).toBe(tag);
				}

				const created = await head("/created", { "if-none-match": "*" });
				const empty = await head("/empty", { "if-none-match": "*" });
				const failed = await head("/sized", { "if-match": '"other"' });
				const bare = await head("/plain", { "if-match": '"other"' });
				const matched = await head("/declared", { "if-none-match": '"mine"' });
				const declared = await head("/declared");
				const unchanged = await head("/sized", { "if-none-match": "*" });
				const emptyMatch = await head("/sized", { "if-match": "" });
				const emptyTag = await head("/empty-tag", { "if-none-match": "" });

				expect(created.status).toBe(201);
				expect(created.headers.get("etag")).toStartWith('"');
				expect(matched.status).toBe(304);
				expect(declared.headers.get("etag")).toBe('"mine"');
				expect(empty.status).toBe(304);
				expect(empty.headers.get("etag")).toBeNull();
				expect(failed.status).toBe(412);
				expect(failed.headers.get("content-length")).toBe("0");
				expect(bare.headers.get("content-length")).toBe("0");
				expect(unchanged.status).toBe(304);
				expect(unchanged.headers.get("content-length")).toBeNull();
				expect(emptyMatch.status).toBe(200);
				expect(emptyTag.status).toBe(200);
			} finally {
				await server.stop(true);
			}
		});

		it("should still see Bun answer a static Response under HEAD with content-length 0 and an ETag that a handler's HEAD does not send", async () => {
			const tag = `"${Bun.hash.xxHash64("declared").toString(16).padStart(16, "0")}"`;
			const server = Bun.serve({
				fetch: () => new Response("fetch"),
				hostname: "127.0.0.1",
				port: 0,
				routes: {
					"/fn/empty": { HEAD: () => new Response(undefined) },
					"/fn/text": {
						GET: () => new Response("get"),
						HEAD: () => new Response("declared"),
					},
					"/static/empty": { HEAD: new Response(undefined) },
					"/static/text": {
						GET: () => new Response("get"),
						HEAD: new Response("declared"),
					},
				},
			});

			try {
				for (const [path, answers] of [
					[
						"/static/empty",
						[
							[200, "0", null],
							[304, null, null],
							[412, "0", null],
						],
					],
					[
						"/fn/empty",
						[
							[200, null, null],
							[200, null, null],
							[200, null, null],
						],
					],
					[
						"/static/text",
						[
							[200, "8", tag],
							[304, null, tag],
							[412, "0", tag],
						],
					],
					[
						"/fn/text",
						[
							[200, "8", null],
							[200, "8", null],
							[200, "8", null],
						],
					],
				] as const) {
					const seen: unknown[] = [];

					for (const headers of [
						{},
						{ "if-none-match": "*" },
						{ "if-match": '"other"' },
					]) {
						const head = await fetch(`http://127.0.0.1:${server.port}${path}`, {
							headers,
							method: "HEAD",
						});

						seen.push([
							head.status,
							head.headers.get("content-length"),
							head.headers.get("etag"),
						]);
					}

					expect([path, seen]).toEqual([path, answers]);
				}
			} finally {
				await server.stop(true);
			}
		});

		it("should register only a static GET as the Response itself, and a static HEAD, declared or derived, untyped or a file, as its dispatch", () => {
			const routes: AppState["routes"] = {};
			const get = new Response("get");
			const head = new Response("declared");
			const untyped = new Response(new Blob(["abc"]));
			const file = new Response(Bun.file(import.meta.path));
			const declared = endpoint("/a", [], head, "HEAD");
			const derived = endpoint("/b", [], head);
			const blob = endpoint("/c", [], untyped);
			const read = endpoint("/d", [], file, "HEAD");

			registerNativeRoute(routes, "GET", endpoint("/a", [], get), fallback, TEXT);
			registerNativeRoute(routes, "HEAD", declared, fallback, TEXT);
			registerNativeRoute(routes, "HEAD", derived, fallback, TEXT);
			registerNativeRoute(routes, "HEAD", blob, fallback, new Blob());
			registerNativeRoute(routes, "HEAD", read, fallback, Bun.file(import.meta.path));

			expect(routes["/a"]!["GET"]).toBe(get);
			expect(routes["/a"]!["HEAD"]).toBe(declared.dispatch);
			expect(routes["/b"]!["HEAD"]).toBe(derived.dispatch);
			expect(routes["/c"]!["HEAD"]).toBe(blob.dispatch);
			expect(routes["/d"]!["HEAD"]).toBe(read.dispatch);
			expect(head.headers.get("date")).toBeNull();
		});

		it("should send a dot-segment or backslash param through the fallback", async () => {
			const routes: AppState["routes"] = {};
			registerNativeRoute(routes, "GET", endpoint("/a/:x/:y", ["x", "y"]), fallback, TEXT);

			const handler = routes["/a/:x/:y"]!.GET as unknown as NativeHandler;
			const server = undefined as unknown as Bun.Server<unknown>;

			for (const [params, body] of [
				[{ x: "1", y: "2" }, "dispatch"],
				[{ x: "1", y: ".." }, "fallback"],
				[{ x: ".", y: "2" }, "fallback"],
				[{ x: "...", y: "2" }, "dispatch"],
				[{ x: ".a", y: "a." }, "dispatch"],
				[{ x: "..a", y: "2" }, "dispatch"],
				[{ x: String.raw`a\b`, y: "2" }, "fallback"],
				[{ x: "1", y: String.raw`..\secret` }, "fallback"],
				[{ x: "1", y: "\\" }, "fallback"],
			] as const) {
				const result = handler(nativeRequest(params), server);

				expect(await result.text()).toBe(body);
			}
		});

		it("should guard a settled static response of a route with params", async () => {
			const routes: AppState["routes"] = {};
			const response = new Response("static");
			const server = undefined as unknown as Bun.Server<unknown>;

			for (const method of ["GET", "HEAD"] as const) {
				registerNativeRoute(
					routes,
					method,
					endpoint("/a/:id", ["id"], response, method, () => response.clone()),
					fallback,
					TEXT,
				);
			}

			for (const method of ["GET", "HEAD"] as const) {
				const handler = routes["/a/:id"]![method] as unknown as NativeHandler;

				expect(handler).not.toBe(response);
				expect(await handler(nativeRequest({ id: "1" }), server).text()).toBe("static");
				expect(await handler(nativeRequest({ id: ".." }), server).text()).toBe("fallback");
			}
		});
	});

	describe("precedence", () => {
		it("should resolve every kind of route identically over the network and in memory", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/users/:id/...rest", (context) =>
						ok(`rest ${context.request.params.rest.join("|")}`),
					)
					.route("GET", "/users/:id/posts/:post?", (context) =>
						ok(`optional ${context.request.params.id} ${context.request.params.post}`),
					)
					.route("GET", "/users/:id", (context) =>
						ok(`param ${context.request.params.id}`),
					)
					.route("GET", "/users/me", () => ok("static me"))
					.route("GET", "/café", () => ok("cafe"))
					.route("GET", "/trailing/", () => ok("trailing"))
					.route("GET", "/files/...path", (context) =>
						ok(`files ${context.request.params.path.join("|")}`),
					)
					.route("GET", "/tags/:tag", (context) =>
						ok(`tag ${context.request.params.tag}`),
					)
					.route("GET", "/tags/café", () => ok("tag static"))
					.route("GET", "/:p/y/z", (context) => ok(`p ${context.request.params.p}`))
					.route("GET", "/x/...r", () => ok("x rest"))
					.route("GET", "/opt/:a?", (context) => ok(`opt ${context.request.params.a}`))
					.route("GET", "/opt/:b/c", (context) => ok(`opt c ${context.request.params.b}`))
					.use(
						new Module({ prefix: "/v1" }).route("GET", "/items/:id", (context) =>
							ok(`item ${context.request.params.id}`),
						),
					),
			);

			for (const [path, status, body, fallbackCalls] of [
				["/users/me", 200, "static me", 0],
				["/users/7", 200, "param 7", 0],
				["/users/7/posts", 200, "optional 7 undefined", 1],
				["/users/7/posts/9", 200, "optional 7 9", 1],
				["/users/7/a/b", 200, "rest a|b", 1],
				["/caf%C3%A9", 200, "cafe", 1],
				["/trailing/", 200, "trailing", 0],
				["/trailing", 404, "", 1],
				["/files/a/b", 200, "files a|b", 1],
				["/tags/caf%C3%A9", 200, "tag static", 1],
				["/tags/x", 200, "tag x", 1],
				["/x/y/z", 200, "x rest", 1],
				["/q/y/z", 200, "p q", 1],
				["/opt", 200, "opt undefined", 1],
				["/opt/x", 200, "opt x", 1],
				["/opt/x/c", 200, "opt c x", 0],
				["/v1/items/3", 200, "item 3", 0],
			] as const) {
				const result = await compareRouters(server, path);

				expect(result.native).toEqual({ body, status });
				expect(result.direct).toEqual({ body, status });
				expect(result.serverFallbackCalls).toBe(fallbackCalls);
			}
		});

		it.each([
			[["/:p", "/b/:s?"], "/b", "/b/:s?", "/:p"],
			[["/a/b/:x?/c", "/a/:y/c"], "/a/b/c", "/a/b/:x?/c", "/a/:y/c"],
			[["/é/:r", "/:p/b"], "/%C3%A9/b", "/é/:r", "/:p/b"],
		] as const)(
			"should resolve a native shadowed by a higher-ranked non-native like in memory: %j",
			async (paths, url, body, shadowed) => {
				let module: AnyModule = new Module();

				for (const path of paths) {
					module = module.route("GET", path as "/b", () => ok(path));
				}

				await using server = serveApp(module);

				const served = await server.fetch(url);
				const memory = await server.app.fetch(new Request(server.url(url)));

				expect(await served.text()).toBe(body);
				expect(await memory.text()).toBe(body);
				expect(appState(server.app).routes[shadowed]).toBeUndefined();
			},
		);

		it.each([
			[["/v1.0/a/:x?", "/v2.0/:y"], "/v2.0/:y"],
			[["/é/b", "/a/b"], "/a/b"],
			[["/a/é", "/a/b"], "/a/b"],
		] as const)(
			"should keep a native that a different static literal cannot match: %j",
			async (paths, native) => {
				let module: AnyModule = new Module();

				for (const path of paths) {
					module = module.route("GET", path as "/b", () => ok(path));
				}

				await using server = serveApp(module);

				const response = await server.fetch(native.replace(":y", "1") as `/${string}`);

				expect(appState(server.app).routes[native]?.GET).toBeFunction();
				expect(await response.text()).toBe(native);
				expect(server.fallbackCalls()).toBe(0);
			},
		);

		it("should leave a degraded native out of Bun's table", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/tags/:tag", () => ok("param"))
					.route("GET", "/tags/café", () => ok("static"))
					.route("GET", "/users/:id", () => ok("user")),
			);

			const { routes } = appState(server.app);

			expect(routes["/tags/:tag"]).toBeUndefined();
			expect(routes["/users/:id"]?.GET).toBeFunction();
			expect(routes["/users/:id"]?.HEAD).toBeFunction();
			expect(routes["/users/:id"]?.OPTIONS).toBeFunction();
		});
	});

	describe("aborted clients", () => {
		it("should log a handler that rejects after its client aborted, natively and through the fallback", async () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);
			try {
				await using server = serveApp(
					new Module()
						.route("GET", "/native", late)
						.route("GET", "/native/:id", late)
						.route("GET", "/fallback/:id?", late),
				);

				expect(appState(server.app).routes["/native"]?.GET).toBeFunction();

				await abortAfter(server.url("/native"));
				await abortAfter(server.url("/native/1"));
				await abortAfter(server.url("/fallback/1"));
				await Bun.sleep(200);

				expect(errors).toHaveBeenCalledTimes(3);
			} finally {
				errors.mockRestore();
			}
		});

		it("should still see Bun drop the rejection of a route whose client aborted", async () => {
			let calls = 0;

			const server = Bun.serve({
				error: () => {
					calls++;

					return new Response(undefined, { status: 500 });
				},
				fetch: () => new Response("fetch"),
				hostname: "127.0.0.1",
				port: 0,
				routes: {
					"/x": async () => {
						await Bun.sleep(100);

						throw new Error("late");
					},
				},
			});

			try {
				await abortAfter(`http://127.0.0.1:${server.port}/x`);
				await Bun.sleep(200);

				expect(calls).toBe(0);
			} finally {
				await server.stop(true);
			}
		});
	});

	describe("dot segments", () => {
		it("should resolve a raw dot-segment param like the normalized url in memory", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/", () => ok("root"))
					.route("GET", "/one/", () => ok("one slash"))
					.route("GET", "/one/:id", (context) =>
						ok(`param ${context.request.params.id}`),
					),
			);

			for (const [target, expected] of [
				["/one/..", { body: "root", status: 200 }],
				["/one/%2e%2e", { body: "root", status: 200 }],
				["/one/%2E.", { body: "root", status: 200 }],
				["/one/.", { body: "one slash", status: 200 }],
				["/one/...", { body: "param ...", status: 200 }],
			] as const) {
				const { body, status } = await rawRouters(
					server,
					`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
				);
				const direct = await resolved(
					await server.app.fetch(new Request(server.url("/") + target.slice(1))),
				);

				expect({ body, status }).toEqual(expected);
				expect(direct).toEqual(expected);
			}
		});

		it("should answer a raw dot-segment param with 404 when nothing matches the normalized url", async () => {
			await using server = serveApp(
				new Module().route("GET", "/one/:id", (context) =>
					ok(`param ${context.request.params.id}`),
				),
			);

			for (const target of ["/one/..", "/one/%2e%2e", "/one/%2E.", "/one/."]) {
				const { body, status } = await rawRouters(
					server,
					`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
				);
				const direct = await resolved(
					await server.app.fetch(new Request(server.url("/") + target.slice(1))),
				);

				expect({ body, status }).toEqual({ body: "", status: 404 });
				expect(direct).toEqual({ body: "", status: 404 });
			}
		});

		it("should answer a raw dot-segment param with 404 on a precomputed or socket route", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/one/:id", ok("static"))
					.route("POST", "/two/:a/:b", ok("static"))
					.ws("/socket/:id", {}),
			);

			for (const [method, target] of [
				["GET", "/one/.."],
				["GET", "/one/."],
				["GET", "/one/%2e%2e"],
				["HEAD", "/one/.."],
				["POST", "/two/x/.."],
				["POST", "/two/../x"],
				["HEAD", "/socket/.."],
			] as const) {
				const { status } = await rawRouters(
					server,
					`${method} ${target} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
				);
				const direct = await server.app.fetch(
					new Request(server.url("/") + target.slice(1), { method }),
				);

				expect({ method, status, target }).toEqual({ method, status: 404, target });
				expect(direct.status).toBe(404);
			}

			const kept = await compareRouters(server, "/one/1");

			expect(kept.native).toEqual({ body: "static", status: 200 });
			expect(kept.serverFallbackCalls).toBe(0);
		});
	});

	describe("security", () => {
		it("should answer 404 to a rest param that decodes to a traversal", async () => {
			let calls = 0;

			await using server = serveApp(
				new Module().route("GET", "/files/...path", (context) => {
					calls++;

					return ok(context.request.params.path.join("|"));
				}),
			);

			for (const target of [
				"/files/a%2F..%2F..%2Fsecret",
				"/files/a%5Cb",
				"/files/%5C..",
				"/files/%00x",
				"/files/a/%2e%2e",
				"/files/%2e%2e",
			]) {
				const native = await rawRouters(
					server,
					`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
				);
				const live = await server.fetch(target as `/${string}`);
				const direct = await server.app.fetch(
					new Request(server.url("/") + target.slice(1)),
				);

				expect(native.status).toBe(404);
				expect(live.status).toBe(404);
				expect(direct.status).toBe(404);
			}

			expect(calls).toBe(0);

			const allowed = await compareRouters(server, "/files/a/b%20c");

			expect(allowed.native).toEqual({ body: "a|b c", status: 200 });
			expect(allowed.direct).toEqual({ body: "a|b c", status: 200 });
		});

		it("should still decode an encoded slash in a simple param", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/native/:id", (context) => ok(context.request.params.id))
					.route("GET", "/fallback/:id?", (context) =>
						ok(String(context.request.params.id)),
					),
			);

			for (const [path, fallbackCalls] of [
				["/native/a%2Fb", 0],
				["/fallback/a%2Fb", 1],
			] as const) {
				const result = await compareRouters(server, path);

				expect(result.native).toEqual({ body: "a/b", status: 200 });
				expect(result.direct).toEqual({ body: "a/b", status: 200 });
				expect(result.serverFallbackCalls).toBe(fallbackCalls);
			}
		});
	});

	describe("served static routes", () => {
		it("should send no ETag from a static route of a method other than GET, a declared HEAD included", async () => {
			await using server = serveApp(
				new Module()
					.route("PUT", "/put", ok({ saved: true }))
					.route("POST", "/post", ok({ saved: true }, { status: 201 }))
					.route("DELETE", "/delete", ok("gone"))
					.route("HEAD", "/head", ok("head"))
					.route("GET", "/get", ok("got")),
			);

			for (const [method, path, etag] of [
				["PUT", "/put", false],
				["POST", "/post", false],
				["DELETE", "/delete", false],
				["HEAD", "/head", false],
				["GET", "/get", true],
			] as const) {
				const response = await server.fetch(path, { method });

				await response.arrayBuffer();

				expect({ etag: response.headers.has("etag"), path }).toEqual({ etag, path });
			}
		});

		it("should answer a declared static HEAD the same served and in memory, without a body, with one and from a Bun.file, without the ETag or the conditionals of a static Response", async () => {
			const file = Bun.file(import.meta.path);

			await using server = serveApp(
				new Module()
					.route("HEAD", "/none", ok(null))
					.route("HEAD", "/text", ok("declared"))
					.route("HEAD", "/json", ok({ a: 1 }))
					.route("HEAD", "/file", ok(file)),
			);

			for (const [path, status, length] of [
				["/none", 204, null],
				["/text", 200, "8"],
				["/json", 200, "7"],
				["/file", 200, String(file.size)],
			] as const) {
				expect([path, typeof appState(server.app).routes[path]!["HEAD"]]).toEqual([
					path,
					"function",
				]);

				for (const headers of [{}, { "if-none-match": "*" }, { "if-match": '"other"' }]) {
					const served = await server.fetch(path, { headers, method: "HEAD" });
					const memory = await server.app.fetch(
						new Request(server.url(path), { headers, method: "HEAD" }),
					);
					const answers: unknown[] = [];

					for (const response of [served, memory]) {
						answers.push({
							body: await response.text(),
							etag: response.headers.get("etag"),
							path,
							status: response.status,
							type: response.headers.get("content-type"),
						});
					}

					expect(answers[0]).toEqual(answers[1]);
					expect(answers[0]).toMatchObject({ body: "", etag: null, status });
					expect([path, served.headers.get("content-length")]).toEqual([path, length]);
					expect(memory.headers.get("content-length")).toBeNull();
					expect(served.headers.get("date")).toMatch(/ GMT$/u);
					expect(memory.headers.get("date")).toBeNull();
				}
			}
		});

		it("should give an untyped static body the type of its dynamic twin, and never a HEAD type its GET lacks", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/text", ok(new Blob(["<b>x</b>"])))
					.route("GET", "/fn/text", () => ok(new Blob(["<b>x</b>"])))
					.route("GET", "/png", ok(new Blob([PNG])))
					.route("GET", "/fn/png", () => ok(new Blob([PNG])))
					.route("GET", "/raw", ok(new Response(PNG)))
					.route("GET", "/fn/raw", () => ok(new Response(new Blob([PNG])))),
			);

			for (const path of ["/text", "/png", "/raw"] as const) {
				const get = await server.fetch(path);
				const twin = await server.fetch(`/fn${path}`);
				const head = await server.fetch(path, { method: "HEAD" });

				await get.arrayBuffer();
				await twin.arrayBuffer();

				expect(get.headers.get("content-type")).toBe(twin.headers.get("content-type"));
				expect([null, get.headers.get("content-type")]).toContain(
					head.headers.get("content-type"),
				);
			}
		});
	});
});
