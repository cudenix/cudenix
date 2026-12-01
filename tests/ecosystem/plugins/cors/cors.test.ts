import { describe, expect, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import type { Next } from "@/core/middleware";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { compress } from "@/ecosystem/plugins/compress/compress";
import { cors, type CorsOptions } from "@/ecosystem/plugins/cors/cors";

type CorsOrigin = NonNullable<CorsOptions["origin"]>;

import {
	CHROME_ACCEPT_ENCODING,
	SAFARI_ACCEPT_ENCODING,
} from "../../../helpers/accept-encoding";
import { HANDSHAKE, rawRequest } from "../../../helpers/raw-request";
import { schema } from "../../../helpers/schema";
import { serveApp } from "../../../helpers/serve-app";

const GOOD = "https://good.example";
const EVIL = "https://evil.example";

const LISTS: readonly (readonly string[])[] = [
	[GOOD],
	["https://a.example", GOOD, "https://c.example"],
	[...Array.from({ length: 7 }, (_, i) => `https://${i}.example`), GOOD],
];

const createModule = (plugin: ReturnType<typeof cors>) =>
	new Module()
		.middleware(plugin)
		.route("GET", "/data", () => ok({ a: 1 }))
		.route("PUT", "/data", () => ok("put"))
		.route("GET", "/declared", () => ok("get"))
		.route("OPTIONS", "/declared", () => ok("declared"));

const createApp = (plugin: ReturnType<typeof cors>) =>
	new Cudenix(createModule(plugin)).compile();

const preflight = (
	origin: string,
	headers: Record<string, string> = {},
): RequestInit => ({
	headers: { "access-control-request-method": "PUT", origin, ...headers },
	method: "OPTIONS",
});

const call = async (
	app: { fetch: (request: Request) => Promise<Response> | Response },
	path: string,
	init: RequestInit = {},
): Promise<Response> => {
	const response = await app.fetch(
		new Request(`http://localhost${path}`, init),
	);

	await response.arrayBuffer();

	return response;
};

const boundary = async (
	_context: unknown,
	next: () => Next | Promise<Next>,
) => {
	try {
		return await next();
	} catch {
		return fail("boom", { status: 500 });
	}
};

const corsHeaders = (response: { headers: Headers }): string[] =>
	[...response.headers.keys()].filter((name) =>
		name.startsWith("access-control-"),
	);

const createCompressed = (corsFirst: boolean) => {
	const plugins = corsFirst
		? new Module()
				.middleware(cors({ origin: [GOOD] }))
				.middleware(compress())
		: new Module()
				.middleware(compress())
				.middleware(cors({ origin: [GOOD] }));

	return new Cudenix(
		plugins
			.middleware(boundary)
			.route("GET", "/data", () => ok({ a: "x".repeat(2048) }))
			.route("PUT", "/data", () => ok("put"))
			.route("GET", "/throws", () => {
				throw new Error("secret");
			}),
	).compile();
};

const withEncoding = (
	encoding: string | undefined,
	init: RequestInit,
): RequestInit => ({
	...init,
	headers: {
		...(init.headers as Record<string, string>),
		...(encoding === undefined ? {} : { "accept-encoding": encoding }),
	},
});

const createSocketModule = (onOpen?: () => void) =>
	new Module().middleware(cors({ origin: [GOOD] })).ws("/socket", {
		open() {
			onOpen?.();
		},
	});

describe("ecosystem/plugins/cors/cors", () => {
	describe("wildcard", () => {
		it("should allow every origin without vary by default", async () => {
			const app = createApp(cors());
			const withOrigin = await call(app, "/data", {
				headers: { origin: EVIL },
			});
			const withoutOrigin = await call(app, "/data");

			for (const response of [withOrigin, withoutOrigin]) {
				expect(response.status).toBe(200);
				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe("*");
				expect(
					response.headers.get("access-control-allow-credentials"),
				).toBeNull();
				expect(response.headers.get("vary")).toBeNull();
			}
		});

		it("should refuse credentials with a wildcard origin", () => {
			// @ts-expect-error - credentials need an explicit origin
			expect(() => cors({ credentials: true, origin: "*" })).toThrow(
				new TypeError(
					'cors: credentials need an explicit origin, not "*"',
				),
			);
		});

		it("should reflect any origin except null with credentials and a function that grants all", async () => {
			const app = createApp(
				cors({ credentials: true, origin: () => true }),
			);
			const reflected = await call(app, "/data", {
				headers: { origin: EVIL },
			});
			const opaque = await call(app, "/data", {
				headers: { origin: "null" },
			});
			const missing = await call(app, "/data");

			expect(reflected.headers.get("access-control-allow-origin")).toBe(
				EVIL,
			);
			expect(
				reflected.headers.get("access-control-allow-credentials"),
			).toBe("true");

			for (const response of [opaque, missing]) {
				expect(corsHeaders(response)).toEqual([]);
			}

			for (const response of [reflected, opaque, missing]) {
				expect(response.headers.get("vary")).toBe("Origin");
			}
		});
	});

	describe("origin matching", () => {
		it.each([
			["a string", GOOD],
			["a list of 1", LISTS[0]!],
			["a list of 3", LISTS[1]!],
			["a list of 8", LISTS[2]!],
			["a regexp", /^https:\/\/good\.example$/u],
			["a function", (origin: string) => origin === GOOD],
		] as [string, CorsOrigin][])("should match %s", async (_, origin) => {
			const app = createApp(cors({ origin }));
			const allowed = await call(app, "/data", {
				headers: { origin: GOOD },
			});
			const denied = await call(app, "/data", {
				headers: { origin: EVIL },
			});
			const opaque = await call(app, "/data", {
				headers: { origin: "null" },
			});
			const missing = await call(app, "/data");

			expect(allowed.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
			expect(
				allowed.headers.get("access-control-allow-credentials"),
			).toBeNull();

			for (const response of [denied, opaque, missing]) {
				expect(response.status).toBe(200);
				expect(corsHeaders(response)).toEqual([]);
			}

			for (const response of [allowed, denied, opaque, missing]) {
				expect(response.headers.get("vary")).toBe("Origin");
			}
		});

		it.each([
			["a regexp", /.*/u],
			["a function", () => true],
		] as [string, CorsOrigin][])(
			"should never grant a null origin with %s",
			async (_, origin) => {
				const response = await call(
					createApp(cors({ credentials: true, origin })),
					"/data",
					{ headers: { origin: "null" } },
				);

				expect(corsHeaders(response)).toEqual([]);
			},
		);

		it("should keep the list it was created with", async () => {
			const list = [GOOD, "https://a.example"];
			const app = createApp(cors({ origin: list }));

			list.push(EVIL);

			const response = await call(app, "/data", {
				headers: { origin: EVIL },
			});

			expect(corsHeaders(response)).toEqual([]);
		});

		it.each([
			[
				"an alternation",
				/https:\/\/(?:a|b)\.example/iu,
				["https://a.example", "https://B.example"],
				[
					"https://b.example.evil",
					"https://evil.net/?https://a.example",
				],
			],
			[
				"a subdomain pattern",
				/https:\/\/[\w-]+\.example\.com/u,
				["https://app.example.com"],
				[
					"https://app.example.com.evil.net",
					"https://evil.net/?https://app.example.com",
				],
			],
			[
				"a partial suffix",
				/\.example\.com$/u,
				[],
				["https://app.example.com", "https://evil.example.com"],
			],
		] as [string, RegExp, string[], string[]][])(
			"should match %s RegExp against the whole origin",
			async (_, origin, granted, denied) => {
				const app = createApp(cors({ credentials: true, origin }));

				for (const requested of granted) {
					const response = await call(app, "/data", {
						headers: { origin: requested },
					});

					expect(
						response.headers.get("access-control-allow-origin"),
					).toBe(requested);
				}

				for (const requested of denied) {
					const response = await call(app, "/data", {
						headers: { origin: requested },
					});

					expect(corsHeaders(response)).toEqual([]);
				}
			},
		);

		it("should keep the anchors and flags of an anchored RegExp", async () => {
			const app = createApp(
				cors({ origin: /^https:\/\/[\w-]+\.example\.com$/iu }),
			);
			const granted = await call(app, "/data", {
				headers: { origin: "https://API.example.com" },
			});
			const denied = await call(app, "/data", {
				headers: { origin: "https://api.example.com.evil.net" },
			});

			expect(granted.headers.get("access-control-allow-origin")).toBe(
				"https://API.example.com",
			);
			expect(corsHeaders(denied)).toEqual([]);
		});

		it.each([
			["global", /^https:\/\/good\.example$/gu],
			["sticky", /^https:\/\/good\.example$/uy],
		])("should match a %s RegExp on every request", async (_, origin) => {
			const app = createApp(cors({ origin }));

			for (let i = 0; i < 3; i++) {
				const response = await call(app, "/data", {
					headers: { origin: GOOD },
				});

				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe(GOOD);
			}

			expect(origin.lastIndex).toBe(0);
		});

		it("should hand the request context to an origin function", async () => {
			const seen: [string, string, string][] = [];
			const app = createApp(
				cors({
					origin: (origin, context) => {
						seen.push([
							origin,
							context.route,
							context.request.raw.method,
						]);

						return true;
					},
				}),
			);

			await call(app, "/data", { headers: { origin: GOOD } });

			expect(seen).toEqual([[GOOD, "/data", "GET"]]);
		});
	});

	describe("credentials and exposed headers", () => {
		it("should send credentials with a granted origin only", async () => {
			const app = createApp(cors({ credentials: true, origin: [GOOD] }));
			const allowed = await call(app, "/data", {
				headers: { origin: GOOD },
			});
			const denied = await call(app, "/data", {
				headers: { origin: EVIL },
			});

			expect(
				allowed.headers.get("access-control-allow-credentials"),
			).toBe("true");
			expect(corsHeaders(denied)).toEqual([]);
		});

		it.each([
			["a wildcard", "*"],
			["a listed origin", [GOOD]],
		] as [string, CorsOrigin][])(
			"should expose headers with %s",
			async (_, origin) => {
				const app = createApp(
					cors({ exposeHeaders: ["x-total", "x-page"], origin }),
				);
				const response = await call(app, "/data", {
					headers: { origin: GOOD },
				});

				expect(
					response.headers.get("access-control-expose-headers"),
				).toBe("x-total, x-page");
			},
		);

		it.each([
			["any origin", undefined, undefined],
			["any origin", undefined, []],
			["listed origins", [GOOD], undefined],
			["listed origins", [GOOD], []],
		] as const)(
			"should not expose headers for %s (origin %p, exposeHeaders %p)",
			async (_, origin, exposeHeaders) => {
				const response = await call(
					createApp(
						cors({
							...(origin === undefined ? {} : { origin }),
							...(exposeHeaders === undefined
								? {}
								: { exposeHeaders }),
						}),
					),
					"/data",
					{ headers: { origin: GOOD } },
				);

				expect(
					response.headers.get("access-control-allow-origin"),
				).not.toBeNull();
				expect(
					response.headers.has("access-control-expose-headers"),
				).toBe(false);
			},
		);
	});

	describe("vary", () => {
		it("should append Origin to a vary staged before it", async () => {
			const app = new Cudenix(
				new Module()
					.middleware((context, next) => {
						context.response.headers.append("vary", "Cookie");

						return next();
					})
					.middleware(cors({ origin: GOOD }))
					.route("GET", "/data", () => ok(1)),
			);
			const response = await call(app, "/data", {
				headers: { origin: GOOD },
			});

			expect(response.headers.get("vary")).toBe("Cookie, Origin");
		});

		it.each([
			["append", "Origin, Accept-Language"],
			["set", "Accept-Language"],
		] as const)(
			"should let a handler that calls %s on vary end with %p: append keeps Origin, set replaces it",
			async (method, vary) => {
				const app = new Cudenix(
					new Module()
						.middleware(cors({ origin: GOOD }))
						.route("GET", "/data", (context) => {
							context.response.headers[method](
								"vary",
								"Accept-Language",
							);

							return ok(1);
						}),
				);
				const response = await call(app, "/data", {
					headers: { origin: GOOD },
				});

				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe(GOOD);
				expect(response.headers.get("vary")).toBe(vary);
			},
		);
	});

	describe("through compress", () => {
		const ENCODINGS = [
			[undefined, null],
			["identity", null],
			[CHROME_ACCEPT_ENCODING, "zstd"],
			[SAFARI_ACCEPT_ENCODING, "br"],
			["gzip", "gzip"],
		] as const;

		const MATRIX = [true, false].flatMap((corsFirst) =>
			ENCODINGS.map(
				([encoding, coding]) =>
					[
						corsFirst ? "outside" : "inside",
						encoding,
						coding,
					] as const,
			),
		);

		it.each(MATRIX)(
			"should grant and vary a compressed body with cors %s compress for %p",
			async (order, encoding, coding) => {
				const app = createCompressed(order === "outside");
				const granted = await call(
					app,
					"/data",
					withEncoding(encoding, { headers: { origin: GOOD } }),
				);
				const denied = await call(
					app,
					"/data",
					withEncoding(encoding, { headers: { origin: EVIL } }),
				);

				expect(granted.headers.get("content-encoding")).toBe(coding);
				expect(granted.headers.get("access-control-allow-origin")).toBe(
					GOOD,
				);
				expect(corsHeaders(denied)).toEqual([]);

				for (const response of [granted, denied]) {
					expect(response.status).toBe(200);
					expect(response.headers.get("vary")).toBe(
						"Origin, Accept-Encoding",
					);
				}
			},
		);

		it.each(MATRIX)(
			"should answer a preflight and a caught throw with CORS headers with cors %s compress for %p",
			async (order, encoding) => {
				const app = createCompressed(order === "outside");
				const answered = await call(
					app,
					"/data",
					withEncoding(encoding, preflight(GOOD)),
				);
				const caught = await app.fetch(
					new Request(
						"http://localhost/throws",
						withEncoding(encoding, { headers: { origin: GOOD } }),
					),
				);

				expect([answered.status, caught.status]).toEqual([204, 500]);
				expect(
					answered.headers.get("access-control-allow-methods"),
				).toBe("PUT");
				expect(caught.headers.get("content-encoding")).toBeNull();
				expect(await caught.text()).toBe("boom");

				for (const response of [answered, caught]) {
					expect(
						response.headers.get("access-control-allow-origin"),
					).toBe(GOOD);
				}
			},
		);
	});

	describe("preflight", () => {
		it("should reflect the requested method and headers", async () => {
			const response = await call(
				createApp(cors({ maxAge: 600, origin: [GOOD] })),
				"/data",
				preflight(GOOD, {
					"access-control-request-headers": "authorization, x-token",
				}),
			);

			expect(response.status).toBe(204);
			expect(response.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
			expect(response.headers.get("access-control-allow-methods")).toBe(
				"PUT",
			);
			expect(response.headers.get("access-control-allow-headers")).toBe(
				"authorization, x-token",
			);
			expect(response.headers.get("access-control-max-age")).toBe("600");
			expect(response.headers.get("vary")).toBe(
				"Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
			);
			expect(response.headers.get("content-length")).toBeNull();
			expect(response.headers.get("allow")).toBeNull();
		});

		it("should answer a wildcard preflight without requested headers", async () => {
			const response = await call(
				createApp(cors()),
				"/data",
				preflight(GOOD),
			);

			expect(response.status).toBe(204);
			expect(response.headers.get("access-control-allow-origin")).toBe(
				"*",
			);
			expect(response.headers.get("access-control-allow-methods")).toBe(
				"PUT",
			);
			expect(response.headers.has("access-control-allow-headers")).toBe(
				false,
			);
			expect(response.headers.has("access-control-max-age")).toBe(false);
			expect(response.headers.get("vary")).toBe(
				"Access-Control-Request-Method, Access-Control-Request-Headers",
			);
		});

		it("should send the configured methods and headers", async () => {
			const response = await call(
				createApp(
					cors({
						allowHeaders: ["content-type", "x-token"],
						allowMethods: ["GET", "PUT"],
					}),
				),
				"/data",
				preflight(GOOD, { "access-control-request-headers": "x-a" }),
			);

			expect(response.headers.get("access-control-allow-methods")).toBe(
				"GET, PUT",
			);
			expect(response.headers.get("access-control-allow-headers")).toBe(
				"content-type, x-token",
			);
			expect(response.headers.get("vary")).toBeNull();
		});

		it("should allow no headers with an empty list", async () => {
			const response = await call(
				createApp(cors({ allowHeaders: [] })),
				"/data",
				preflight(GOOD, { "access-control-request-headers": "x-a" }),
			);

			expect(response.headers.has("access-control-allow-headers")).toBe(
				false,
			);
			expect(response.headers.get("vary")).toBe(
				"Access-Control-Request-Method",
			);
		});

		it("should allow no methods with an empty list", async () => {
			const response = await call(
				createApp(cors({ allowMethods: [] })),
				"/data",
				preflight(GOOD),
			);

			expect(response.headers.get("access-control-allow-methods")).toBe(
				"",
			);
			expect(response.headers.get("vary")).toBe(
				"Access-Control-Request-Headers",
			);
		});

		it("should answer a denied preflight with no CORS headers and without running the app", async () => {
			const calls: string[] = [];
			const app = new Cudenix(
				new Module()
					.middleware(cors({ origin: [GOOD] }))
					.middleware((_context, next) => {
						calls.push("later");

						return next();
					})
					.route("PUT", "/data", () => ok("put")),
			);
			const response = await call(app, "/data", preflight(EVIL));

			expect(response.status).toBe(204);
			expect(corsHeaders(response)).toEqual([]);
			expect(response.headers.get("vary")).toBe("Origin");
			expect(calls).toEqual([]);
		});

		it.each([
			["a wildcard", "*"],
			["a list", [GOOD]],
		] as [string, CorsOrigin][])(
			"should cut a preflight with %s before a declared OPTIONS route",
			async (_, origin) => {
				const app = createApp(cors({ origin }));
				const response = await app.fetch(
					new Request("http://localhost/declared", preflight(GOOD)),
				);

				expect(response.status).toBe(204);
				expect(await response.text()).toBe("");
			},
		);

		it.each([
			["without an origin", {}, "*"],
			["without a requested method", { origin: GOOD }, "*"],
			["without an origin", {}, [GOOD]],
			["without a requested method", { origin: GOOD }, [GOOD]],
		] as [string, Record<string, string>, CorsOrigin][])(
			"should pass an OPTIONS request %s to a declared route",
			async (_, headers, origin) => {
				const response = await createApp(cors({ origin })).fetch(
					new Request("http://localhost/declared", {
						headers,
						method: "OPTIONS",
					}),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe("declared");
			},
		);

		it.each([
			["a wildcard", "*", "*"],
			["a list", [GOOD], GOOD],
		] as [string, CorsOrigin, string][])(
			"should let a plain OPTIONS with %s reach the automatic OPTIONS with Allow",
			async (_, origin, granted) => {
				const response = await call(
					createApp(cors({ origin })),
					"/data",
					{ headers: { origin: GOOD }, method: "OPTIONS" },
				);

				expect(response.status).toBe(204);
				expect(response.headers.get("allow")).toBe(
					"GET, HEAD, PUT, OPTIONS",
				);
				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe(granted);
				expect(
					response.headers.has("access-control-allow-methods"),
				).toBe(false);
			},
		);

		it.each([
			["a wildcard", "*"],
			["a list", [GOOD]],
		] as [string, CorsOrigin][])(
			"should not take a GET with a requested method for a preflight with %s",
			async (_, origin) => {
				const response = await createApp(cors({ origin })).fetch(
					new Request("http://localhost/data", {
						headers: {
							"access-control-request-method": "PUT",
							origin: GOOD,
						},
					}),
				);

				expect(response.status).toBe(200);
				expect(await response.json()).toEqual({ a: 1 });
				expect(
					response.headers.has("access-control-allow-methods"),
				).toBe(false);
			},
		);

		it.each([
			["a wildcard", "*"],
			["a list", [GOOD]],
		] as [string, CorsOrigin][])(
			"should not take an OPTIONS with a requested method but no origin for a preflight with %s",
			async (_, origin) => {
				const app = createApp(cors({ origin }));
				const init = {
					headers: { "access-control-request-method": "PUT" },
					method: "OPTIONS",
				};
				const automatic = await call(app, "/data", init);
				const declared = await app.fetch(
					new Request("http://localhost/declared", init),
				);

				expect(automatic.status).toBe(204);
				expect(automatic.headers.get("allow")).toBe(
					"GET, HEAD, PUT, OPTIONS",
				);
				expect(
					automatic.headers.has("access-control-allow-methods"),
				).toBe(false);
				expect(declared.status).toBe(200);
				expect(await declared.text()).toBe("declared");
			},
		);

		it("should answer a preflight to a missing route with a 204 and its CORS headers", async () => {
			await using server = serveApp(
				createModule(cors({ origin: [GOOD] })),
			);

			for (const response of [
				await call(
					createApp(cors({ origin: [GOOD] })),
					"/missing",
					preflight(GOOD),
				),
				await server.fetch("/missing", preflight(GOOD)),
			]) {
				expect(response.status).toBe(204);
				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe(GOOD);
				expect(
					response.headers.get("access-control-allow-methods"),
				).not.toBeNull();
			}
		});

		it("should answer a preflight without CORS when cors comes after a validator", async () => {
			const app = new Cudenix(
				new Module()
					.validator({ request: { query: schema() } })
					.middleware(cors({ origin: [GOOD] }))
					.route("PUT", "/data", () => ok("put")),
			);
			const response = await call(app, "/data", preflight(GOOD));

			expect(response.status).toBe(204);
			expect(response.headers.get("allow")).toBe("PUT, OPTIONS");
			expect(corsHeaders(response)).toEqual([]);
		});

		it("should answer a preflight with a 401 when authentication comes before cors", async () => {
			const app = new Cudenix(
				new Module()
					.middleware((context, next) =>
						context.request.raw.headers.has("authorization")
							? next()
							: fail("unauthorized", { status: 401 }),
					)
					.middleware(cors({ origin: [GOOD] }))
					.route("PUT", "/data", () => ok("put")),
			);
			const response = await call(app, "/data", preflight(GOOD));

			expect(response.status).toBe(401);
			expect(corsHeaders(response)).toEqual([]);
		});

		it("should answer a preflight through a served app", async () => {
			await using server = serveApp(
				createModule(cors({ origin: [GOOD] })),
			);

			const response = await server.fetch("/data", preflight(GOOD));

			expect(response.status).toBe(204);
			expect(response.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
			expect(response.headers.get("access-control-allow-methods")).toBe(
				"PUT",
			);
		});
	});

	describe("event streams", () => {
		const events = new Module()
			.middleware(cors({ origin: [GOOD] }))
			.sse("GET", "/events", async function* () {
				yield { data: 1 };
			});

		it("should set its headers on the response of a stream", async () => {
			const response = await new Cudenix(events).fetch(
				new Request("http://localhost/events", {
					headers: { origin: GOOD },
				}),
			);

			expect(response.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
			expect(response.headers.get("content-type")).toBe(
				"text/event-stream",
			);
			expect(await response.text()).toBe(
				"data: 1\n\nevent: return\ndata: null\n\n",
			);
		});

		it("should answer a preflight on a stream path", async () => {
			await using server = serveApp(events);

			const response = await server.fetch("/events", {
				headers: {
					"access-control-request-method": "GET",
					origin: GOOD,
				},
				method: "OPTIONS",
			});

			expect(response.status).toBe(204);
			expect(response.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
		});
	});

	describe("misses", () => {
		it.each([
			["a wildcard", "*", "*"],
			["a list", [GOOD], GOOD],
		] as [string, CorsOrigin, string][])(
			"should answer a 405 with CORS headers with %s in memory",
			async (_, origin, allowed) => {
				const response = await call(
					createApp(cors({ origin })),
					"/data",
					{ headers: { origin: GOOD }, method: "DELETE" },
				);

				expect(response.status).toBe(405);
				expect(response.headers.get("allow")).toBe(
					"GET, HEAD, PUT, OPTIONS",
				);
				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe(allowed);
			},
		);

		it("should answer a 405 with CORS headers through a served app", async () => {
			await using server = serveApp(
				createModule(cors({ origin: [GOOD] })),
			);

			const response = await server.fetch("/data", {
				headers: { origin: GOOD },
				method: "DELETE",
			});

			expect(response.status).toBe(405);
			expect(response.headers.get("allow")).toBe(
				"GET, HEAD, PUT, OPTIONS",
			);
			expect(response.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
		});

		it("should answer a missing route with a 404 and CORS headers", async () => {
			await using server = serveApp(createModule(cors()));

			const served = await server.fetch("/missing", {
				headers: { origin: GOOD },
			});
			const memory = await call(createApp(cors()), "/missing", {
				headers: { origin: GOOD },
			});

			for (const response of [served, memory]) {
				expect(response.status).toBe(404);
				expect(await response.text()).toBe("");
				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe("*");
			}
		});

		it("should answer a 404 and a 405 without CORS headers when cors comes after the first route", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/health", () => ok("up"))
					.middleware(cors({ origin: [GOOD] }))
					.route("GET", "/data", () => ok(1))
					.route("GET", "/other", () => ok(2)),
			);

			for (const [path, method, status] of [
				["/missing", "GET", 404],
				["/health", "DELETE", 405],
			] as const) {
				const response = await call(app, path, {
					headers: { origin: GOOD },
					method,
				});

				expect([path, response.status, corsHeaders(response)]).toEqual([
					path,
					status,
					[],
				]);
			}

			const scoped = await call(app, "/data", {
				headers: { origin: GOOD },
				method: "DELETE",
			});

			expect(scoped.status).toBe(405);
			expect(scoped.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
		});

		it("should answer a missing route with CORS headers through a catch-all route", async () => {
			const app = new Cudenix(
				new Module()
					.middleware(cors({ origin: [GOOD] }))
					.route("GET", "/data", () => ok(1))
					.route("GET", "/...path?", () =>
						fail("not found", { status: 404 }),
					),
			);
			const response = await call(app, "/missing", {
				headers: { origin: GOOD },
			});

			expect(response.status).toBe(404);
			expect(response.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
		});

		it.each([
			["/users/", "root", ["users", ""]],
			["//users", "root", ["", "users"]],
			["/api/", "api", [""]],
			["/api/x/", "api", ["x", ""]],
		])(
			"should answer %s with the typed 404 of the %s catch-all and its CORS headers",
			async (path, scope, segments) => {
				const module = new Module()
					.middleware(cors({ origin: [GOOD] }))
					.route("GET", "/users", () => ok("users"))
					.route("GET", "/api/users", () => ok("api users"))
					.route("GET", "/api/...path?", (context) =>
						fail(
							{
								path: context.request.params.path ?? null,
								scope: "api",
							},
							{ status: 404 },
						),
					)
					.route("GET", "/...path?", (context) =>
						fail(
							{
								path: context.request.params.path ?? null,
								scope: "root",
							},
							{ status: 404 },
						),
					);
				const memory = await new Cudenix(module).fetch(
					new Request(`http://localhost${path}`, {
						headers: { origin: GOOD },
					}),
				);

				await using server = serveApp(module);

				const served = await rawRequest(
					server.port,
					path as `/${string}`,
					{ origin: GOOD },
				);

				for (const { body, headers, status } of [
					{
						body: await memory.bytes(),
						headers: memory.headers,
						status: memory.status,
					},
					served,
				]) {
					expect(status).toBe(404);
					expect(headers.get("access-control-allow-origin")).toBe(
						GOOD,
					);
					expect(JSON.parse(new TextDecoder().decode(body))).toEqual({
						path: segments,
						scope,
					});
				}
			},
		);
	});

	describe("errors", () => {
		it.each([
			["allowHeaders", { allowHeaders: ["x-a\r\nx-b: 1"] }],
			["allowMethods", { allowMethods: ["GET\0" as "GET"] }],
			["exposeHeaders", { exposeHeaders: ["x-\u0100"] }],
		] as const)(
			"should reject an invalid %s when cors is created, not per request",
			(_, options) => {
				expect(() => cors(options)).toThrow(TypeError);
			},
		);

		it.each([600.5, 86_400 / 7, -1, -0.5, Number.NaN, Infinity, 1e21])(
			"should reject a maxAge of %p, which a browser would ignore for its 5 s default, when cors is created",
			(maxAge) => {
				expect(() => cors({ maxAge })).toThrow(
					new TypeError(
						`cors: maxAge ${String(maxAge)} is not a whole number of seconds`,
					),
				);
			},
		);

		it.each([0, 600, Number.MAX_SAFE_INTEGER])(
			"should send a maxAge of %p as delta-seconds",
			async (maxAge) => {
				const response = await call(
					createApp(cors({ maxAge, origin: [GOOD] })),
					"/data",
					preflight(GOOD),
				);

				expect(response.headers.get("access-control-max-age")).toBe(
					String(maxAge),
				);
			},
		);

		it.each([
			"https://app.example/",
			"https://APP.example",
			"https://app.example:443",
			"*.example",
			"null",
			"file://",
			"chrome-extension://abc/",
			"",
		])(
			"should reject the origin %p that a browser never sends when cors is created",
			(origin) => {
				expect(() => cors({ origin })).toThrow(TypeError);
				expect(() => cors({ origin: [GOOD, origin] })).toThrow(
					TypeError,
				);
			},
		);

		it.each([
			"http://localhost:3000",
			"http://[::1]:8080",
			"https://xn--bcher-kva.example",
			"capacitor://localhost",
			"chrome-extension://abc",
		])("should grant the serialized origin %p", async (origin) => {
			for (const option of [origin, [origin]]) {
				const response = await call(
					createApp(cors({ origin: option })),
					"/data",
					{ headers: { origin } },
				);

				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe(origin);
			}
		});

		it("should trim option values once, as Headers does", async () => {
			const app = createApp(
				cors({ allowHeaders: [" x-a"], exposeHeaders: ["x-b\t"] }),
			);
			const response = await call(
				app,
				"/data",
				preflight(GOOD, { "access-control-request-headers": "x-a" }),
			);
			const simple = await call(app, "/data", {
				headers: { origin: GOOD },
			});

			expect(response.headers.get("access-control-allow-headers")).toBe(
				"x-a",
			);
			expect(simple.headers.get("access-control-expose-headers")).toBe(
				"x-b",
			);
		});

		it("should replace a header staged before it and merge a staged vary", async () => {
			const app = new Cudenix(
				new Module()
					.middleware((context, next) => {
						context.response.headers.set(
							"access-control-allow-origin",
							"https://stale.example",
						);
						context.response.headers.append("vary", "Cookie");

						return next();
					})
					.middleware(cors({ origin: [GOOD] }))
					.route("GET", "/data", () => ok(1)),
			);
			const response = await call(app, "/data", {
				headers: { origin: GOOD },
			});

			expect(response.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
			expect(response.headers.get("vary")).toBe("Cookie, Origin");
		});

		it.each([
			["inside", true],
			["outside", false],
		])(
			"should keep CORS headers on a 500 from a boundary %s cors",
			async (_, boundaryFirst) => {
				const base = boundaryFirst
					? new Module()
							.middleware(boundary)
							.middleware(cors({ origin: [GOOD] }))
					: new Module()
							.middleware(cors({ origin: [GOOD] }))
							.middleware(boundary);
				const app = new Cudenix(
					base.route("GET", "/throws", () => {
						throw new Error("secret");
					}),
				);
				const response = await app.fetch(
					new Request("http://localhost/throws", {
						headers: { origin: GOOD },
					}),
				);

				expect(response.status).toBe(500);
				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe(GOOD);
				expect(await response.text()).not.toContain("secret");
			},
		);

		it("should let a later middleware reject a foreign origin with a 403", async () => {
			const app = new Cudenix(
				new Module()
					.middleware(cors({ origin: [GOOD] }))
					.middleware((context, next) => {
						const origin =
							context.request.raw.headers.get("origin");

						return origin !== null && origin !== GOOD
							? fail("forbidden origin", { status: 403 })
							: next();
					})
					.route("GET", "/data", () => ok(1)),
			);
			const denied = await call(app, "/data", {
				headers: { origin: EVIL },
			});
			const allowed = await call(app, "/data", {
				headers: { origin: GOOD },
			});

			expect([denied.status, allowed.status]).toEqual([403, 200]);
			expect(corsHeaders(denied)).toEqual([]);
		});
	});

	describe("websocket", () => {
		it.each([
			["a foreign", EVIL],
			["an opaque", "null"],
		])(
			"should refuse a websocket upgrade from %s origin with a 403 and not open",
			async (_, origin) => {
				let opened = 0;

				await using server = serveApp(
					createSocketModule(() => {
						opened++;
					}),
				);

				const served = await rawRequest(server.port, "/socket", {
					...HANDSHAKE,
					origin,
				});
				const memory = await call(
					new Cudenix(createSocketModule()),
					"/socket",
					{ headers: { ...HANDSHAKE, origin } },
				);

				for (const response of [served, memory]) {
					expect(response.status).toBe(403);
					expect(response.headers.get("upgrade")).toBeNull();
					expect(corsHeaders(response)).toEqual([]);
					expect(response.headers.get("vary")).toBe("Origin");
				}

				expect(opened).toBe(0);
			},
		);

		it("should refuse a websocket upgrade from a foreign origin before the rest of the chain", async () => {
			const calls: string[] = [];
			const app = new Cudenix(
				new Module()
					.middleware(cors({ origin: [GOOD] }))
					.middleware((_context, next) => {
						calls.push("later");

						return next();
					})
					.ws("/socket", {}),
			);
			const response = await call(app, "/socket", {
				headers: { ...HANDSHAKE, origin: EVIL },
			});

			expect(response.status).toBe(403);
			expect(calls).toEqual([]);
		});

		it.each([
			[
				"an h2c upgrade",
				{ connection: "Upgrade, HTTP2-Settings", upgrade: "h2c" },
			],
			[
				"a websocket upgrade without a Connection token",
				{ upgrade: "websocket" },
			],
		])(
			"should pass %s from a foreign origin on to the route",
			async (_, headers) => {
				const app = new Cudenix(
					new Module()
						.middleware(cors({ origin: [GOOD] }))
						.route("GET", "/items", () => ok("items")),
				);
				const response = await call(app, "/items", {
					headers: { ...headers, origin: EVIL },
				});

				expect(response.status).toBe(200);
			},
		);

		it("should upgrade a websocket without Origin", async () => {
			await using server = serveApp(createSocketModule());

			const response = await rawRequest(server.port, "/socket");

			expect(response.status).toBe(101);
			expect(response.headers.get("vary")).toBe("Origin");
			expect(corsHeaders(response)).toEqual([]);
		});

		it("should send the allowed origin on the 101", async () => {
			await using server = serveApp(createSocketModule());

			const response = await rawRequest(server.port, "/socket", {
				...HANDSHAKE,
				origin: GOOD,
			});

			expect(response.status).toBe(101);
			expect(response.headers.get("upgrade")).toBe("websocket");
			expect(response.headers.get("access-control-allow-origin")).toBe(
				GOOD,
			);
			expect(response.headers.get("vary")).toBe("Origin");
		});

		it("should answer a preflight to a websocket path from cors", async () => {
			await using server = serveApp(createSocketModule());

			const init = preflight(GOOD, {
				"access-control-request-method": "GET",
			});
			const served = await server.fetch("/socket", init);
			const memory = await call(
				new Cudenix(createSocketModule()),
				"/socket",
				init,
			);

			for (const response of [served, memory]) {
				expect(response.status).toBe(204);
				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe(GOOD);
				expect(
					response.headers.get("access-control-allow-methods"),
				).toBe("GET");
				expect(response.headers.get("allow")).toBeNull();
			}
		});

		it("should answer a 426 without CORS headers", async () => {
			await using server = serveApp(createSocketModule());

			const init = { headers: { origin: GOOD } };
			const served = await server.fetch("/socket", init);
			const memory = await call(
				new Cudenix(createSocketModule()),
				"/socket",
				init,
			);

			for (const response of [served, memory]) {
				expect(response.status).toBe(426);
				expect(response.headers.get("upgrade")).toBe("websocket");
				expect(corsHeaders(response)).toEqual([]);
				expect(response.headers.get("vary")).toBeNull();
			}
		});
	});
});
