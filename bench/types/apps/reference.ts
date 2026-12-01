import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

const schema = <Output, Input = Output>(): StandardSchemaV1<Input, Output> => ({
	"~standard": {
		validate: (value) => ({ value: value as Output }),
		vendor: "reference",
		version: 1,
	},
});

const auth = new Module()
	.validator({ request: { headers: schema<{ authorization: string }>() } })
	.middleware(async (_context, next) => {
		try {
			return await next();
		} catch {
			return fail("internal" as const, { status: 500 });
		}
	})
	.store(({ request }) =>
		request.headers.authorization === "secret"
			? { user: { id: "u1", role: "admin" as const } }
			: fail("unauthorized" as const, { status: 401 }),
	);

const users = new Module({ prefix: "/users" })
	.use(auth)
	.route("GET", "/", ({ store }) => ok([{ id: store.user.id, name: "a" }]), {
		validator: {
			request: {
				query: schema<
					{ limit?: number; tags?: string[] },
					{ limit?: string; tags?: string[] }
				>(),
			},
		},
	})
	.route("GET", "/:id", ({ request }) =>
		request.params.id === "0"
			? fail("missing" as const, { status: 404 })
			: ok({ id: request.params.id, name: "a" }),
	)
	.route("POST", "/", ({ request }) => ok(request.body, { status: 201 }), {
		validator: {
			request: { body: schema<{ age: number; name: string }>() },
		},
	})
	.route(
		"PATCH",
		"/:id",
		({ request }) => ok({ ...request.body, id: request.params.id }),
		{
			validator: {
				request: {
					body: schema<{ name?: string }>(),
					query: schema<{ dry?: boolean }, { dry?: string }>(),
				},
			},
		},
	)
	.route("DELETE", "/:id", () => ok(undefined, { status: 204 }))
	.group(
		(posts) =>
			posts
				.route("GET", "/", ({ request, store }) =>
					ok([{ author: store.user.id, user: request.params.id }]),
				)
				.route("GET", "/:postId", ({ request }) =>
					ok({
						post: request.params.postId,
						user: request.params.id,
					}),
				)
				.route("GET", "/files/...path", ({ request }) =>
					ok(request.params.path),
				),
		{ prefix: "/:id/posts" },
	);

const health = new Module()
	.route("GET", "/health", ok({ status: "up" as const }))
	.route("GET", "/optional/:a?", ({ request }) => ok(request.params.a))
	.route("QUERY", "/search", () => ok("found"));

export const root = new Module()
	.group((module) => module.use(users))
	.use(health);

export const app = new Cudenix(root);

export const probes = new Module({ prefix: "/probe" })
	.use(auth)
	.store(() => ({ tenant: "t1" as const, user: { flags: [1, 2] as const } }))
	.validator({ request: { cookies: schema<{ session?: string }>() } })
	.route(
		"POST",
		"/:id/:slot?/...rest",
		({ request, store }) =>
			ok({
				body: request.body,
				cookies: request.cookies,
				headers: request.headers,
				params: request.params,
				query: request.query,
				store,
			}),
		{
			validator: {
				request: {
					body: schema<{
						a: number;
						b?: string;
						c: string | undefined;
					}>(),
					query: schema<{ page: number }, { page: string }>(),
				},
			},
		},
	)
	.route(
		"GET",
		"/static",
		ok({ value: [1, 2, 3] as const }, { status: 201 }),
	);

export const extras = new Module({ prefix: "/extras" })
	.middleware(({ request }, next) =>
		request.raw.method === "TRACE"
			? fail("blocked" as const, { status: 405 })
			: next(),
	)
	.middleware((_context, next) => next())
	.middleware(async ({ request }, next) => {
		if (request.raw.headers.get("x-key") === null) {
			return fail("no key" as const, { status: 403 });
		}

		return next();
	})
	.validator({ request: { headers: schema<{ "x-tenant": string }>() } })
	.store(async ({ request }) => ({
		startedAt: 0,
		tenant: request.headers["x-tenant"],
	}))
	.route(
		"GET",
		"/same-slot",
		({ request, store }) => ok({ headers: request.headers, store }),
		{
			validator: {
				request: { headers: schema<{ "x-trace"?: string }>() },
			},
		},
	)
	.route("GET", "/cookie", ({ request }) => ok(request.cookies), {
		validator: { request: { cookies: schema<{ session: string }>() } },
	})
	.route("GET", "/static", ok({ value: [1, 2, 3] as const }, { status: 201 }))
	.route(
		"POST",
		"/upload",
		({ request }) =>
			ok({ note: request.body.note, size: request.body.file.size }),
		{
			validator: {
				request: { body: schema<{ file: File; note?: string }>() },
			},
		},
	);

export interface Usages {
	extrasRoutes: NonNullable<(typeof extras)["~routes"]>;
	probeRoutes: NonNullable<(typeof probes)["~routes"]>;
	routes: NonNullable<(typeof root)["~routes"]>;
}
