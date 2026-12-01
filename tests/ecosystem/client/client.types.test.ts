import { describe, expectTypeOf, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { client, routeUrl } from "@/ecosystem/client/client";
import type * as ReplyModule from "@/ecosystem/client/reply";
import type { ClientSocket } from "@/ecosystem/client/socket";
import type * as SseModule from "@/ecosystem/client/sse";
import type { ValidationIssue } from "@/utils/schemas/normalize-issues";

import { schema } from "../../helpers/schema";

type OptionsOf<Call> = Call extends (options: infer Options) => unknown
	? Options
	: never;

type ReplyOf<Call> = Call extends (...args: never) => infer Returned
	? Awaited<Returned>
	: never;

type Success<Call> =
	Extract<ReplyOf<Call>, { success: true }> extends { content: infer Content }
		? Content
		: never;

declare const text: string;

declare const unknownValue: unknown;

declare const anyValue: any;

declare const user: { name: string } | null;

declare const maybeUser: { name: string } | undefined;

declare const flag: boolean;

const boundary = new Module().middleware(async (_context, next) => {
	try {
		return await next();
	} catch {
		return fail("internal" as const, { status: 500 });
	}
});

const users = new Module({ prefix: "/users" })
	.use(boundary)
	.route("GET", "/", () => ok([{ at: new Date(), id: 1 }]))
	.route("GET", "/get", () => ok("leaf and tree" as const))
	.route(
		"GET",
		"/:id",
		({ request }) =>
			request.params.id === "0"
				? fail({ reason: "missing" as const }, { status: 404 })
				: ok({ id: request.params.id, secret: "s" }),
		{
			validator: {
				response: {
					200: schema<
						{ id: string },
						{ id: string; secret: string }
					>(),
				},
			},
		},
	)
	.route("POST", "/", ({ request }) => ok(request.body, { status: 201 }), {
		validator: {
			request: {
				body: schema<{ name: string }>(),
				cookies: schema<{ session: string }>(),
				query: schema<{ dry?: boolean }, { dry?: string }>(),
			},
		},
	})
	.route("GET", "/search", () => ok(["a", 1] as const), {
		validator: { request: { query: schema<{ term?: string }>() } },
	})
	.route("GET", "/optional/:page?", () => ok(new Map<string, number>()))
	.route("HEAD", "/probe", () => ok("ignored"))
	.route("GET", "/text", () => ok(text))
	.route("GET", "/empty", () => ok("" as const))
	.route("GET", "/bytes", () => ok(new Uint8Array(1)))
	.route("GET", "/unknown", () => ok(unknownValue))
	.route("GET", "/raw", () => ok(new Response("x")))
	.route("GET", "/form", () => ok(new FormData()))
	.route("GET", "/encoded", () => ok(new URLSearchParams("a=1")))
	.route("DELETE", "/:id", () => ok(undefined, { status: 204 }));

const feeds = new Module({ prefix: "/feeds" })
	.sse("GET", "/:room", async function* ({ request }) {
		if (request.params.room === "x") {
			return fail("closed" as const, { status: 403 });
		}

		yield { data: { at: new Date() }, event: "tick" };
		yield { data: "plain" as const };

		return ok({ total: 1 });
	})
	.sse("GET", "/open", async function* () {
		yield { data: 1 };
	});

const guarded = new Module({ prefix: "/guarded" })
	.middleware(({ request }, next) =>
		request.raw.headers.get("authorization") === null
			? fail("unauthorized" as const, { status: 401 })
			: next(),
	)
	.sse(
		"GET",
		"/feed",
		async function* () {
			yield { data: 1 };
		},
		{ validator: { request: { query: schema<{ since: string }>() } } },
	);

const named = new Module({ prefix: "/named" })
	.sse("GET", "/optional", async function* (): AsyncGenerator<
		{ data: 1; event?: "tick" },
		void,
		undefined
	> {
		yield { data: 1 };
	})
	.sse("GET", "/maybe", async function* () {
		yield { data: 2 as const, event: flag ? ("tock" as const) : undefined };
	});

const chat = new Module({ prefix: "/chat" })
	.ws("/:room", {
		incoming: schema<{ text: string }>(),
		outgoing: schema<{ at: Date; text: string }>(),
	})
	.ws("/bytes", { outgoing: schema<Uint8Array>() })
	.ws("/free", {});

const nested = new Module({ prefix: "/outer" })
	.use(new Module({ prefix: "/inner" }).route("GET", "/x", () => ok(1)))
	.group(
		(group) =>
			group.route("GET", "/y", ({ request }) => ok(request.params.org)),
		{ prefix: "/:org" },
	);

const root = new Module()
	.route("GET", "/", () => ok("root" as const))
	.route("GET", "/index", () => ok("index" as const))
	.use(users)
	.use(feeds)
	.use(guarded)
	.use(named)
	.use(chat)
	.use(nested);

const app = new Cudenix(root);
const api = client(app);

type Api = typeof api;

const untypedQuery = new Cudenix(
	new Module()
		.route("GET", "/greeting", () => ok(1 as const))
		.route("GET", "/files/:id", () => ok(1 as const))
		.sse("GET", "/feed", async function* () {
			yield { data: 1 as const };
		})
		.ws("/chat", {}),
);
const untypedQueryApi = client(untypedQuery);

const sendUntypedQuery = async (): Promise<void> => {
	await untypedQueryApi.greeting.get({ query: { lang: "es" } });
	await untypedQueryApi.feed.get({ query: { lang: "es" } });
	untypedQueryApi.chat.ws({ query: { lang: "es" } }).close();
};

const misspellQuery = async (): Promise<void> => {
	// @ts-expect-error a misspelled slot is not dropped
	await untypedQueryApi.greeting.get({ qeury: { lang: "es" } });
	// @ts-expect-error a misspelled slot is not dropped
	untypedQueryApi.chat.ws({ qeury: { lang: "es" } }).close();
};

const misuseRouteUrl = (): void => {
	// @ts-expect-error the params of the path are required
	routeUrl(api.users[":id"].get);
	// @ts-expect-error a param is a string
	routeUrl(api.users[":id"].get, { params: { id: 1 } });
	// @ts-expect-error the query schema decides the query
	routeUrl(api.users.search.get, { query: { term: 1 } });
	// @ts-expect-error a url carries no body
	routeUrl(api.users.post, { body: { name: "a" } });
	// @ts-expect-error a url carries no headers
	routeUrl(api.users.search.get, { headers: { a: "1" } });
	// @ts-expect-error a subtree is not a route
	routeUrl(api.users);
	// @ts-expect-error a misspelled slot is not dropped
	routeUrl(api.users.get, { qeury: { a: "1" } });
};

describe("client types", () => {
	describe("tree", () => {
		it("should reach the root, /index, a leaf and its subtree", () => {
			expectTypeOf<Success<Api["get"]>>().toEqualTypeOf<"root">();
			expectTypeOf<
				Success<Api["index"]["get"]>
			>().toEqualTypeOf<"index">();
			expectTypeOf<
				Success<Api["users"]["get"]["get"]>
			>().toEqualTypeOf<"leaf and tree">();
			expectTypeOf<Success<Api["users"]["get"]>>().toEqualTypeOf<
				[{ at: string; id: 1 }]
			>();
		});

		it("should carry prefixes of use and group params into the tree", () => {
			expectTypeOf<
				Success<Api["outer"]["inner"]["x"]["get"]>
			>().toEqualTypeOf<1>();
			expectTypeOf<
				OptionsOf<Api["outer"][":org"]["y"]["get"]>["params"]
			>().toEqualTypeOf<{ org: string }>();
		});

		it("should keep then out of the tree", () => {
			expectTypeOf<Api>().not.toHaveProperty("then");
		});

		it("should infer the same tree from a url with the app type, and nothing without it", () => {
			expectTypeOf(
				client<typeof app>("https://api.example"),
			).toEqualTypeOf<Api>();

			const untyped = client("https://api.example");

			// @ts-expect-error a client without the app type exposes no routes
			expectTypeOf(untyped.users).toBeUnknown();
		});
	});

	describe("replies", () => {
		it("should discriminate the reply by success and status, with the boundary fail", () => {
			type Reply = ReplyOf<Api["users"][":id"]["get"]>;

			expectTypeOf<Extract<Reply, { success: true }>>().toEqualTypeOf<{
				readonly content: { id: string };
				readonly raw: Response;
				readonly status: 200;
				readonly success: true;
			}>();
			expectTypeOf<
				Extract<Reply, { status: 404 }>["content"]
			>().toEqualTypeOf<{ reason: "missing" }>();
			expectTypeOf<
				Extract<Reply, { status: 500 }>["content"]
			>().toEqualTypeOf<"internal" | undefined>();
			expectTypeOf<Reply["status"]>().toEqualTypeOf<
				200 | 404 | 413 | 431 | 500
			>();
		});

		it("should type the 422 and the 400 of a validated body", () => {
			type Reply = ReplyOf<Api["users"]["post"]>;

			expectTypeOf<
				Extract<Reply, { status: 422 }>["content"]
			>().toEqualTypeOf<{
				body?: ValidationIssue[];
				cookies?: ValidationIssue[];
				headers?: ValidationIssue[];
				params?: ValidationIssue[];
				query?: ValidationIssue[];
			}>();
			expectTypeOf<
				Extract<Reply, { status: 400 }>["content"]
			>().toEqualTypeOf<{ body: ValidationIssue[] }>();
			expectTypeOf<Success<Api["users"]["post"]>>().toEqualTypeOf<{
				name: string;
			}>();
		});

		it("should type the 422 of a module validator and of a route validator as one reply", () => {
			const signedIn = client(
				new Cudenix(
					new Module()
						.validator({
							request: {
								headers: schema<{ authorization: string }>(),
							},
						})
						.route("POST", "/posts", () => ok(1 as const), {
							validator: {
								request: { body: schema<{ title: string }>() },
							},
						}),
				),
			);

			type Invalid = Extract<
				ReplyOf<(typeof signedIn)["posts"]["post"]>,
				{ status: 422 }
			>;

			expectTypeOf<Invalid["content"]>().toEqualTypeOf<{
				body?: ValidationIssue[];
				cookies?: ValidationIssue[];
				headers?: ValidationIssue[];
				params?: ValidationIssue[];
				query?: ValidationIssue[];
			}>();
			expectTypeOf<
				NonNullable<Invalid["content"]["body"]>[number]["path"]
			>().toEqualTypeOf<ValidationIssue["path"]>();

			const readPath = (
				reply: Invalid,
			): undefined | ValidationIssue["path"] =>
				reply.content.body?.[0]?.path;

			expectTypeOf(readPath).toBeFunction();
		});

		it("should type each content as it arrives", () => {
			expectTypeOf<
				Success<Api["users"]["search"]["get"]>
			>().toEqualTypeOf<["a", 1]>();
			expectTypeOf<
				Success<Api["users"]["optional"][":page?"]["get"]>
			>().toEqualTypeOf<Record<string, never>>();
			expectTypeOf<
				Success<Api["users"]["probe"]["head"]>
			>().toBeUndefined();
			expectTypeOf<Success<Api["users"]["text"]["get"]>>().toEqualTypeOf<
				string | undefined
			>();
			expectTypeOf<
				Success<Api["users"]["empty"]["get"]>
			>().toBeUndefined();
			expectTypeOf<
				Success<Api["users"]["bytes"]["get"]>
			>().toEqualTypeOf<Blob>();
			expectTypeOf<
				Success<Api["users"]["unknown"]["get"]>
			>().toBeUnknown();
			expectTypeOf<Success<Api["users"]["raw"]["get"]>>().toBeUnknown();
			expectTypeOf<
				Success<Api["users"]["form"]["get"]>
			>().toEqualTypeOf<FormData>();
			expectTypeOf<
				Success<Api["users"]["encoded"]["get"]>
			>().toEqualTypeOf<URLSearchParams>();
			expectTypeOf<
				Success<Api["users"][":id"]["delete"]>
			>().toBeUndefined();
		});
	});

	describe("leaf names", () => {
		const signed = new Module().middleware(({ request }, next) =>
			request.raw.headers.get("authorization") === null
				? fail("unauthorized" as const, { status: 401 })
				: next(),
		);
		const leaves = client(
			new Cudenix(
				new Module()
					.use(signed)
					.use(
						new Module({ prefix: "/payment" }).route(
							"GET",
							"/method",
							() => ok({ brand: "visa" as const }),
						),
					)
					.use(
						new Module({ prefix: "/friend" }).route(
							"GET",
							"/request",
							() => ok(1 as const),
						),
					)
					.use(
						new Module({ prefix: "/x" })
							.route("GET", "/method", () => ok("m" as const))
							.route("GET", "/request", () => ok("q" as const))
							.route("GET", "/response", () => ok("r" as const)),
					),
			),
		);
		const open = client(
			new Cudenix(
				new Module()
					.route("GET", "/x/method", () => ok("m" as const))
					.route("GET", "/x/response", () => ok("r" as const)),
			),
		);

		it("should keep a path segment named method, request or response a node, behind a use and without one", () => {
			expectTypeOf<
				Success<(typeof leaves)["payment"]["method"]["get"]>
			>().toEqualTypeOf<{ brand: "visa" }>();
			expectTypeOf<
				ReplyOf<(typeof leaves)["payment"]["method"]["get"]>["status"]
			>().toEqualTypeOf<200 | 401 | 413 | 431 | 500>();
			expectTypeOf<
				Success<(typeof leaves)["friend"]["request"]["get"]>
			>().toEqualTypeOf<1>();
			expectTypeOf<
				Success<(typeof leaves)["x"]["method"]["get"]>
			>().toEqualTypeOf<"m">();
			expectTypeOf<
				Success<(typeof leaves)["x"]["request"]["get"]>
			>().toEqualTypeOf<"q">();
			expectTypeOf<
				Success<(typeof leaves)["x"]["response"]["get"]>
			>().toEqualTypeOf<"r">();
			expectTypeOf<
				Success<(typeof open)["x"]["method"]["get"]>
			>().toEqualTypeOf<"m">();
			expectTypeOf<
				Success<(typeof open)["x"]["response"]["get"]>
			>().toEqualTypeOf<"r">();
		});
	});

	describe("replies the server cannot pin down", () => {
		const loose = new Cudenix(
			new Module()
				// oxlint-disable-next-line typescript/no-unsafe-argument -- an untyped content is the subject
				.route("GET", "/any", () => ok(anyValue))
				.route("GET", "/nullable", () => ok(user))
				.route("GET", "/optional", () => ok(maybeUser))
				.route("GET", "/moved", () => ok(undefined, { status: 302 }))
				.route("GET", "/proxied", () => ok(new Response("x")))
				.route("GET", "/plain", () => ok("plain" as const)),
		);
		const untyped = new Cudenix(
			new Module()
				.middleware(async (_context, next) => {
					await next();

					// oxlint-disable-next-line typescript/no-unsafe-return -- an untyped reply is the subject
					return anyValue;
				})
				.route("GET", "/x", () => ok(1 as const)),
		);
		const looseApi = client(loose);

		type Loose = typeof looseApi;

		type Untyped = ReplyOf<
			ReturnType<typeof client<typeof untyped>>["x"]["get"]
		>;

		interface Unhandled {
			readonly content: undefined;
			readonly raw: Response;
			readonly status: 500;
			readonly success: false;
		}

		interface Limit {
			readonly content: undefined;
			readonly raw: Response;
			readonly status: 413 | 431;
			readonly success: false;
		}

		interface Untracked {
			readonly content: unknown;
			readonly raw: Response;
			readonly status: number;
			readonly success: boolean;
		}

		it("should type an any content as unknown with the declared status", () => {
			expectTypeOf<Success<Loose["any"]["get"]>>().toBeUnknown();
			expectTypeOf<
				Extract<
					ReplyOf<Loose["any"]["get"]>,
					{ success: true }
				>["status"]
			>().toEqualTypeOf<200 | 204>();
		});

		it("should not let an any reply of a middleware collapse status and success", () => {
			expectTypeOf<Untyped>().toEqualTypeOf<Untracked>();
		});

		it("should add undefined to a content that can be null or undefined", () => {
			expectTypeOf<Success<Loose["nullable"]["get"]>>().toEqualTypeOf<
				{ name: string } | undefined
			>();
			expectTypeOf<Success<Loose["optional"]["get"]>>().toEqualTypeOf<
				{ name: string } | undefined
			>();
		});

		it("should leave a followed redirect and a raw Response untracked", () => {
			expectTypeOf<ReplyOf<Loose["moved"]["get"]>>().toEqualTypeOf<
				| {
						readonly content: undefined;
						readonly raw: Response;
						readonly status: 302;
						readonly success: true;
				  }
				| Limit
				| Unhandled
				| Untracked
			>();
			expectTypeOf<ReplyOf<Loose["proxied"]["get"]>>().toEqualTypeOf<
				Limit | Unhandled | Untracked
			>();
		});

		it("should leave every redirect status untracked", () => {
			const redirects = client(
				new Cudenix(
					new Module()
						.route("GET", "/r301", () =>
							ok(undefined, { status: 301 }),
						)
						.route("GET", "/r303", () =>
							ok(undefined, { status: 303 }),
						)
						.route("GET", "/r307", () =>
							ok(undefined, { status: 307 }),
						)
						.route("GET", "/r308", () =>
							ok(undefined, { status: 308 }),
						),
				),
			);

			type Redirects = typeof redirects;

			type Moved<Status extends number> =
				| {
						readonly content: undefined;
						readonly raw: Response;
						readonly status: Status;
						readonly success: true;
				  }
				| Limit
				| Unhandled
				| Untracked;

			expectTypeOf<ReplyOf<Redirects["r301"]["get"]>>().toEqualTypeOf<
				Moved<301>
			>();
			expectTypeOf<ReplyOf<Redirects["r303"]["get"]>>().toEqualTypeOf<
				Moved<303>
			>();
			expectTypeOf<ReplyOf<Redirects["r307"]["get"]>>().toEqualTypeOf<
				Moved<307>
			>();
			expectTypeOf<ReplyOf<Redirects["r308"]["get"]>>().toEqualTypeOf<
				Moved<308>
			>();
		});

		it("should add the empty 500 of an unhandled error and the empty 413 and 431 of Bun's limits to every route", () => {
			type Plain = ReplyOf<Loose["plain"]["get"]>;

			expectTypeOf<Extract<Plain, { success: false }>>().toEqualTypeOf<
				Limit | Unhandled
			>();
			expectTypeOf<Plain["status"]>().toEqualTypeOf<
				200 | 413 | 431 | 500
			>();
		});
	});

	describe("options", () => {
		it("should require the declared slots and keep optional ones optional", () => {
			type Post = OptionsOf<Api["users"]["post"]>;

			expectTypeOf<{ body: { name: string } }>().toExtend<Post>();
			expectTypeOf<{
				body: { name: string };
				cookies: { session: string };
				query: { dry: string };
			}>().toExtend<Post>();
			expectTypeOf<{ query: { dry: string } }>().not.toExtend<Post>();
			expectTypeOf<NonNullable<unknown>>().not.toExtend<
				OptionsOf<Api["users"][":id"]["get"]>
			>();
			expectTypeOf<
				Parameters<Api["users"]["search"]["get"]>
			>().toEqualTypeOf<
				[options?: OptionsOf<Api["users"]["search"]["get"]>]
			>();
			expectTypeOf<
				Parameters<Api["users"]["optional"][":page?"]["get"]>
			>().toEqualTypeOf<
				[options?: OptionsOf<Api["users"]["optional"][":page?"]["get"]>]
			>();
		});

		it("should keep declared headers optional, since the client init can send them", () => {
			const authed = new Cudenix(
				new Module().route("GET", "/me", () => ok(1 as const), {
					validator: {
						request: {
							headers: schema<{ authorization: string }>(),
						},
					},
				}),
			);
			type Me = ReturnType<typeof client<typeof authed>>["me"]["get"];

			expectTypeOf<Parameters<Me>>().toEqualTypeOf<
				[options?: OptionsOf<Me>]
			>();
			expectTypeOf<{ headers: { authorization: number } }>().not.toExtend<
				OptionsOf<Me>
			>();
		});

		it("should accept request init fields beside the slots", () => {
			expectTypeOf<{
				credentials: "include";
				headers: { "x-a": string };
				signal: AbortSignal;
			}>().toExtend<OptionsOf<Api["users"]["search"]["get"]>>();
		});

		it("should type the Bun fetch options of the init and of each call", () => {
			type Init = NonNullable<Parameters<typeof client>[1]>;
			type Search = OptionsOf<Api["users"]["search"]["get"]>;

			interface Options {
				protocol: "http1.1";
				proxy: "http://127.0.0.1:1";
				tls: { rejectUnauthorized: false };
				unix: "/tmp/a.sock";
				verbose: true;
			}

			expectTypeOf<Options>().toExtend<Init>();
			expectTypeOf<Options>().toExtend<Search>();
			expectTypeOf<{ unix: 1 }>().not.toExtend<Init>();
			expectTypeOf<{
				tls: { rejectUnauthorized: "no" };
			}>().not.toExtend<Search>();
			expectTypeOf<() => Promise<{ unix: string }>>().toExtend<Init>();
		});

		it("should reject decompress, whose coded body no content type could describe", () => {
			type Init = NonNullable<Parameters<typeof client>[1]>;

			expectTypeOf<{ decompress: false }>().not.toExtend<Init>();
			// @ts-expect-error decompress is not a client option
			client<typeof app>("http://localhost", { decompress: false });
			// @ts-expect-error decompress is not a call option
			void api.users.search.get({ decompress: false });
		});
	});

	describe("raw bodies", () => {
		const raw = new Cudenix(
			new Module()
				.route("POST", "/upload", () => ok(1 as const))
				.route("GET", "/download", () => ok(1 as const))
				.route("HEAD", "/probe", () => ok(1 as const))
				.route("TRACE", "/trace", () => ok(1 as const))
				.sse("POST", "/feed", async function* () {
					yield { data: 1 as const };
				})
				.route("POST", "/typed", () => ok(1 as const), {
					validator: {
						request: { body: schema<{ name: string }>() },
					},
				}),
		);
		const rawApi = client(raw);

		it("should accept a raw body for a route without a body schema that is not GET or HEAD", () => {
			expectTypeOf(rawApi.upload.post).toBeCallableWith({
				body: new Blob(["a"]),
			});
			expectTypeOf(rawApi.upload.post).toBeCallableWith({
				body: new ReadableStream<Uint8Array>(),
			});
			expectTypeOf(rawApi.upload.post).toBeCallableWith({
				body: new Uint8Array(1),
			});
			expectTypeOf(rawApi.upload.post).toBeCallableWith({
				body: new ArrayBuffer(1),
			});
			expectTypeOf(rawApi.upload.post).toBeCallableWith({
				body: new FormData(),
			});
			expectTypeOf(rawApi.upload.post).toBeCallableWith({
				body: new URLSearchParams(),
			});
			expectTypeOf(rawApi.upload.post).toBeCallableWith({ body: "a" });
			expectTypeOf(rawApi.upload.post).toBeCallableWith();
			expectTypeOf(rawApi.feed.post).toBeCallableWith({ body: "a" });
		});

		it("should take a string, a file or an array of them for a multipart field the schema leaves unknown", () => {
			const upload = client(
				new Cudenix(
					new Module().route(
						"POST",
						"/upload",
						() => ok(1 as const),
						{
							validator: {
								request: {
									body: schema<
										{ count: number; file: File },
										{ count: unknown; file: File }
									>(),
								},
							},
						},
					),
				),
			).upload.post;
			const file = new File(["a"], "a.txt");

			expectTypeOf(upload).toBeCallableWith({
				body: { count: "3", file },
			});
			expectTypeOf(upload).toBeCallableWith({
				body: { count: ["3", file], file },
			});

			const misuse = (): void => {
				// @ts-expect-error a number beside a file is not sent as multipart
				void upload({ body: { count: 3, file } });
			};

			expectTypeOf(misuse).toBeFunction();
		});

		it("should refuse a JSON value, a GET, HEAD or TRACE body and a raw body where a schema decides", () => {
			const misuse = (): void => {
				// @ts-expect-error a raw body is not serialized as JSON
				void rawApi.upload.post({ body: { a: 1 } });
				// @ts-expect-error a GET request has no body
				void rawApi.download.get({ body: "a" });
				// @ts-expect-error a HEAD request has no body
				void rawApi.probe.head({ body: "a" });
				// @ts-expect-error a TRACE request has no body
				void rawApi.trace.trace({ body: "a" });
				// @ts-expect-error the body schema decides the input
				void rawApi.typed.post({ body: "a" });
			};

			expectTypeOf(misuse).toBeFunction();
			expectTypeOf(rawApi.typed.post).toBeCallableWith({
				body: { name: "a" },
			});
		});
	});

	describe("query without a schema", () => {
		it("should accept an untyped query on every entry point of a route without a query schema", () => {
			expectTypeOf(sendUntypedQuery).toBeFunction();
			expectTypeOf(
				routeUrl(untypedQueryApi.greeting.get, {
					query: { lang: "es" },
				}),
			).toEqualTypeOf<string>();
			expectTypeOf(
				routeUrl(untypedQueryApi.files[":id"].get, {
					params: { id: "1" },
					query: { tab: "x" },
				}),
			).toEqualTypeOf<string>();
		});

		it("should reject a misspelled query on every entry point", () => {
			expectTypeOf(misspellQuery).toBeFunction();
		});
	});

	describe("routeUrl", () => {
		it("should return the url of a route from its params and query", () => {
			expectTypeOf(
				routeUrl(api.users[":id"].get, { params: { id: "1" } }),
			).toEqualTypeOf<string>();
			expectTypeOf(
				routeUrl(api.users.search.get, { query: { term: "a" } }),
			).toEqualTypeOf<string>();
			expectTypeOf(
				routeUrl(api.users.search.get),
			).toEqualTypeOf<string>();
			expectTypeOf(
				routeUrl(api.chat[":room"].ws, { params: { room: "a" } }),
			).toEqualTypeOf<string>();
			expectTypeOf(
				routeUrl(api.users.optional[":page?"].get),
			).toEqualTypeOf<string>();
		});

		it("should require the params of the path and take only params and query", () => {
			expectTypeOf(misuseRouteUrl).toBeFunction();
		});
	});

	describe("event streams", () => {
		it("should type the status of an opened stream", () => {
			expectTypeOf<
				Extract<
					ReplyOf<Api["feeds"]["open"]["get"]>,
					{ success: true }
				>["status"]
			>().toEqualTypeOf<200>();
		});

		it("should iterate frames narrowed by event, ending with the return frame", () => {
			type Reply = ReplyOf<Api["feeds"][":room"]["get"]>;
			type Frame =
				Extract<
					Reply,
					{ success: true }
				>["content"] extends AsyncIterable<infer Item>
					? Item
					: never;

			expectTypeOf<
				Extract<Reply, { success: false }>["content"]
			>().toEqualTypeOf<"closed" | undefined>();
			expectTypeOf<
				Extract<Frame, { event: "tick" }>["data"]
			>().toEqualTypeOf<{ at: string }>();
			expectTypeOf<
				Extract<Frame, { event: "message" }>["data"]
			>().toEqualTypeOf<"plain">();
			expectTypeOf<
				Extract<Frame, { event: "return" }>["data"]
			>().toEqualTypeOf<
				| { content: "closed"; status: 403; success: false }
				| { content: { total: 1 }; status: 200; success: true }
				| {
						readonly content: "closed";
						readonly raw: Response;
						readonly status: 403;
						readonly success: false;
				  }
				| {
						readonly content: undefined;
						readonly raw: Response;
						readonly status: 413 | 431;
						readonly success: false;
				  }
				| {
						readonly content: undefined;
						readonly raw: Response;
						readonly status: 500;
						readonly success: false;
				  }
			>();
			expectTypeOf<Frame["id"]>().toEqualTypeOf<string>();
		});

		it("should type a reconnection refused by a middleware or a validator as the reply in the return frame", () => {
			type Reply = ReplyOf<Api["guarded"]["feed"]["get"]>;
			type Data = Extract<
				Extract<
					Reply,
					{ success: true }
				>["content"] extends AsyncIterable<infer Item>
					? Item
					: never,
				{ event: "return" }
			>["data"];

			expectTypeOf<Extract<Data, { status: 401 }>>().toEqualTypeOf<{
				readonly content: "unauthorized";
				readonly raw: Response;
				readonly status: 401;
				readonly success: false;
			}>();
			expectTypeOf<
				Extract<Data, { status: 422 }>["raw"]
			>().toEqualTypeOf<Response>();
			expectTypeOf<
				Extract<Data, { status: 422 }>["success"]
			>().toEqualTypeOf<false>();
			expectTypeOf<Extract<Data, { status: 500 }>>().toEqualTypeOf<{
				readonly content: undefined;
				readonly raw: Response;
				readonly status: 500;
				readonly success: false;
			}>();
			expectTypeOf<Extract<Data, { success: true }>>().toBeNever();
			expectTypeOf<Extract<Data, undefined>>().toBeUndefined();
		});

		it("should keep the unhandled error reply unexported so consumers can emit declarations", () => {
			// @ts-expect-error an exported name in an internal module is not portable for consumer declarations (TS2883)
			expectTypeOf<ReplyModule.UnhandledErrorReply>();
			// @ts-expect-error an exported name in an internal module is not portable for consumer declarations (TS2883)
			expectTypeOf<SseModule.UnhandledErrorFrameData>();
		});

		it("should keep an optional or possibly undefined event name next to message", () => {
			type FrameOf<Call> =
				Success<Call> extends AsyncIterable<infer Item>
					? Exclude<Item, { event: "return" }>
					: never;

			expectTypeOf<
				FrameOf<Api["named"]["optional"]["get"]>["event"]
			>().toEqualTypeOf<"message" | "tick">();
			expectTypeOf<
				FrameOf<Api["named"]["maybe"]["get"]>["event"]
			>().toEqualTypeOf<"message" | "tock">();
			expectTypeOf<
				FrameOf<Api["named"]["maybe"]["get"]>["data"]
			>().toEqualTypeOf<2>();
		});

		it("should type the return frame as undefined when the generator ends without a value", () => {
			type Reply = ReplyOf<Api["feeds"]["open"]["get"]>;
			type Frame =
				Extract<
					Reply,
					{ success: true }
				>["content"] extends AsyncIterable<infer Item>
					? Item
					: never;

			expectTypeOf<
				Exclude<
					Extract<Frame, { event: "return" }>["data"],
					{ readonly raw: Response }
				>
			>().toBeUndefined();
			expectTypeOf<
				Extract<Frame, { event: "message" }>["data"]
			>().toEqualTypeOf<1>();
		});
	});

	describe("websockets", () => {
		it("should send the incoming input and receive the jsonified outgoing output", () => {
			type Socket = ReturnType<Api["chat"][":room"]["ws"]>;

			expectTypeOf<Socket>().toEqualTypeOf<
				ClientSocket<{ text: string }, { at: string; text: string }>
			>();
			expectTypeOf<Parameters<Socket["send"]>>().toEqualTypeOf<
				[message: { text: string }]
			>();
			expectTypeOf<
				OptionsOf<Api["chat"][":room"]["ws"]>["params"]
			>().toEqualTypeOf<{ room: string }>();
		});

		it("should receive bytes as Uint8Array and an undeclared output as unknown", () => {
			expectTypeOf<
				Parameters<
					NonNullable<
						ReturnType<Api["chat"]["bytes"]["ws"]>["onmessage"]
					>
				>[0]["data"]
			>().toEqualTypeOf<Uint8Array<ArrayBuffer>>();
			expectTypeOf<
				Parameters<
					NonNullable<
						ReturnType<Api["chat"]["free"]["ws"]>["onmessage"]
					>
				>[0]["data"]
			>().toBeUnknown();
		});
	});
});
