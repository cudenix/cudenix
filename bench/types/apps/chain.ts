import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { client } from "@/ecosystem/client/client";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

const schema = <Output>(): StandardSchemaV1<Output, Output> => ({
	"~standard": {
		validate: (value) => ({ value: value as Output }),
		vendor: "chain",
		version: 1,
	},
});

const guard0 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-0")
		? fail("guard0" as const, { status: 401 })
		: next(),
);
const guard1 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-1")
		? fail("guard1" as const, { status: 401 })
		: next(),
);
const guard2 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-2")
		? fail("guard2" as const, { status: 401 })
		: next(),
);
const guard3 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-3")
		? fail("guard3" as const, { status: 401 })
		: next(),
);
const guard4 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-4")
		? fail("guard4" as const, { status: 401 })
		: next(),
);
const guard5 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-5")
		? fail("guard5" as const, { status: 401 })
		: next(),
);
const guard6 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-6")
		? fail("guard6" as const, { status: 401 })
		: next(),
);
const guard7 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-7")
		? fail("guard7" as const, { status: 401 })
		: next(),
);
const guard8 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-8")
		? fail("guard8" as const, { status: 401 })
		: next(),
);
const guard9 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-9")
		? fail("guard9" as const, { status: 401 })
		: next(),
);
const guard10 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-10")
		? fail("guard10" as const, { status: 401 })
		: next(),
);
const guard11 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-11")
		? fail("guard11" as const, { status: 401 })
		: next(),
);
const guard12 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-12")
		? fail("guard12" as const, { status: 401 })
		: next(),
);
const guard13 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-13")
		? fail("guard13" as const, { status: 401 })
		: next(),
);
const guard14 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-14")
		? fail("guard14" as const, { status: 401 })
		: next(),
);
const guard15 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-15")
		? fail("guard15" as const, { status: 401 })
		: next(),
);
const guard16 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-16")
		? fail("guard16" as const, { status: 401 })
		: next(),
);
const guard17 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-17")
		? fail("guard17" as const, { status: 401 })
		: next(),
);
const guard18 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-18")
		? fail("guard18" as const, { status: 401 })
		: next(),
);
const guard19 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-19")
		? fail("guard19" as const, { status: 401 })
		: next(),
);
const guard20 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-20")
		? fail("guard20" as const, { status: 401 })
		: next(),
);
const guard21 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-21")
		? fail("guard21" as const, { status: 401 })
		: next(),
);
const guard22 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-22")
		? fail("guard22" as const, { status: 401 })
		: next(),
);
const guard23 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-23")
		? fail("guard23" as const, { status: 401 })
		: next(),
);
const guard24 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-24")
		? fail("guard24" as const, { status: 401 })
		: next(),
);
const guard25 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-25")
		? fail("guard25" as const, { status: 401 })
		: next(),
);
const guard26 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-26")
		? fail("guard26" as const, { status: 401 })
		: next(),
);
const guard27 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-27")
		? fail("guard27" as const, { status: 401 })
		: next(),
);
const guard28 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-28")
		? fail("guard28" as const, { status: 401 })
		: next(),
);
const guard29 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-29")
		? fail("guard29" as const, { status: 401 })
		: next(),
);
const guard30 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-30")
		? fail("guard30" as const, { status: 401 })
		: next(),
);
const guard31 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-31")
		? fail("guard31" as const, { status: 401 })
		: next(),
);
const guard32 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-32")
		? fail("guard32" as const, { status: 401 })
		: next(),
);
const guard33 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-33")
		? fail("guard33" as const, { status: 401 })
		: next(),
);
const guard34 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-34")
		? fail("guard34" as const, { status: 401 })
		: next(),
);
const guard35 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-35")
		? fail("guard35" as const, { status: 401 })
		: next(),
);
const guard36 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-36")
		? fail("guard36" as const, { status: 401 })
		: next(),
);
const guard37 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-37")
		? fail("guard37" as const, { status: 401 })
		: next(),
);
const guard38 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-38")
		? fail("guard38" as const, { status: 401 })
		: next(),
);
const guard39 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-39")
		? fail("guard39" as const, { status: 401 })
		: next(),
);
const guard40 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-40")
		? fail("guard40" as const, { status: 401 })
		: next(),
);
const guard41 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-41")
		? fail("guard41" as const, { status: 401 })
		: next(),
);
const guard42 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-42")
		? fail("guard42" as const, { status: 401 })
		: next(),
);
const guard43 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-43")
		? fail("guard43" as const, { status: 401 })
		: next(),
);
const guard44 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-44")
		? fail("guard44" as const, { status: 401 })
		: next(),
);
const guard45 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-45")
		? fail("guard45" as const, { status: 401 })
		: next(),
);
const guard46 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-46")
		? fail("guard46" as const, { status: 401 })
		: next(),
);
const guard47 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-47")
		? fail("guard47" as const, { status: 401 })
		: next(),
);
const guard48 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-48")
		? fail("guard48" as const, { status: 401 })
		: next(),
);
const guard49 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-49")
		? fail("guard49" as const, { status: 401 })
		: next(),
);
const guard50 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-50")
		? fail("guard50" as const, { status: 401 })
		: next(),
);
const guard51 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-51")
		? fail("guard51" as const, { status: 401 })
		: next(),
);
const guard52 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-52")
		? fail("guard52" as const, { status: 401 })
		: next(),
);
const guard53 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-53")
		? fail("guard53" as const, { status: 401 })
		: next(),
);
const guard54 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-54")
		? fail("guard54" as const, { status: 401 })
		: next(),
);
const guard55 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-55")
		? fail("guard55" as const, { status: 401 })
		: next(),
);
const guard56 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-56")
		? fail("guard56" as const, { status: 401 })
		: next(),
);
const guard57 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-57")
		? fail("guard57" as const, { status: 401 })
		: next(),
);
const guard58 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-58")
		? fail("guard58" as const, { status: 401 })
		: next(),
);
const guard59 = new Module().middleware(({ request }, next) =>
	request.raw.headers.has("x-guard-59")
		? fail("guard59" as const, { status: 401 })
		: next(),
);

export const root = new Module({ prefix: "/api" })
	.store(() => ({ s0: 0 }))
	.store(() => ({ s1: 1 }))
	.store(() => ({ s2: 2 }))
	.store(() => ({ s3: 3 }))
	.store(() => ({ s4: 4 }))
	.store(() => ({ s5: 5 }))
	.store(() => ({ s6: 6 }))
	.store(() => ({ s7: 7 }))
	.store(() => ({ s8: 8 }))
	.store(() => ({ s9: 9 }))
	.store(() => ({ s10: 10 }))
	.store(() => ({ s11: 11 }))
	.store(() => ({ s12: 12 }))
	.store(() => ({ s13: 13 }))
	.store(() => ({ s14: 14 }))
	.store(() => ({ s15: 15 }))
	.store(() => ({ s16: 16 }))
	.store(() => ({ s17: 17 }))
	.store(() => ({ s18: 18 }))
	.store(() => ({ s19: 19 }))
	.store(() => ({ s20: 20 }))
	.store(() => ({ s21: 21 }))
	.store(() => ({ s22: 22 }))
	.store(() => ({ s23: 23 }))
	.store(() => ({ s24: 24 }))
	.store(() => ({ s25: 25 }))
	.store(() => ({ s26: 26 }))
	.store(() => ({ s27: 27 }))
	.store(() => ({ s28: 28 }))
	.store(() => ({ s29: 29 }))
	.store(() => ({ s30: 30 }))
	.store(() => ({ s31: 31 }))
	.store(() => ({ s32: 32 }))
	.store(() => ({ s33: 33 }))
	.store(() => ({ s34: 34 }))
	.store(() => ({ s35: 35 }))
	.store(() => ({ s36: 36 }))
	.store(() => ({ s37: 37 }))
	.store(() => ({ s38: 38 }))
	.store(() => ({ s39: 39 }))
	.use(guard0)
	.use(guard1)
	.use(guard2)
	.use(guard3)
	.use(guard4)
	.use(guard5)
	.use(guard6)
	.use(guard7)
	.use(guard8)
	.use(guard9)
	.use(guard10)
	.use(guard11)
	.use(guard12)
	.use(guard13)
	.use(guard14)
	.use(guard15)
	.use(guard16)
	.use(guard17)
	.use(guard18)
	.use(guard19)
	.use(guard20)
	.use(guard21)
	.use(guard22)
	.use(guard23)
	.use(guard24)
	.use(guard25)
	.use(guard26)
	.use(guard27)
	.use(guard28)
	.use(guard29)
	.use(guard30)
	.use(guard31)
	.use(guard32)
	.use(guard33)
	.use(guard34)
	.use(guard35)
	.use(guard36)
	.use(guard37)
	.use(guard38)
	.use(guard39)
	.use(guard40)
	.use(guard41)
	.use(guard42)
	.use(guard43)
	.use(guard44)
	.use(guard45)
	.use(guard46)
	.use(guard47)
	.use(guard48)
	.use(guard49)
	.use(guard50)
	.use(guard51)
	.use(guard52)
	.use(guard53)
	.use(guard54)
	.use(guard55)
	.use(guard56)
	.use(guard57)
	.use(guard58)
	.use(guard59)
	.route("GET", "/stores", ({ store }) =>
		ok({ first: store.s0, last: store.s39 }),
	)
	.route("GET", "/r0/:id", ({ request }) =>
		ok({ id: request.params.id, n: 0 as const }),
	)
	.route("POST", "/r1", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v1: number }>() } },
	})
	.route(
		"PATCH",
		"/r2/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r3/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r4/:id", ({ request }) =>
		ok({ id: request.params.id, n: 4 as const }),
	)
	.route("POST", "/r5", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v5: number }>() } },
	})
	.route(
		"PATCH",
		"/r6/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r7/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r8/:id", ({ request }) =>
		ok({ id: request.params.id, n: 8 as const }),
	)
	.route("POST", "/r9", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v9: number }>() } },
	})
	.route(
		"PATCH",
		"/r10/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r11/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r12/:id", ({ request }) =>
		ok({ id: request.params.id, n: 12 as const }),
	)
	.route("POST", "/r13", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v13: number }>() } },
	})
	.route(
		"PATCH",
		"/r14/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r15/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r16/:id", ({ request }) =>
		ok({ id: request.params.id, n: 16 as const }),
	)
	.route("POST", "/r17", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v17: number }>() } },
	})
	.route(
		"PATCH",
		"/r18/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r19/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r20/:id", ({ request }) =>
		ok({ id: request.params.id, n: 20 as const }),
	)
	.route("POST", "/r21", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v21: number }>() } },
	})
	.route(
		"PATCH",
		"/r22/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r23/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r24/:id", ({ request }) =>
		ok({ id: request.params.id, n: 24 as const }),
	)
	.route("POST", "/r25", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v25: number }>() } },
	})
	.route(
		"PATCH",
		"/r26/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r27/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r28/:id", ({ request }) =>
		ok({ id: request.params.id, n: 28 as const }),
	)
	.route("POST", "/r29", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v29: number }>() } },
	})
	.route(
		"PATCH",
		"/r30/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r31/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r32/:id", ({ request }) =>
		ok({ id: request.params.id, n: 32 as const }),
	)
	.route("POST", "/r33", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v33: number }>() } },
	})
	.route(
		"PATCH",
		"/r34/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r35/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r36/:id", ({ request }) =>
		ok({ id: request.params.id, n: 36 as const }),
	)
	.route("POST", "/r37", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v37: number }>() } },
	})
	.route(
		"PATCH",
		"/r38/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r39/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r40/:id", ({ request }) =>
		ok({ id: request.params.id, n: 40 as const }),
	)
	.route("POST", "/r41", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v41: number }>() } },
	})
	.route(
		"PATCH",
		"/r42/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r43/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r44/:id", ({ request }) =>
		ok({ id: request.params.id, n: 44 as const }),
	)
	.route("POST", "/r45", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v45: number }>() } },
	})
	.route(
		"PATCH",
		"/r46/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r47/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r48/:id", ({ request }) =>
		ok({ id: request.params.id, n: 48 as const }),
	)
	.route("POST", "/r49", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v49: number }>() } },
	})
	.route(
		"PATCH",
		"/r50/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r51/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r52/:id", ({ request }) =>
		ok({ id: request.params.id, n: 52 as const }),
	)
	.route("POST", "/r53", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v53: number }>() } },
	})
	.route(
		"PATCH",
		"/r54/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r55/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r56/:id", ({ request }) =>
		ok({ id: request.params.id, n: 56 as const }),
	)
	.route("POST", "/r57", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v57: number }>() } },
	})
	.route(
		"PATCH",
		"/r58/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r59/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r60/:id", ({ request }) =>
		ok({ id: request.params.id, n: 60 as const }),
	)
	.route("POST", "/r61", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v61: number }>() } },
	})
	.route(
		"PATCH",
		"/r62/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r63/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r64/:id", ({ request }) =>
		ok({ id: request.params.id, n: 64 as const }),
	)
	.route("POST", "/r65", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v65: number }>() } },
	})
	.route(
		"PATCH",
		"/r66/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r67/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r68/:id", ({ request }) =>
		ok({ id: request.params.id, n: 68 as const }),
	)
	.route("POST", "/r69", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v69: number }>() } },
	})
	.route(
		"PATCH",
		"/r70/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r71/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r72/:id", ({ request }) =>
		ok({ id: request.params.id, n: 72 as const }),
	)
	.route("POST", "/r73", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v73: number }>() } },
	})
	.route(
		"PATCH",
		"/r74/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r75/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r76/:id", ({ request }) =>
		ok({ id: request.params.id, n: 76 as const }),
	)
	.route("POST", "/r77", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v77: number }>() } },
	})
	.route(
		"PATCH",
		"/r78/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r79/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r80/:id", ({ request }) =>
		ok({ id: request.params.id, n: 80 as const }),
	)
	.route("POST", "/r81", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v81: number }>() } },
	})
	.route(
		"PATCH",
		"/r82/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r83/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r84/:id", ({ request }) =>
		ok({ id: request.params.id, n: 84 as const }),
	)
	.route("POST", "/r85", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v85: number }>() } },
	})
	.route(
		"PATCH",
		"/r86/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r87/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r88/:id", ({ request }) =>
		ok({ id: request.params.id, n: 88 as const }),
	)
	.route("POST", "/r89", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v89: number }>() } },
	})
	.route(
		"PATCH",
		"/r90/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r91/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r92/:id", ({ request }) =>
		ok({ id: request.params.id, n: 92 as const }),
	)
	.route("POST", "/r93", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v93: number }>() } },
	})
	.route(
		"PATCH",
		"/r94/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r95/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	)
	.route("GET", "/r96/:id", ({ request }) =>
		ok({ id: request.params.id, n: 96 as const }),
	)
	.route("POST", "/r97", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: schema<{ v97: number }>() } },
	})
	.route(
		"PATCH",
		"/r98/:id/...rest",
		({ request }) => ok(request.params.rest),
		{ validator: { request: { query: schema<{ q?: string }>() } } },
	)
	.route("DELETE", "/r99/:id", ({ request }) =>
		request.params.id === ""
			? fail("missing" as const, { status: 404 })
			: ok(undefined, { status: 204 }),
	);

const api = client(new Cudenix(root));

export const calls = async () => ({
	first: await api.api.r0[":id"].get({ params: { id: "1" } }),
	last: await api.api.r99[":id"].delete({ params: { id: "1" } }),
	patch: await api.api.r2[":id"]["...rest"].patch({
		params: { id: "1", rest: ["a", "b"] },
		query: { q: "x" },
	}),
	post: await api.api.r1.post({ body: { v1: 1 } }),
	stores: await api.api.stores.get(),
});

export interface Usages {
	calls: Awaited<ReturnType<typeof calls>>;
}
