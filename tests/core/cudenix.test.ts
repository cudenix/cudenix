import { describe, expect, it, spyOn } from "bun:test";
import { rm } from "node:fs/promises";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { ok } from "@/core/reply";

import { request } from "../helpers/request";
import { schema } from "../helpers/schema";
import { appState, serveApp } from "../helpers/serve-app";
import { socketPath } from "../helpers/socket-path";

const FAKE_SERVER = { id: "fake" } as unknown as Bun.Server<unknown>;

const GROUP_ERROR =
	'group "/admin" callback must return the module it receives';

const ROOT_EXTENDED =
	"the module passed to new Cudenix was extended afterwards: pass the value its last call returned";

const serverProbe = (): {
	module: AnyModule;
	seen: (Bun.Server<unknown> | undefined)[];
} => {
	const seen: (Bun.Server<unknown> | undefined)[] = [];

	return {
		module: new Module().route("GET", "/a", (context) => {
			seen.push(context.server);

			return ok("v1");
		}),
		seen,
	};
};

const foreignGroup = (): AnyModule =>
	new Module().group(() => new Module().route("GET", "/x", ok("x")), {
		prefix: "/admin",
	});

describe("core/cudenix", () => {
	describe("late declarations", () => {
		const LATE =
			"module already compiled: declare routes before compile(), listen() or the first fetch";

		it("should throw when a route is declared after compile()", () => {
			const module = new Module().route("GET", "/a", () => ok("a"));

			new Cudenix(module).compile();

			expect(() => module.route("GET", "/b", () => ok("b"))).toThrow(
				LATE,
			);
		});

		it("should throw when a route is declared after the first fetch", async () => {
			const module = new Module().route("GET", "/a", () => ok("a"));
			const result = await new Cudenix(module).fetch(request("/a"));

			expect(await result.text()).toBe("a");
			expect(() => module.route("GET", "/b", () => ok("b"))).toThrow(
				LATE,
			);
		});

		it("should throw on the first fetch and on listen() when the module passed to new Cudenix was extended afterwards", () => {
			const module = new Module().route("GET", "/a", () => ok("a"));
			const app = new Cudenix(module);

			module.route("GET", "/extra", () => ok("extra"));

			expect(() => app.fetch(request("/extra"))).toThrow(ROOT_EXTENDED);
			expect(() =>
				app.listen({ hostname: "127.0.0.1", port: 0 }),
			).toThrow(ROOT_EXTENDED);
		});

		it("should throw when a route is declared after listen()", async () => {
			const module = new Module().route("GET", "/a", () => ok("a"));
			const server = new Cudenix(module).listen({
				hostname: "127.0.0.1",
				port: 0,
			});

			try {
				expect(() =>
					module.route("GET", "/late", () => ok("late")),
				).toThrow(LATE);
			} finally {
				await server.stop(true);
			}
		});

		it("should throw when a used child module declares after compile()", () => {
			const child = new Module().route("GET", "/a", () => ok("a"));

			new Cudenix(new Module({ prefix: "/v1" }).use(child)).compile();

			expect(() => child.route("GET", "/b", () => ok("b"))).toThrow(LATE);
			expect(() => child.middleware((_context, next) => next())).toThrow(
				LATE,
			);
		});

		it("should keep a module open when compile() throws", () => {
			const module = new Module().use(foreignGroup());

			expect(() => new Cudenix(module).compile()).toThrow(GROUP_ERROR);
			expect(() =>
				module.route("GET", "/b", () => ok("b")),
			).not.toThrow();
		});

		it("should serve a compiled module reused in another app without additions", async () => {
			const child = new Module().route("GET", "/a", () => ok("a"));
			const module = new Module().use(child).route("GET", "/b", ok("b"));
			const first = new Cudenix(module).compile();
			const second = new Cudenix(
				new Module({ prefix: "/v2" }).use(module),
			);

			for (const [app, path, body] of [
				[first, "/a", "a"],
				[first, "/b", "b"],
				[second, "/v2/a", "a"],
				[second, "/v2/b", "b"],
			] as const) {
				const result = await app.fetch(request(path));

				expect(await result.text()).toBe(body);
			}
		});
	});

	describe("compile", () => {
		it("should return the same instance and compile only once", async () => {
			const app = new Cudenix(new Module().route("GET", "/a", ok("v1")));

			expect(app.compile()).toBe(app);
			expect(app.compile()).toBe(app);

			const result = await app.fetch(request("/a"));

			expect(await result.text()).toBe("v1");
		});

		it("should leave the app uncompiled when compile throws, and throw the same again", () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", ok("v1")).use(foreignGroup()),
			);

			expect(() => app.compile()).toThrow(GROUP_ERROR);

			const state = appState(app);

			expect(state.methods).toEqual({});
			expect(state.routes).toEqual({});
			expect(state.serverMethods).toEqual({});
			expect(state.serve).toBeUndefined();
			expect(() => app.compile()).toThrow(GROUP_ERROR);
			expect(() => app.fetch(request("/a"))).toThrow(GROUP_ERROR);
		});
	});

	describe("fetch", () => {
		it("should compile lazily on the first fetch", async () => {
			const app = new Cudenix(new Module().route("GET", "/a", ok("v1")));

			expect(appState(app).methods).toEqual({});

			const result = await app.fetch(request("/a"));

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
			expect(appState(app).methods.GET).toBeDefined();
			expect(appState(app).module).toBeUndefined();
		});

		it("should answer 405 for a method without a table and 404 for an unknown path once compiled", async () => {
			const app = new Cudenix(new Module().route("GET", "/a", ok("v1")));

			const method = await app.fetch(request("/a", { method: "POST" }));
			const path = await app.fetch(request("/b"));

			expect(method.status).toBe(405);
			expect(method.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			expect(path.status).toBe(404);
		});

		it("should answer each in-memory 404 with a fresh response", async () => {
			const app = new Cudenix(new Module().route("GET", "/a", ok("v1")));

			const first = await app.fetch(request("/b"));
			const second = await app.fetch(request("/b", { method: "PATCH" }));

			first.headers.set("x-leak", "1");

			expect(second.status).toBe(404);
			expect(first).not.toBe(second);
			expect(second.headers.get("x-leak")).toBeNull();
		});

		it("should throw the route syntax errors from the lazy compile of the first fetch", () => {
			for (const [path, message] of [
				["/files/*", 'route path "/files/*" uses "*"'],
				[
					String.raw`/a\b`,
					String.raw`route path "/a\b" cannot contain a backslash`,
				],
				["/x/:id.json", 'has an invalid param name "id.json"'],
			] as const) {
				const app = new Cudenix(
					new Module().route("GET", path as "/x", ok("v1")),
				);

				expect(() => app.fetch(request("/x"))).toThrow(message);
			}
		});

		it("should rethrow a configuration error from the lazy compile on every fetch, without the guard", () => {
			const consoleError = spyOn(console, "error").mockReturnValue(
				undefined,
			);

			try {
				const app = new Cudenix(foreignGroup());

				expect(() => app.fetch(request("/admin/x"))).toThrow(
					GROUP_ERROR,
				);
				expect(() => app.fetch(request("/admin/x"))).toThrow(
					GROUP_ERROR,
				);
				expect(consoleError).not.toHaveBeenCalled();
			} finally {
				consoleError.mockRestore();
			}
		});

		it("should answer a configuration error from the lazy compile with an empty 500 when a server hands the request", async () => {
			const consoleError = spyOn(console, "error").mockReturnValue(
				undefined,
			);
			const unix = socketPath();
			const app = new Cudenix(foreignGroup());
			const server = Bun.serve({
				development: true,
				fetch: app.fetch,
				unix,
			});

			try {
				for (let i = 0; i < 2; i++) {
					const result = await fetch("http://localhost/admin/x", {
						unix,
					});

					expect(result.status).toBe(500);
					expect(result.headers.get("content-type")).toBeNull();
					expect(await result.text()).toBe("");
				}

				expect(consoleError).toHaveBeenCalledTimes(2);
				expect(String(consoleError.mock.calls[0]![0])).toContain(
					GROUP_ERROR,
				);
				expect(() => app.fetch(request("/admin/x"))).toThrow(
					GROUP_ERROR,
				);
			} finally {
				consoleError.mockRestore();

				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should work detached from the instance", async () => {
			const { fetch } = new Cudenix(
				new Module().route("GET", "/a", ok("v1")),
			);

			const result = await fetch(request("/a"));

			expect(await result.text()).toBe("v1");
		});

		it("should hand the server it receives to the context", async () => {
			const { module, seen } = serverProbe();
			const app = new Cudenix(module);

			await app.fetch(request("/a"));
			await app.fetch(request("/a"), FAKE_SERVER);

			expect(seen).toEqual([undefined, FAKE_SERVER]);
		});

		it("should fall back to the listening server, also when detached", async () => {
			const { module, seen } = serverProbe();
			const app = new Cudenix(module);
			const { fetch } = app;
			const server = app.listen({ hostname: "127.0.0.1", port: 0 });

			try {
				await app.fetch(request("/a"));
				await fetch(request("/a"));

				expect(seen).toHaveLength(2);
				expect(seen[0]).toBe(server);
				expect(seen[1]).toBe(server);
			} finally {
				await server.stop(true);
			}
		});

		it("should serve as the fetch of Bun.serve with the server Bun passes", async () => {
			const { module, seen } = serverProbe();
			const app = new Cudenix(module);

			using server = Bun.serve({
				fetch: app.fetch,
				hostname: "127.0.0.1",
				port: 0,
			});

			const result = await fetch(`http://127.0.0.1:${server.port}/a`);

			expect(await result.text()).toBe("v1");
			expect(seen).toHaveLength(1);
			expect(seen[0]).toBe(server);
			expect(app.server).toBeUndefined();
		});
	});

	describe("listen", () => {
		it("should compile before serving", async () => {
			const app = new Cudenix(new Module().route("GET", "/a", ok("v1")));
			const server = app.listen({ hostname: "127.0.0.1", port: 0 });

			try {
				const result = await fetch(`http://127.0.0.1:${server.port}/a`);

				expect(await result.text()).toBe("v1");
				expect(app.server).toBe(server);
			} finally {
				await server.stop(true);
			}
		});

		it("should default development to false", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", ok("v1")),
			);

			expect(server.app.server!.development).toBe(false);
		});

		it("should let options override a serve default", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", ok("v1")),
				{
					listen: {
						development: true,
						hostname: "127.0.0.1",
						port: 0,
					},
				},
			);

			expect(server.app.server!.development).toBe(true);
		});

		it("should leave no process listener behind", async () => {
			const before = process.listenerCount("beforeExit");

			await using server = serveApp(
				new Module().route("GET", "/a", ok("v1")),
			);

			expect(server.app.server).toBeDefined();
			expect(process.listenerCount("beforeExit")).toBe(before);
		});
	});

	describe("pipeline", () => {
		it("should thread a validated slot through a middleware, store, and handler in order", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => next())
					.validator({
						request: {
							query: schema<{ v: string }>({
								map: () => ({ v: "parsed" }),
							}),
						},
					})
					.store((context) => ({
						derived: `${context.request.query.v}:enriched`,
					}))
					.route("GET", "/a", (context) => ok(context.store.derived)),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("parsed:enriched");
		});
	});
});
