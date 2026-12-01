import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	spyOn,
} from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import type { ValidatorSchemas } from "@/core/validator";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

import { request } from "../helpers/request";
import { schema, type TestSchema } from "../helpers/schema";
import { appState, serveApp } from "../helpers/serve-app";
import { CLIENT_MODES, serveClient } from "../helpers/serve-client";
import { socketPath } from "../helpers/socket-path";

const BAD = [{ message: "bad" }];

const BAD_ISSUES = [{ message: "bad", path: [] }];

const reject = (
	issues: readonly StandardSchemaV1.Issue[] = BAD,
	async?: "resolved" | "suspended",
): TestSchema<unknown, unknown> =>
	schema({ async, check: () => false, issues });

const countedSchema = (): {
	reads: () => number;
	schema: StandardSchemaV1<Record<string, string>>;
} => {
	const { "~standard": standard } = schema<Record<string, string>>();

	let reads = 0;

	return {
		reads: () => reads,
		schema: {
			get "~standard"() {
				reads++;

				return standard;
			},
		},
	};
};

const queryModule = (
	query: StandardSchemaV1,
	handled: string[] = [],
): AnyModule =>
	new Module()
		.validator({ request: { query } })
		.route("GET", "/a", (context) => {
			handled.push("route");

			return ok(context.request.query);
		});

const vendorIssues = (input: unknown): StandardSchemaV1.Issue[] => {
	const issue = {
		expected: 8n,
		input,
		message: "too short",
		path: [{ input, key: "password" }],
		requirement: /^.{8,}$/u,
	};

	return [issue];
};

const stringLists: StandardSchemaV1<Record<string, string[]>> = {
	"~standard": {
		validate: (value) => {
			const issues: StandardSchemaV1.Issue[] = [];

			for (const [key, items] of Object.entries(
				value as Record<string, unknown[]>,
			)) {
				for (let i = 0; i < items.length; i++) {
					if (typeof items[i] !== "string") {
						issues.push({
							message: "expected string",
							path: [key, i],
						});
					}
				}
			}

			return issues.length === 0
				? { value: value as Record<string, string[]> }
				: { issues };
		},
		vendor: "test",
		version: 1,
	},
};

const vendorModule = (): AnyModule =>
	new Module().route("POST", "/a", () => ok("v1"), {
		validator: {
			request: {
				body: schema({
					check: () => false,
					issues: vendorIssues({ password: "hunter2" }),
				}),
			},
		},
	});
const bodyModule = (handled: string[]): AnyModule =>
	new Module().route(
		"POST",
		"/a",
		() => {
			handled.push("route");

			return ok("v1");
		},
		{ validator: { request: { body: schema() } } },
	);

const signBody = (value: string): string =>
	new Bun.CryptoHasher("sha256", "secret").update(value).digest("base64url");

const JSON_POST = {
	body: JSON.stringify({ v: "body" }),
	headers: { "content-type": "application/json" },
	method: "POST",
};

const readingModule = (read: (raw: Request) => Promise<string>): AnyModule =>
	new Module().middleware(async (context, next) => {
		await read(context.request.raw);

		return next();
	});

const sseHandler = async function* (): AsyncGenerator<{ data: number }> {
	yield { data: 1 };
};

describe("core/validator", () => {
	describe("validation", () => {
		it("should answer 422 with the schema issues and skip the handler", async () => {
			const handled: string[] = [];
			const app = new Cudenix(queryModule(reject(), handled));

			const result = app.fetch(request("/a?a=v1"));

			expect(result).toBeInstanceOf(Response);
			expect((result as Response).status).toBe(422);
			expect(await (result as Response).json()).toEqual({
				query: BAD_ISSUES,
			});
			expect(handled).toEqual([]);
		});

		it("should hand a valid value to the handler without a promise", async () => {
			const query = schema<Record<string, string>>();
			const app = new Cudenix(queryModule(query));

			const result = app.fetch(request("/a?a=v1"));

			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).json()).toEqual({ a: "v1" });
			expect(query.inputs).toEqual([{ a: "v1" }]);
		});

		it("should answer an already resolved schema without a promise", async () => {
			const valid = new Cudenix(
				queryModule(schema({ async: "resolved" })),
			);
			const invalid = new Cudenix(queryModule(reject(BAD, "resolved")));

			const passed = valid.fetch(request("/a?a=v1"));
			const failed = invalid.fetch(request("/a?a=v1"));

			expect(passed).toBeInstanceOf(Response);
			expect(failed).toBeInstanceOf(Response);
			expect(await (passed as Response).json()).toEqual({ a: "v1" });
			expect((failed as Response).status).toBe(422);
			expect(await (failed as Response).json()).toEqual({
				query: BAD_ISSUES,
			});
		});

		it("should answer a suspended schema with a promise", async () => {
			const valid = new Cudenix(
				queryModule(schema({ async: "suspended" })),
			);
			const invalid = new Cudenix(queryModule(reject(BAD, "suspended")));

			const passed = valid.fetch(request("/a?a=v1"));
			const failed = invalid.fetch(request("/a?a=v1"));

			expect(passed).toBeInstanceOf(Promise);
			expect(failed).toBeInstanceOf(Promise);
			const passedResult = await passed;
			const failedResult = await failed;

			expect(await passedResult.json()).toEqual({ a: "v1" });
			expect(failedResult.status).toBe(422);
			expect(await failedResult.json()).toEqual({ query: BAD_ISSUES });
		});

		it("should answer the same through the served fallback", async () => {
			await using server = serveApp(queryModule(reject()));

			const result = await server.fetch("/a?a=v1");

			expect(result.status).toBe(422);
			expect(await result.json()).toEqual({ query: BAD_ISSUES });
		});

		it("should call validate as a method of ~standard", async () => {
			const standard = {
				tag: "method",
				validate(
					this: { tag: string },
					value: unknown,
				): StandardSchemaV1.Result<{ tag: string; value: unknown }> {
					return { value: { tag: this.tag, value } };
				},
				vendor: "test",
				version: 1 as const,
			};
			const app = new Cudenix(
				new Module()
					.validator({
						request: { query: { "~standard": standard } },
					})
					.route("GET", "/a", (context) => ok(context.request.query)),
			);

			const result = await app.fetch(request("/a?a=v1"));

			expect(await result.json()).toEqual({
				tag: "method",
				value: { a: "v1" },
			});
		});
	});

	describe("slots", () => {
		it("should validate headers, query, cookies and params in one validator", async () => {
			const cookies = schema<{ c: string }>();
			const headers = schema<{ "x-a": string }>();
			const params = schema<{ id: string }>();
			const query = schema<{ q: string }>();
			const app = new Cudenix(
				new Module().route(
					"GET",
					"/a/:id",
					({
						request: {
							cookies: c,
							headers: h,
							params: p,
							query: q,
						},
					}) => ok(`${h["x-a"]}:${q.q}:${c.c}:${p.id}`),
					{
						validator: {
							request: { cookies, headers, params, query },
						},
					},
				),
			);

			const result = app.fetch(
				request("/a/1?q=v2", {
					headers: { cookie: "c=v3", "x-a": "v1" },
				}),
			);

			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe("v1:v2:v3:1");
			expect(cookies.inputs).toEqual([{ c: "v3" }]);
			expect(headers.inputs[0]).toMatchObject({ "x-a": "v1" });
			expect(params.inputs).toEqual([{ id: "1" }]);
			expect(query.inputs).toEqual([{ q: "v2" }]);
		});

		it("should carry each schema's issues under its slot", async () => {
			const headerIssues = [{ message: "bad header", path: ["x-a"] }];
			const queryIssues = [
				{ message: "bad query", path: [{ key: "q" }] },
			];
			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							cookies: schema(),
							headers: reject(headerIssues),
							query: reject(queryIssues),
						},
					})
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await app.fetch(request("/a?q=v1"));

			expect(result.status).toBe(422);
			expect(await result.json()).toEqual({
				headers: [{ message: "bad header", path: ["x-a"] }],
				query: [{ message: "bad query", path: ["q"] }],
			});
		});

		it("should report only the failing slot when another slot validates", async () => {
			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							body: schema(),
							query: reject([{ message: "bad-query" }]),
						},
					})
					.route("POST", "/a", () => ok("v1")),
			);

			const result = await app.fetch(request("/a", { method: "POST" }));

			expect(result.status).toBe(422);
			expect(await result.json()).toEqual({
				query: [{ message: "bad-query", path: [] }],
			});
		});

		it("should collect issues across a suspended slot and a later sync slot", async () => {
			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							cookies: reject([{ message: "c" }], "suspended"),
							query: reject([{ message: "q" }]),
						},
					})
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await app.fetch(request("/a"));

			expect(result.status).toBe(422);
			expect(await result.json()).toEqual({
				cookies: [{ message: "c", path: [] }],
				query: [{ message: "q", path: [] }],
			});
		});

		it("should not parse a slot no validator declares", async () => {
			const app = new Cudenix(
				new Module()
					.validator({ request: { query: schema() } })
					.route("GET", "/a", (context) =>
						ok(
							`${typeof (context.request as Record<string, unknown>).cookies}:${typeof (context.request as Record<string, unknown>).headers}`,
						),
					),
			);

			const result = await app.fetch(
				request("/a?a=v1", { headers: { cookie: "c=v1" } }),
			);

			expect(await result.text()).toBe("undefined:undefined");
		});
	});

	describe("issues", () => {
		const post = {
			body: JSON.stringify({ password: "hunter2" }),
			headers: { "content-type": "application/json" },
			method: "POST",
		};

		it("should answer only message and path for vendor issues that carry bigints, regexps and the input", async () => {
			const result = await new Cudenix(vendorModule()).fetch(
				request("/a", post),
			);
			const text = await result.text();

			expect(result.status).toBe(422);
			expect(JSON.parse(text)).toEqual({
				body: [{ message: "too short", path: ["password"] }],
			});
			expect(text).not.toContain("hunter2");
		});

		it("should answer the same over the network", async () => {
			await using server = serveApp(vendorModule());

			const result = await server.fetch("/a", post);

			expect(result.status).toBe(422);
			expect(await result.json()).toEqual({
				body: [{ message: "too short", path: ["password"] }],
			});
		});

		it.each([
			[
				"a long key repeated in every issue",
				{ ["k".repeat(40_000)]: Array.from({ length: 300 }, () => 1) },
			],
			[
				"one issue per element",
				{ k: Array.from({ length: 500_000 }, () => 1) },
			],
		])(
			"should answer a 422 below 128 KiB to a hostile body with %s",
			async (_, body) => {
				const app = new Cudenix(
					new Module().route("POST", "/a", () => ok("v1"), {
						validator: { request: { body: stringLists } },
					}),
				);

				const result = await app.fetch(
					request("/a", {
						body: JSON.stringify(body),
						headers: { "content-type": "application/json" },
						method: "POST",
					}),
				);
				const text = await result.text();
				const issues = (JSON.parse(text) as { body: unknown[] }).body;

				expect(result.status).toBe(422);
				expect(text.length).toBeLessThan(131_072);
				expect(issues.length).toBeGreaterThan(0);
				expect(issues.length).toBeLessThanOrEqual(64);
				expect(issues[0]).toEqual({
					message: "expected string",
					path: [Object.keys(body)[0], 0],
				});
			},
		);
	});

	describe("malformed body", () => {
		const MALFORMED = {
			body: [{ message: "malformed request body", path: [] }],
		};
		const bodies: [string, RequestInit][] = [
			[
				"broken JSON",
				{
					body: "{",
					headers: { "content-type": "application/json" },
					method: "POST",
				},
			],
			[
				"empty JSON",
				{
					body: "",
					headers: { "content-type": "application/json" },
					method: "POST",
				},
			],
			[
				"multipart without a boundary",
				{
					body: "a=1",
					headers: { "content-type": "multipart/form-data" },
					method: "POST",
				},
			],
		];

		let errors: Mock<typeof console.error>;

		beforeEach(() => {
			errors = spyOn(console, "error").mockReturnValue(undefined);
		});

		afterEach(() => {
			errors.mockRestore();
		});

		it.each(bodies)(
			"should answer a typed 400 for %s and skip the handler",
			async (_, init) => {
				const handled: string[] = [];
				const result = await new Cudenix(bodyModule(handled)).fetch(
					request("/a", init),
				);

				expect(result.status).toBe(400);
				expect(await result.json()).toEqual(MALFORMED);
				expect(handled).toEqual([]);
				expect(errors).toHaveBeenCalledTimes(0);
			},
		);

		it.each(bodies)(
			"should answer the same 400 for %s over the network",
			async (_, init) => {
				const handled: string[] = [];

				await using server = serveApp(bodyModule(handled));

				const result = await server.fetch("/a", init);
				const text = await result.text();

				expect(result.status).toBe(400);
				expect(JSON.parse(text)).toEqual(MALFORMED);
				expect(text).not.toContain("at ");
				expect(handled).toEqual([]);
				expect(errors).toHaveBeenCalledTimes(0);
			},
		);

		it("should let the 400 win over the issues of another slot", async () => {
			const app = new Cudenix(
				new Module().route("POST", "/a", () => ok("v1"), {
					validator: { request: { body: schema(), query: reject() } },
				}),
			);

			const result = await app.fetch(request("/a", bodies[0]![1]));

			expect(result.status).toBe(400);
			expect(await result.json()).toEqual(MALFORMED);
		});

		it("should skip later links after a malformed body", async () => {
			const events: string[] = [];
			const app = new Cudenix(
				new Module()
					.validator({ request: { body: schema() } })
					.middleware((_, next) => {
						events.push("middleware");

						return next();
					})
					.route("POST", "/a", () => ok("v1"), {
						validator: { request: { body: schema() } },
					}),
			);

			const result = await app.fetch(request("/a", bodies[0]![1]));

			expect(result.status).toBe(400);
			expect(events).toEqual([]);
		});

		it("should build a new 400 content for every request", async () => {
			const seen: unknown[] = [];
			const app = new Cudenix(
				new Module()
					.middleware(async (context, next) => {
						const done = await next();

						const content = context.response.content as {
							content: { body: unknown[] };
						};

						seen.push(content.content);
						content.content.body.push("tampered");

						return done;
					})
					.validator({ request: { body: schema() } })
					.route("POST", "/a", () => ok("v1")),
			);

			const first = await app.fetch(request("/a", bodies[0]![1]));
			const second = await app.fetch(request("/a", bodies[0]![1]));

			const tampered = { body: [...MALFORMED.body, "tampered"] };

			expect(await first.json()).toEqual(tampered);
			expect(await second.json()).toEqual(tampered);
			expect(seen[0]).not.toBe(seen[1]);
		});

		it("should keep a throw from the body schema an error, not a 400", async () => {
			const thrown = new Error("schema");
			const app = new Cudenix(
				new Module()
					.middleware(async (_, next) => {
						try {
							return await next();
						} catch (error) {
							return fail(String(error === thrown), {
								status: 500,
							});
						}
					})
					.route("POST", "/a", () => ok("v1"), {
						validator: {
							request: {
								body: schema({
									map: () => {
										throw thrown;
									},
								}),
							},
						},
					}),
			);

			const result = await app.fetch(
				request("/a", {
					body: "{}",
					headers: { "content-type": "application/json" },
					method: "POST",
				}),
			);

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("true");
		});
	});

	describe("body already read", () => {
		const READ_TWICE =
			"request body was already read; clone the request before reading it";

		let errors: Mock<typeof console.error>;

		beforeEach(() => {
			errors = spyOn(console, "error").mockReturnValue(undefined);
		});

		afterEach(() => {
			errors.mockRestore();
		});

		it("should throw to the guard when a middleware read the raw body without cloning it", async () => {
			const handled: string[] = [];
			const app = new Cudenix(
				readingModule((raw) => raw.text()).route(
					"POST",
					"/a",
					() => {
						handled.push("route");

						return ok("v1");
					},
					{ validator: { request: { body: schema() } } },
				),
			);

			const result = await app.fetch(request("/a", JSON_POST));

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("");
			expect(handled).toEqual([]);
			expect(errors).toHaveBeenCalledTimes(1);
			expect((errors.mock.calls[0]![0] as Error).message).toBe(
				READ_TWICE,
			);
		});

		it("should hand the error to a boundary as any other throw", async () => {
			const caught: unknown[] = [];
			const app = new Cudenix(
				new Module()
					.middleware(async (_, next) => {
						try {
							return await next();
						} catch (error) {
							caught.push(error);

							return fail("boom", { status: 500 });
						}
					})
					.use(
						readingModule((raw) => raw.text()).route(
							"POST",
							"/a",
							() => ok("v1"),
							{ validator: { request: { body: schema() } } },
						),
					),
			);

			const result = await app.fetch(request("/a", JSON_POST));

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("boom");
			expect((caught[0] as Error).message).toBe(READ_TWICE);
			expect(errors).toHaveBeenCalledTimes(0);
		});

		it("should parse the body after a middleware that read a clone", async () => {
			const body = schema();
			const app = new Cudenix(
				readingModule((raw) => raw.clone().text()).route(
					"POST",
					"/a",
					() => ok("v1"),
					{ validator: { request: { body } } },
				),
			);

			const result = await app.fetch(request("/a", JSON_POST));

			expect(result.status).toBe(200);
			expect(body.inputs).toEqual([{ v: "body" }]);
		});

		it("should throw the same for a body slot repeated across validators", async () => {
			const app = new Cudenix(
				readingModule((raw) => raw.text())
					.validator({ request: { body: schema() } })
					.route("POST", "/a", () => ok("v1"), {
						validator: { request: { body: schema() } },
					}),
			);

			const result = await app.fetch(request("/a", JSON_POST));

			expect(result.status).toBe(500);
			expect((errors.mock.calls[0]![0] as Error).message).toBe(
				READ_TWICE,
			);
		});
	});

	describe("request patterns", () => {
		it("should check a signature over the raw body before the validator parses it", async () => {
			const app = new Cudenix(
				new Module()
					.store(async (context) => {
						const { raw } = context.request;
						const text = await raw.clone().text();

						return raw.headers.get("x-signature") === signBody(text)
							? { text }
							: fail("bad signature", { status: 401 });
					})
					.route(
						"POST",
						"/hook",
						(context) =>
							ok({
								parsed: context.request.body,
								raw: context.store.text,
							}),
						{
							validator: {
								request: { body: schema<{ event: string }>() },
							},
						},
					),
			);
			const payload = '{"event":"paid"}';
			const headers = { "content-type": "application/json" };

			const signed = await app.fetch(
				request("/hook", {
					body: payload,
					headers: { ...headers, "x-signature": signBody(payload) },
					method: "POST",
				}),
			);
			const tampered = await app.fetch(
				request("/hook", {
					body: payload,
					headers: { ...headers, "x-signature": "nope" },
					method: "POST",
				}),
			);

			expect(await signed.json()).toEqual({
				parsed: { event: "paid" },
				raw: payload,
			});
			expect(tampered.status).toBe(401);
		});

		it("should limit one route's body below the server limit with a middleware", async () => {
			const parsed: unknown[] = [];
			const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;

			try {
				await using server = serveApp(
					new Module()
						.middleware((context, next) => {
							const length =
								context.request.raw.headers.get(
									"content-length",
								);

							return length === null ||
								Number.parseInt(length, 10) > 16
								? fail("too large", { status: 413 })
								: next();
						})
						.route(
							"POST",
							"/small",
							(context) => {
								parsed.push(context.request.body);

								return ok("v1");
							},
							{ validator: { request: { body: schema() } } },
						),
					{ listen: { maxRequestBodySize: 1024, unix } },
				);

				expect(server.port).toBeUndefined();

				const post = (size: number): Promise<Response> =>
					fetch("http://localhost/small", {
						body: "x".repeat(size),
						method: "POST",
						unix,
					});

				const small = await post(8);
				const large = await post(32);
				const huge = await post(4096);

				expect(small.status).toBe(200);
				expect(large.status).toBe(413);
				expect(huge.status).toBe(413);
				expect(parsed).toHaveLength(1);
			} finally {
				await rm(unix, { force: true });
			}
		});

		it("should keep the url, method, headers and abort signal when a middleware replaces request.raw with new Request(raw, { body })", async () => {
			const aborter = new AbortController();
			const seen = Promise.withResolvers<Request>();
			const app = new Cudenix(
				new Module()
					.middleware((context, next) => {
						const { raw } = context.request;

						context.request.raw = new Request(raw, {
							body: raw.body?.pipeThrough(new TransformStream()),
							method: raw.method,
						});

						return next();
					})
					.route("POST", "/a", async (context) => {
						seen.resolve(context.request.raw);

						return ok(await context.request.raw.text());
					}),
			);
			const result = await app.fetch(
				new Request("http://localhost/a?b=1", {
					body: "v1",
					headers: { "x-a": "v1" },
					method: "POST",
					signal: aborter.signal,
				}),
			);
			const replaced = await seen.promise;

			expect(await result.text()).toBe("v1");
			expect([
				replaced.url,
				replaced.method,
				replaced.headers.get("x-a"),
			]).toEqual(["http://localhost/a?b=1", "POST", "v1"]);
			expect(replaced.signal.aborted).toBe(false);

			aborter.abort();

			expect(replaced.signal.aborted).toBe(true);
		});

		it("should limit one route's chunked body by counting the bytes it reads", async () => {
			const limit = 16;
			const parsed: unknown[] = [];
			const unix = socketPath();

			try {
				await using server = serveApp(
					new Module()
						.middleware(async (context, next) => {
							const { raw } = context.request;

							let exceeded = false;
							let size = 0;

							context.request.raw = new Request(raw, {
								body: raw.body?.pipeThrough(
									new TransformStream<Uint8Array, Uint8Array>(
										{
											transform(chunk, controller) {
												size += chunk.byteLength;

												if (size > limit) {
													exceeded = true;
													controller.error(
														new RangeError(
															"too large",
														),
													);
												} else {
													controller.enqueue(chunk);
												}
											},
										},
									),
								),
								method: raw.method,
							});

							const done = await next();

							return exceeded
								? fail("too large", { status: 413 })
								: done;
						})
						.route(
							"POST",
							"/small",
							(context) => {
								parsed.push(context.request.body);

								return ok("v1");
							},
							{ validator: { request: { body: schema() } } },
						),
					{ listen: { maxRequestBodySize: 8_388_608, unix } },
				);

				expect(server.port).toBeUndefined();

				const post = (size: number): Promise<Response> =>
					fetch("http://localhost/small", {
						body: new ReadableStream({
							pull(controller) {
								controller.enqueue(
									new TextEncoder().encode("x".repeat(size)),
								);
								controller.close();
							},
						}),
						headers: { "content-type": "text/plain" },
						method: "POST",
						unix,
					});

				const small = await post(8);
				const large = await post(4096);

				expect(small.status).toBe(200);
				expect(large.status).toBe(413);
				expect(await large.text()).toBe("too large");
				expect(parsed).toEqual(["xxxxxxxx"]);
			} finally {
				await rm(unix, { force: true });
			}
		});
	});

	describe("transformation", () => {
		it("should hand the schema output to the handler", async () => {
			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							query: schema<{ n: number }, { n: string }>({
								map: ({ n }) => ({ n: Number(n) + 1 }),
							}),
						},
					})
					.route("GET", "/a", (context) => ok(context.request.query)),
			);

			const result = await app.fetch(request("/a?n=1"));

			expect(await result.json()).toEqual({ n: 2 });
		});

		it("should validate the raw slot in each validator and merge the outputs", async () => {
			const first = schema<{ n: string; tenant: string }>({
				map: ({ n }) => ({ n: `${n}!`, tenant: "t1" }),
			});
			const second = schema<{ n: string; page: number }, { n: string }>({
				map: ({ n }) => ({ n: `${n}?`, page: 2 }),
			});
			const app = new Cudenix(
				new Module()
					.validator({ request: { query: first } })
					.route(
						"GET",
						"/a",
						(context) => ok(context.request.query),
						{ validator: { request: { query: second } } },
					),
			);

			const result = await app.fetch(request("/a?n=v1"));

			expect(await result.json()).toEqual({
				n: "v1?",
				page: 2,
				tenant: "t1",
			});
			expect(first.inputs).toEqual([{ n: "v1" }]);
			expect(second.inputs).toEqual([{ n: "v1" }]);
		});

		it("should hand each of two validators sharing one schema the raw slot", async () => {
			const counter = schema<{ n: number }, { n?: number } | undefined>({
				map: (value) => ({ n: (value?.n ?? 0) + 1 }),
			});
			const app = new Cudenix(
				new Module()
					.validator({ request: { body: counter } })
					.validator({ request: { body: counter } })
					.route("POST", "/a", (context) =>
						ok(`${context.request.body.n}`),
					),
			);

			const result = await app.fetch(request("/a", { method: "POST" }));

			expect(await result.text()).toBe("1");
			expect(counter.inputs).toEqual([undefined, undefined]);
		});

		it("should let the later validator win on arrays and scalars", async () => {
			const array = schema<number[], unknown>({ map: () => [1, 2] });
			const later = schema<number[], unknown>({ map: () => [3] });
			const scalar = schema<string, unknown>({ map: () => "first" });
			const object = schema<{ v: string }, unknown>({
				map: () => ({ v: "second" }),
			});
			const app = new Cudenix(
				new Module()
					.validator({ request: { body: array, query: scalar } })
					.route(
						"POST",
						"/a",
						(context) =>
							ok({
								body: context.request.body,
								query: context.request.query,
							}),
						{
							validator: {
								request: { body: later, query: object },
							},
						},
					),
			);

			const result = await app.fetch(
				request("/a", {
					body: JSON.stringify([0]),
					headers: { "content-type": "application/json" },
					method: "POST",
				}),
			);

			expect(await result.json()).toEqual({
				body: [3],
				query: { v: "second" },
			});
			expect(later.inputs).toEqual([[0]]);
		});

		it("should merge into a null-prototype output and skip class instances", async () => {
			const bare = Object.assign(Object.create(null) as object, {
				a: "v1",
			});
			const first = schema<object, unknown>({ map: () => bare });
			const second = schema<object, unknown>({
				map: () => ({ b: "v2" }),
			});
			const dated = schema<Date, unknown>({ map: () => new Date(0) });
			const after = schema<object, unknown>({ map: () => ({ c: "v3" }) });
			const app = new Cudenix(
				new Module()
					.validator({ request: { cookies: dated, query: first } })
					.route(
						"GET",
						"/a",
						(context) =>
							ok({
								cookies: context.request.cookies,
								query: context.request.query,
							}),
						{
							validator: {
								request: { cookies: after, query: second },
							},
						},
					),
			);

			const result = await app.fetch(request("/a"));

			expect(await result.json()).toEqual({
				cookies: { c: "v3" },
				query: { a: "v1", b: "v2" },
			});
		});

		it.each([null, 1, "text"])(
			"should keep the later output when the earlier one is %p",
			async (earlier) => {
				const app = new Cudenix(
					new Module()
						.validator({
							request: {
								query: schema<unknown, unknown>({
									map: () => earlier,
								}),
							},
						})
						.route(
							"GET",
							"/a",
							(context) => ok({ query: context.request.query }),
							{
								validator: {
									request: {
										query: schema<object, unknown>({
											map: () => ({ a: "v1" }),
										}),
									},
								},
							},
						),
				);

				const result = await app.fetch(request("/a"));

				expect(result.status).toBe(200);
				expect(await result.json()).toEqual({ query: { a: "v1" } });
			},
		);

		it("should show a middleware between two validators the first output", async () => {
			const seen: unknown[] = [];
			const first = schema<{ a: string }, unknown>({
				map: () => ({ a: "v1" }),
			});
			const second = schema<{ b: string }, unknown>({
				async: "suspended",
				map: () => ({ b: "v2" }),
			});
			const app = new Cudenix(
				new Module()
					.validator({ request: { query: first } })
					.middleware((context, next) => {
						seen.push({ ...context.request.query });

						return next();
					})
					.route(
						"GET",
						"/a",
						(context) => ok(context.request.query),
						{ validator: { request: { query: second } } },
					),
			);

			const result = await app.fetch(request("/a?raw=1"));

			expect(await result.json()).toEqual({ a: "v1", b: "v2" });
			expect(seen).toEqual([{ a: "v1" }]);
			expect(second.inputs).toEqual([{ raw: "1" }]);
		});

		it("should 422 when the later validator rejects the raw slot", async () => {
			const first = schema<{ a: string }, unknown>({
				map: () => ({ a: "v1" }),
			});
			const app = new Cudenix(
				new Module()
					.validator({ request: { query: first } })
					.route("GET", "/a", () => ok("v1"), {
						validator: {
							request: { query: reject(BAD, "suspended") },
						},
					}),
			);

			const result = await app.fetch(request("/a?raw=1"));

			expect(result.status).toBe(422);
			expect(await result.json()).toEqual({ query: BAD_ISSUES });
		});

		it("should merge a repeated slot across a group and its route", async () => {
			const tenant = schema<{ tenant: string }, unknown>({
				map: () => ({ tenant: "t1" }),
			});
			const page = schema<{ page: string }, unknown>({
				map: () => ({ page: "p1" }),
			});
			const app = new Cudenix(
				new Module().group(
					(module) =>
						module
							.validator({ request: { query: tenant } })
							.route(
								"GET",
								"/a",
								(context) => ok(context.request.query),
								{ validator: { request: { query: page } } },
							),
					{ prefix: "/g" },
				),
			);

			const result = await app.fetch(request("/g/a?raw=1"));

			expect(await result.json()).toEqual({ page: "p1", tenant: "t1" });
			expect(tenant.inputs).toEqual([{ raw: "1" }]);
			expect(page.inputs).toEqual([{ raw: "1" }]);
		});

		it("should merge a repeated slot across a used module and its route", async () => {
			const tenant = schema<{ tenant: string }, unknown>({
				map: () => ({ tenant: "t1" }),
			});
			const page = schema<{ page: string }, unknown>({
				map: () => ({ page: "p1" }),
			});
			const app = new Cudenix(
				new Module()
					.use(
						new Module().validator({
							request: { headers: tenant },
						}),
					)
					.route(
						"GET",
						"/a",
						(context) => ok(context.request.headers),
						{ validator: { request: { headers: page } } },
					),
			);

			const result = await app.fetch(
				request("/a", { headers: { "x-raw": "1" } }),
			);

			expect(await result.json()).toEqual({ page: "p1", tenant: "t1" });
			expect(page.inputs[0]).toMatchObject({ "x-raw": "1" });
		});

		it("should validate repeated params against the raw params", async () => {
			const first = schema<{ id: number }, { id: string }>({
				map: ({ id }) => ({ id: Number(id) }),
			});
			const second = schema<{ slug: string }, { id: string }>({
				map: ({ id }) => ({ slug: `s${id}` }),
			});
			const module = new Module()
				.validator({ request: { params: first } })
				.route(
					"GET",
					"/a/:id",
					(context) => ok(context.request.params),
					{ validator: { request: { params: second } } },
				);
			const app = new Cudenix(module);

			const result = await app.fetch(request("/a/7"));

			await using server = serveApp(module);

			const served = await server.fetch("/a/8");

			expect(await result.json()).toEqual({ id: 7, slug: "s7" });
			expect(await served.json()).toEqual({ id: 8, slug: "s8" });
			expect(second.inputs).toEqual([{ id: "7" }, { id: "8" }]);
		});

		it("should merge repeated params when the path declares none", async () => {
			const first = schema<{ a: string }, unknown>({
				map: () => ({ a: "v1" }),
			});
			const second = schema<{ b: string }, unknown>({
				map: () => ({ b: "v2" }),
			});
			const app = new Cudenix(
				new Module()
					.validator({ request: { params: first } })
					.route(
						"GET",
						"/a",
						(context) => ok(context.request.params),
						{ validator: { request: { params: second } } },
					),
			);

			const result = await app.fetch(request("/a"));

			expect(await result.json()).toEqual({ a: "v1", b: "v2" });
			expect(second.inputs).toEqual([{}]);
		});

		it("should expose the output to a later store", async () => {
			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							body: schema<{ v: string }>({
								map: () => ({ v: "parsed" }),
							}),
						},
					})
					.store((context) => ({ seen: context.request.body.v }))
					.route("POST", "/a", (context) => ok(context.store.seen)),
			);

			const result = await app.fetch(request("/a", { method: "POST" }));

			expect(await result.text()).toBe("parsed");
		});

		it("should expose the output to a later middleware", async () => {
			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							body: schema<{ v: string }>({
								map: () => ({ v: "parsed" }),
							}),
						},
					})
					.middleware((context) => ok(context.request.body.v))
					.route("POST", "/a", () => ok("unreached")),
			);

			const result = await app.fetch(request("/a", { method: "POST" }));

			expect(await result.text()).toBe("parsed");
		});
	});

	describe("body", () => {
		it("should parse the body and hand it to the schema", async () => {
			await using server = serveApp(
				new Module()
					.validator({ request: { body: schema() } })
					.route("POST", "/a", (context) => ok(context.request.body)),
			);

			const result = await server.fetch("/a", {
				body: JSON.stringify({ v: "hi" }),
				headers: { "content-type": "application/json" },
				method: "POST",
			});

			expect(await result.json()).toEqual({ v: "hi" });
		});

		it("should parse the body once across a module and a route validator", async () => {
			let raw: Request | undefined;

			const first = schema<{ n: number }>({ map: () => ({ n: 1 }) });
			const second = schema<{ n: number }>();
			const app = new Cudenix(
				new Module().validator({ request: { body: first } }).route(
					"POST",
					"/a",
					(context) => {
						raw = context.request.raw;

						return ok(context.request.body);
					},
					{ validator: { request: { body: second } } },
				),
			);

			const result = await app.fetch(
				request("/a", {
					body: JSON.stringify({ v: "body" }),
					headers: { "content-type": "application/json" },
					method: "POST",
				}),
			);

			expect(await result.json()).toEqual({ n: 1, v: "body" });
			expect(first.inputs).toEqual([{ v: "body" }]);
			expect(second.inputs).toEqual([{ v: "body" }]);
			expect(raw!.bodyUsed).toBe(true);
		});

		it("should keep the parsed body on request.body for an outer middleware after an invalid body", async () => {
			let seen: unknown;

			const app = new Cudenix(
				new Module()
					.middleware(async (context, next) => {
						const done = await next();

						seen = (context.request as { body?: unknown }).body;

						return done;
					})
					.route("POST", "/a", () => ok("v1"), {
						validator: {
							request: {
								body: schema<{ name: string }>({
									check: (value) =>
										typeof (value as { name: unknown })
											.name === "string",
								}),
							},
						},
					}),
			);

			const result = await app.fetch(
				request("/a", {
					body: JSON.stringify({ name: 1 }),
					headers: { "content-type": "application/json" },
					method: "POST",
				}),
			);

			expect(result.status).toBe(422);
			expect(seen).toEqual({ name: 1 });
		});

		it.each(CLIENT_MODES)(
			"should take an ArrayBuffer body there and back through client(%s)",
			async (mode) => {
				await using served = serveClient(
					mode,
					new Module().route(
						"POST",
						"/bytes",
						(context) =>
							ok([...new Uint8Array(context.request.body)]),
						{
							validator: {
								request: {
									body: schema<ArrayBuffer>({
										check: (value) =>
											value instanceof ArrayBuffer,
									}),
								},
							},
						},
					),
				);

				const sent = await served.api.bytes.post({
					body: new Uint8Array([1, 2, 255]).buffer,
				});
				const empty = await served.api.bytes.post({
					body: new ArrayBuffer(0),
				});

				expect(sent.status).toBe(200);
				expect(sent.content).toEqual([1, 2, 255]);
				expect(empty.status).toBe(422);
			},
		);
	});

	describe("~standard", () => {
		it("should read ~standard once per key and link, not per request or app", async () => {
			const counted = countedSchema();
			const module = new Module()
				.validator({
					request: { cookies: counted.schema, query: counted.schema },
				})
				.route("GET", "/a", () => ok("a"))
				.route("GET", "/b", () => ok("b"))
				.route("GET", "/c", () => ok("c"), {
					validator: { request: { query: counted.schema } },
				});

			expect(counted.reads()).toBe(3);

			const app = new Cudenix(module).compile();

			expect(counted.reads()).toBe(3);

			for (const path of ["/a", "/b", "/c", "/a", "/b", "/c"]) {
				const result = await app.fetch(request(path));

				expect(result.status).toBe(200);
			}

			expect(counted.reads()).toBe(3);

			new Cudenix(module).compile();

			expect(counted.reads()).toBe(3);
		});
	});

	describe("declaration", () => {
		it("should throw on an unknown validator key where it is declared", () => {
			const message =
				'validator key "form" must be one of body, cookies, headers, params, query';
			const form = { form: schema() } as unknown as ValidatorSchemas;

			expect(() => new Module().validator({ request: form })).toThrow(
				message,
			);
			expect(() =>
				new Module().route("GET", "/a", () => ok("v1"), {
					validator: { request: form },
				}),
			).toThrow(message);
			expect(() =>
				new Module().sse("GET", "/a", sseHandler, {
					validator: { request: form },
				}),
			).toThrow(message);
			expect(() =>
				new Module().ws(
					"/a",
					{},
					{ validator: { request: form as never } },
				),
			).toThrow(message);
		});

		it("should throw on a schema outside validator.request or an unknown route option where it is declared", () => {
			const body = { body: schema() } as never;
			const inner =
				'validator option "body" must be under validator.request';

			expect(() => new Module().validator(body)).toThrow(inner);
			expect(() =>
				new Module().route("POST", "/a", () => ok("v1"), {
					validator: body,
				}),
			).toThrow(inner);
			expect(() =>
				new Module().sse("POST", "/a", sseHandler, { validator: body }),
			).toThrow(inner);
			expect(() =>
				new Module().ws(
					"/a",
					{},
					{ validator: { query: schema() } as never },
				),
			).toThrow(
				'validator option "query" must be under validator.request',
			);
			expect(() =>
				new Module().validator({ requests: {} } as never),
			).toThrow(
				'validator option "requests" must be request or response',
			);
			expect(() =>
				new Module().route("POST", "/a", () => ok("v1"), {
					validators: { request: body },
				} as never),
			).toThrow('route option "validators" must be validator');
			expect(() =>
				new Module().route("POST", "/a", () => ok("v1"), {
					validator: { body: undefined, request: undefined },
					validators: undefined,
				} as never),
			).not.toThrow();
		});

		it("should throw on a value that is not a Standard Schema where it is declared", () => {
			const message = 'validator "query" must be a Standard Schema';

			for (const value of [
				{ v: "" },
				null,
				{ "~standard": {} },
				Object.assign(() => undefined, {
					"~standard": { vendor: "test", version: 1 },
				}),
			]) {
				const query = value as unknown as StandardSchemaV1;

				expect(() =>
					new Module().validator({ request: { query } }),
				).toThrow(message);
				expect(() =>
					new Module().route("GET", "/a", () => ok("v1"), {
						validator: { request: { query } },
					}),
				).toThrow(message);
				expect(() =>
					new Module().sse("GET", "/a", sseHandler, {
						validator: { request: { query } },
					}),
				).toThrow(message);
				expect(() =>
					new Module().ws(
						"/a",
						{},
						{ validator: { request: { query } } },
					),
				).toThrow(message);
			}
		});

		it("should throw without a route after the validator, from the user's call", () => {
			let thrown: unknown;

			try {
				new Module().validator({
					request: { headers: {} as unknown as StandardSchemaV1 },
				});
			} catch (error) {
				thrown = error;
			}

			expect(thrown).toBeInstanceOf(Error);
			expect((thrown as Error).message).toBe(
				'validator "headers" must be a Standard Schema',
			);
			expect((thrown as Error).stack).toContain("validator.test.ts");
			expect((thrown as Error).stack).not.toContain("compile.ts");
		});

		it("should accept a callable Standard Schema", async () => {
			const query = Object.assign(() => undefined, schema());
			const app = new Cudenix(
				new Module().route(
					"GET",
					"/a",
					(context) => ok(context.request.query),
					{ validator: { request: { query } } },
				),
			);
			const result = await app.fetch(request("/a?a=v1"));

			expect(await result.json()).toEqual({ a: "v1" });
		});

		it("should ignore a schema key whose value is undefined", async () => {
			const optional = undefined as StandardSchemaV1 | undefined;
			const app = new Cudenix(
				new Module()
					.validator({ request: { body: optional, query: schema() } })
					.validator({ request: { cookies: optional } })
					.route(
						"POST",
						"/a",
						(context) => ok(context.request.query),
						{ validator: { request: { headers: optional } } },
					),
			);
			const result = await app.fetch(
				request("/a?a=v1", { method: "POST" }),
			);

			expect(result.status).toBe(200);
			expect(await result.json()).toEqual({ a: "v1" });
			expect(
				appState(app.compile()).methods.POST!.endpoints[0]!.chain,
			).toEqual([expect.objectContaining({ keys: ["query"] })]);
		});
	});

	describe("empty validators", () => {
		it("should drop a validator without keys from the bound chain", async () => {
			const query = schema();
			const app = new Cudenix(
				new Module()
					.validator({ request: {} })
					.validator({ request: { query } })
					.validator({ request: {} })
					.route("GET", "/a", () => ok("v1")),
			).compile();

			const { chain } = appState(app).methods.GET!.endpoints[0]!;
			const result = app.fetch(request("/a?a=v1"));

			expect(chain).toHaveLength(1);
			expect(chain[0]).toMatchObject({
				keys: ["query"],
				standards: { query: query["~standard"] },
				type: "VALIDATOR",
			});
			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe("v1");
		});

		it("should keep a static route prebuilt when its validator has no keys", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", ok("v1"), {
					validator: { request: {} },
				}),
			).compile();

			const endpoint = appState(app).methods.GET!.endpoints[0]!;
			const result = app.fetch(request("/a"));

			expect(endpoint.chain).toEqual([]);
			expect(endpoint.response).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe("v1");
		});
	});

	describe("per-route validator", () => {
		it("should validate through the route's own validator option", async () => {
			await using server = serveApp(
				new Module().route(
					"GET",
					"/a",
					(context) => ok(context.request.query.v),
					{
						validator: {
							request: {
								query: schema<{ v: string }>({
									map: () => ({ v: "routeval" }),
								}),
							},
						},
					},
				),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("routeval");
		});

		it("should 422 through the route's own validator option on failure", async () => {
			await using server = serveApp(
				new Module().route("POST", "/a", () => ok("v1"), {
					validator: { request: { body: reject() } },
				}),
			);

			const result = await server.fetch("/a", { method: "POST" });

			expect(result.status).toBe(422);
			expect(await result.json()).toEqual({ body: BAD_ISSUES });
		});
	});

	describe("failure", () => {
		it("should skip a later store and the handler when validation fails", async () => {
			const events: string[] = [];

			const app = new Cudenix(
				new Module()
					.validator({ request: { body: reject() } })
					.store(() => {
						events.push("store");

						return { a: "v1" };
					})
					.route("POST", "/a", () => {
						events.push("route");

						return ok("v1");
					}),
			);

			const result = await app.fetch(request("/a", { method: "POST" }));

			expect(result.status).toBe(422);
			expect(events).toEqual([]);
		});
	});

	describe("scoping", () => {
		it("should not apply a module validator to routes declared before it", async () => {
			const app = new Cudenix(
				new Module()
					.route("POST", "/a", () => ok("v1"))
					.validator({ request: { body: reject() } })
					.route("POST", "/b", () => ok("v2")),
			);

			const before = await app.fetch(request("/a", { method: "POST" }));
			const after = await app.fetch(request("/b", { method: "POST" }));

			expect(before.status).toBe(200);
			expect(await before.text()).toBe("v1");
			expect(after.status).toBe(422);
		});

		it("should keep a group validator scoped to the group", async () => {
			const app = new Cudenix(
				new Module()
					.group(
						(module) =>
							module
								.validator({ request: { body: reject() } })
								.route("POST", "/a", () => ok("v1")),
						{ prefix: "/v1" },
					)
					.route("POST", "/b", () => ok("v2")),
			);

			const grouped = await app.fetch(
				request("/v1/a", { method: "POST" }),
			);
			const sibling = await app.fetch(request("/b", { method: "POST" }));

			expect(grouped.status).toBe(422);
			expect(sibling.status).toBe(200);
			expect(await sibling.text()).toBe("v2");
		});

		it("should apply a used module's validator to its own routes", async () => {
			const app = new Cudenix(
				new Module().use(
					new Module()
						.validator({ request: { body: reject() } })
						.route("POST", "/a", () => ok("v1")),
				),
			);

			const result = await app.fetch(request("/a", { method: "POST" }));

			expect(result.status).toBe(422);
		});

		it("should apply a used module's validator to a sibling route declared after the use", async () => {
			const app = new Cudenix(
				new Module()
					.route("POST", "/a", () => ok("v1"))
					.use(
						new Module().validator({ request: { body: reject() } }),
					)
					.route("POST", "/b", () => ok("v2")),
			);

			const before = await app.fetch(request("/a", { method: "POST" }));
			const after = await app.fetch(request("/b", { method: "POST" }));

			expect(before.status).toBe(200);
			expect(await before.text()).toBe("v1");
			expect(after.status).toBe(422);
		});
	});
});
