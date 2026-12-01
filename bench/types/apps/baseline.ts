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

const root = new Module().group((module) => module.use(users)).use(health);

export const app = new Cudenix(root);
