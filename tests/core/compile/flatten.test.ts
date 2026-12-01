import { describe, expect, it } from "bun:test";

import { type EndpointChain, flatten } from "@/core/compile/flatten";
import { Cudenix } from "@/core/cudenix";
import { Module, type ModuleState } from "@/core/module";
import { ok } from "@/core/reply";

import { fetchText } from "../../helpers/fetch-text";
import { appState, serveApp, type ServedApp } from "../../helpers/serve-app";

const statusOf = async (
	server: ServedApp,
	path: `/${string}`,
): Promise<number> => {
	const result = await server.fetch(path);

	return result.status;
};

const linkOf = (module: unknown): EndpointChain[number] =>
	(module as ModuleState).chain[0] as EndpointChain[number];

describe("core/compile/flatten", () => {
	describe("links", () => {
		it("should run a link shared by several used modules once per request", async () => {
			const calls: string[] = [];
			const auth = new Module().middleware(async (context, next) => {
				calls.push(context.route);

				return next();
			});

			await using server = serveApp(
				new Module()
					.use(new Module().use(auth).route("GET", "/a", ok("a")))
					.use(new Module().use(auth).route("GET", "/b", ok("b")))
					.use(new Module().use(auth).route("GET", "/c", ok("c"))),
			);

			for (const path of ["/a", "/b", "/c"] as const) {
				expect(await fetchText(server, path)).toBe(path.slice(1));
			}

			expect(calls).toEqual(["/a", "/b", "/c"]);
		});

		it("should serve the routes of one module used in two groups", async () => {
			const routes = new Module().route("GET", "/x", (context) =>
				ok(context.route),
			);

			await using server = serveApp(
				new Module()
					.group((group) => group.use(routes), { prefix: "/one" })
					.group((group) => group.use(routes), { prefix: "/two" }),
			);

			expect(await fetchText(server, "/one/x")).toBe("/one/x");
			expect(await fetchText(server, "/two/x")).toBe("/two/x");
		});

		it("should keep the prefix of a used module out of what the parent declares after it", async () => {
			await using server = serveApp(
				new Module()
					.use(
						new Module({ prefix: "/a" }).route(
							"GET",
							"/x",
							ok("a"),
						),
					)
					.use(
						new Module({ prefix: "/b" }).route(
							"GET",
							"/x",
							ok("b"),
						),
					)
					.route("GET", "/health", ok("health")),
			);

			expect(await fetchText(server, "/a/x")).toBe("a");
			expect(await fetchText(server, "/b/x")).toBe("b");
			expect(await fetchText(server, "/health")).toBe("health");
			expect(await statusOf(server, "/a/b/x")).toBe(404);
			expect(await statusOf(server, "/a/b/health")).toBe(404);
		});

		it("should cut the links a used module with routes adds from the chain of what follows, and keep those of one without routes", () => {
			const guardLink = new Module().middleware((_, next) => next());
			const storeLink = new Module().store(() => ({ a: 1 }));
			const declared = flatten(
				new Module()
					.use(guardLink)
					.use(
						new Module().use(storeLink).route("GET", "/a", ok("a")),
					)
					.route("GET", "/b", ok("b")),
				[],
			);
			const guardState = linkOf(guardLink);
			const storeState = linkOf(storeLink);

			expect(declared.map(({ path }) => path)).toEqual(["/a", "/b"]);
			expect(declared[0]!.chain).toHaveLength(2);
			expect(declared[0]!.chain[0]).toBe(guardState);
			expect(declared[0]!.chain[1]).toBe(storeState);
			expect(declared[1]!.chain).toHaveLength(1);
			expect(declared[1]!.chain[0]).toBe(guardState);
		});

		it("should collect every module it walks, groups included", () => {
			const child = new Module().route("GET", "/b", ok("b"));
			const root = new Module()
				.use(child)
				.group((group) => group.route("GET", "/c", ok("c")), {
					prefix: "/g",
				});
			const modules: ModuleState[] = [];

			flatten(root, modules);

			expect(modules).toHaveLength(3);
			expect(modules[0]).toBe(root as unknown as ModuleState);
			expect(modules[1]).toBe(child as unknown as ModuleState);
			expect(modules[2]!.prefix).toBe("/g");
		});

		it("should throw when a group callback returns another module", () => {
			const foreign = new Module().route("GET", "/x", ok("x"));
			const app = new Cudenix(
				new Module().group(() => foreign, { prefix: "/admin" }),
			);

			expect(() => app.compile()).toThrow(
				'group "/admin" callback must return the module it receives',
			);
		});
	});

	describe("paths", () => {
		it("should join module, group and route paths once, collapsing repeated slashes", () => {
			const declared = flatten(
				new Module({ prefix: "/v1/" })
					.route("GET", "/", ok("root"))
					.route("GET", "//a//b/", ok("ab"))
					.use(
						new Module({ prefix: "//users//" }).route(
							"GET",
							"/me",
							ok("me"),
						),
					)
					.group((group) => group.route("GET", "/x", ok("x")), {
						prefix: "/admin/",
					}),
				[],
			);

			expect(declared.map(({ path }) => path)).toEqual([
				"/v1",
				"/v1/a/b/",
				"/v1/users/me",
				"/v1/admin/x",
			]);
		});

		it("should expose the normalized path as context.route", async () => {
			await using server = serveApp(
				new Module({ prefix: "/v1/" })
					.route("GET", "//a", (context) => ok(context.route))
					.group(
						(group) =>
							group.route("GET", "/:id/", (context) =>
								ok(context.route),
							),
						{ prefix: "/users//" },
					),
			);

			expect(await fetchText(server, "/v1/a")).toBe("/v1/a");
			expect(await fetchText(server, "/v1/users/7/")).toBe(
				"/v1/users/:id/",
			);
		});

		it("should keep a route under a prefix with a trailing slash in Bun's table", async () => {
			await using server = serveApp(
				new Module({ prefix: "/v1/" }).route("GET", "/a", () =>
					ok("a"),
				),
			);

			expect(appState(server.app).routes["/v1/a"]).toBeDefined();
			expect(await fetchText(server, "/v1/a")).toBe("a");
			expect(server.fallbackCalls()).toBe(0);
			expect(await statusOf(server, "/v1//a")).toBe(404);
		});

		it("should throw for a backslash in a route or in a prefix", () => {
			for (const [module, path] of [
				[
					new Module().route(
						"GET",
						String.raw`/a\b` as "/a",
						ok("v1"),
					),
					String.raw`/a\b`,
				],
				[
					new Module({ prefix: "/v1\\" as "/v1" }).route(
						"GET",
						"/a",
						ok("v1"),
					),
					String.raw`/v1\/a`,
				],
				[
					new Module().group(
						(group) => group.route("GET", "/a", ok("v1")),
						{ prefix: String.raw`/g\h` as "/g" },
					),
					String.raw`/g\h/a`,
				],
			] as const) {
				expect(() => new Cudenix(module).compile()).toThrow(
					`route path "${path}" cannot contain a backslash`,
				);
			}
		});
	});
});
