import { describe, expectTypeOf, it } from "bun:test";

import { Cudenix, type ListenOptions } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { ok } from "@/core/reply";

const module = new Module().route("GET", "/a", ok("a"));
const app = new Cudenix(module);

const listenWithStaticRoutes = (): void => {
	app.listen({
		port: 0,
		routes: {
			"/file": Bun.file("index.html"),
			"/off": false,
			"/public/*": { dir: "./public" },
			"/text": new Response("text"),
		},
	});
	app.listen({
		port: 0,
		routes: {
			// @ts-expect-error - a handler goes through route()
			"/p/:id": () => new Response("p"),
		},
	});
	app.listen({
		port: 0,
		routes: {
			// @ts-expect-error - a method map goes through route()
			"/p": { GET: () => new Response("p") },
		},
	});
};

describe("core/cudenix types", () => {
	describe("instance", () => {
		it("should carry the module it was built from", () => {
			expectTypeOf(app).toEqualTypeOf<Cudenix<typeof module>>();
			expectTypeOf<NonNullable<(typeof app)["~module"]>>().toEqualTypeOf<
				typeof module
			>();
			expectTypeOf<
				NonNullable<
					NonNullable<(typeof app)["~module"]>["~routes"]
				>["a"]["get"]["method"]
			>().toEqualTypeOf<"GET">();
		});

		it("should expose exactly its public surface", () => {
			expectTypeOf<keyof typeof app>().toEqualTypeOf<
				"~module" | "compile" | "fetch" | "listen" | "server"
			>();

			// @ts-expect-error - plugins are gone
			void app.plugins;

			// @ts-expect-error - memory is gone
			void app.memory;
		});

		it("should keep the internal state out of the prototype", () => {
			expectTypeOf<keyof typeof Cudenix.prototype>().toEqualTypeOf<
				"~module" | "compile" | "fetch" | "listen" | "server"
			>();
		});

		it("should construct and narrow like a class", () => {
			expectTypeOf(Cudenix).constructorParameters.toEqualTypeOf<
				[module: AnyModule]
			>();
			expectTypeOf(Cudenix.prototype).toEqualTypeOf<Cudenix<AnyModule>>();

			const value: unknown = app;

			if (value instanceof Cudenix) {
				expectTypeOf(value).toEqualTypeOf<Cudenix<AnyModule>>();
			}
		});

		it("should return the app from compile and the server from listen", () => {
			expectTypeOf(app.compile()).toEqualTypeOf<typeof app>();
			expectTypeOf<ReturnType<(typeof app)["listen"]>>().toEqualTypeOf<
				Bun.Server<unknown>
			>();
			expectTypeOf(app.server).toEqualTypeOf<
				Bun.Server<unknown> | undefined
			>();
		});

		it("should type fetch as a detached function", () => {
			const { fetch } = app;

			expectTypeOf(fetch).parameters.toEqualTypeOf<
				[request: Request, server?: Bun.Server<unknown> | undefined]
			>();
			expectTypeOf(fetch).returns.toEqualTypeOf<
				Promise<Response> | Response
			>();
		});
	});

	describe("listen options", () => {
		it("should accept a port, a unix socket, and Bun's serve options with routes", () => {
			expectTypeOf({ port: 0 }).toExtend<ListenOptions>();
			expectTypeOf({ unix: "/tmp/app.sock" }).toExtend<ListenOptions>();
			expectTypeOf({
				idleTimeout: 30,
				port: 0,
			}).toExtend<ListenOptions>();
			expectTypeOf({
				idleTimeout: 30,
				unix: "/tmp/app.sock",
			}).toExtend<ListenOptions>();
			expectTypeOf({
				hostname: "127.0.0.1",
				port: 0,
				routes: { "/x": new Response("x") },
				tls: { cert: "", key: "" },
			}).toExtend<ListenOptions>();
		});

		it("should accept only static values as its own routes", () => {
			expectTypeOf(listenWithStaticRoutes).toBeFunction();
		});

		it("should accept the websocket transport options next to a port or a unix socket", () => {
			expectTypeOf({
				port: 0,
				websocket: {
					backpressureLimit: 1024,
					closeOnBackpressureLimit: true,
					idleTimeout: 60,
					maxPayloadLength: 1024,
					perMessageDeflate: true,
					publishToSelf: true,
					sendPings: false,
				},
			}).toExtend<ListenOptions>();
			expectTypeOf({
				unix: "/tmp/app.sock",
				websocket: { maxPayloadLength: 64 },
			}).toExtend<ListenOptions>();
		});

		it("should reject a port with a unix socket, error, fetch, and websocket handlers", () => {
			// @ts-expect-error - a port and a unix socket exclude each other
			const both: ListenOptions = { port: 0, unix: "/tmp/app.sock" };
			// @ts-expect-error - errors go through the core guard
			const error: ListenOptions = { error: () => new Response() };
			// @ts-expect-error - fetch is the app
			const fetch: ListenOptions = { fetch: () => new Response() };
			const message: ListenOptions = {
				// @ts-expect-error - websocket handlers belong to the routes
				websocket: { message: () => undefined },
			};
			const open: ListenOptions = {
				// @ts-expect-error - websocket handlers belong to the routes
				websocket: { open: () => undefined },
			};
			// @ts-expect-error - the unix socket still excludes the port with an idle timeout
			const idle: ListenOptions = {
				idleTimeout: 30,
				port: 0,
				unix: "/tmp/app.sock",
			};
			// @ts-expect-error - the unix socket still excludes the port with websocket options
			const exclusive: ListenOptions = {
				port: 0,
				unix: "/tmp/app.sock",
				websocket: {},
			};

			expectTypeOf([
				both,
				error,
				fetch,
				message,
				open,
				idle,
				exclusive,
			]).toBeArray();
		});

		it("should still see bun-types refuse an idle timeout on a unix socket, which listen casts away", () => {
			// @ts-expect-error - once bun-types accepts it, listen can drop its cast to Bun.Serve.Options
			const unix: Bun.Serve.Options<unknown> = {
				fetch: () => new Response(),
				idleTimeout: 30,
				unix: "/tmp/app.sock",
			};

			expectTypeOf(unix).toBeObject();
		});
	});
});
