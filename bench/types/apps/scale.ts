import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

const schema = <Output>(): StandardSchemaV1<Output, Output> => ({
	"~standard": {
		validate: (value) => ({ value: value as Output }),
		vendor: "scale",
		version: 1,
	},
});

const m0 = new Module({ prefix: "/r0" })
	.store(() => ({ s0: 0 as const }))
	.middleware((_context, next) =>
		Math.random() > 0.5 ? fail("m0" as const, { status: 400 }) : next(),
	)
	.route("GET", "/a0/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s0 }),
	)
	.route("POST", "/a1", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n1: number }>() } },
	})
	.route(
		"PATCH",
		"/a2/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("GET", "/a3/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s0 }),
	)
	.route("POST", "/a4", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n4: number }>() } },
	})
	.route(
		"PATCH",
		"/a5/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	);

const m1 = new Module({ prefix: "/r1" })
	.store(() => ({ s1: 1 as const }))
	.middleware((_context, next) =>
		Math.random() > 0.5 ? fail("m1" as const, { status: 401 }) : next(),
	)
	.route("GET", "/a0/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s1 }),
	)
	.route("POST", "/a1", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n1: number }>() } },
	})
	.route(
		"PATCH",
		"/a2/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("GET", "/a3/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s1 }),
	)
	.route("POST", "/a4", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n4: number }>() } },
	})
	.route(
		"PATCH",
		"/a5/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	);

const m2 = new Module({ prefix: "/r2" })
	.store(() => ({ s2: 2 as const }))
	.middleware((_context, next) =>
		Math.random() > 0.5 ? fail("m2" as const, { status: 402 }) : next(),
	)
	.route("GET", "/a0/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s2 }),
	)
	.route("POST", "/a1", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n1: number }>() } },
	})
	.route(
		"PATCH",
		"/a2/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("GET", "/a3/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s2 }),
	)
	.route("POST", "/a4", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n4: number }>() } },
	})
	.route(
		"PATCH",
		"/a5/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	);

const m3 = new Module({ prefix: "/r3" })
	.store(() => ({ s3: 3 as const }))
	.middleware((_context, next) =>
		Math.random() > 0.5 ? fail("m3" as const, { status: 403 }) : next(),
	)
	.route("GET", "/a0/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s3 }),
	)
	.route("POST", "/a1", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n1: number }>() } },
	})
	.route(
		"PATCH",
		"/a2/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("GET", "/a3/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s3 }),
	)
	.route("POST", "/a4", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n4: number }>() } },
	})
	.route(
		"PATCH",
		"/a5/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	);

const m4 = new Module({ prefix: "/r4" })
	.store(() => ({ s4: 4 as const }))
	.middleware((_context, next) =>
		Math.random() > 0.5 ? fail("m4" as const, { status: 404 }) : next(),
	)
	.route("GET", "/a0/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s4 }),
	)
	.route("POST", "/a1", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n1: number }>() } },
	})
	.route(
		"PATCH",
		"/a2/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("GET", "/a3/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s4 }),
	)
	.route("POST", "/a4", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n4: number }>() } },
	})
	.route(
		"PATCH",
		"/a5/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	);

const m5 = new Module({ prefix: "/r5" })
	.store(() => ({ s5: 5 as const }))
	.middleware((_context, next) =>
		Math.random() > 0.5 ? fail("m5" as const, { status: 405 }) : next(),
	)
	.route("GET", "/a0/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s5 }),
	)
	.route("POST", "/a1", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n1: number }>() } },
	})
	.route(
		"PATCH",
		"/a2/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("GET", "/a3/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s5 }),
	)
	.route("POST", "/a4", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n4: number }>() } },
	})
	.route(
		"PATCH",
		"/a5/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	);

const m6 = new Module({ prefix: "/r6" })
	.store(() => ({ s6: 6 as const }))
	.middleware((_context, next) =>
		Math.random() > 0.5 ? fail("m6" as const, { status: 406 }) : next(),
	)
	.route("GET", "/a0/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s6 }),
	)
	.route("POST", "/a1", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n1: number }>() } },
	})
	.route(
		"PATCH",
		"/a2/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("GET", "/a3/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s6 }),
	)
	.route("POST", "/a4", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n4: number }>() } },
	})
	.route(
		"PATCH",
		"/a5/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	);

const m7 = new Module({ prefix: "/r7" })
	.store(() => ({ s7: 7 as const }))
	.middleware((_context, next) =>
		Math.random() > 0.5 ? fail("m7" as const, { status: 407 }) : next(),
	)
	.route("GET", "/a0/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s7 }),
	)
	.route("POST", "/a1", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n1: number }>() } },
	})
	.route(
		"PATCH",
		"/a2/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("GET", "/a3/:id", ({ request, store }) =>
		ok({ id: request.params.id, s: store.s7 }),
	)
	.route("POST", "/a4", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ n4: number }>() } },
	})
	.route(
		"PATCH",
		"/a5/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	);

export const root = new Module()
	.group((module) => module.use(m0))
	.group((module) => module.use(m1))
	.group((module) => module.use(m2))
	.group((module) => module.use(m3))
	.group((module) => module.use(m4))
	.group((module) => module.use(m5))
	.group((module) => module.use(m6))
	.group((module) => module.use(m7));

export interface Usages {
	routes: NonNullable<(typeof root)["~routes"]>;
}
