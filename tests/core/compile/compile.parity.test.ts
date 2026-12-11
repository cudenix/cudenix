import { describe, expect, it } from "bun:test";

import type { AnyModule } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { Module } from "@/index";
import { parseQuery } from "@/utils/urls/parse-query";

import { compareRouters, type ParityResult } from "../../helpers/compare-routers";
import { rawRouters } from "../../helpers/raw-routers";
import { appState, serveApp } from "../../helpers/serve-app";

const expectSameResult = (result: ParityResult): void => {
	expect(result.native).toEqual(result.direct);
};

const once = async function* (): AsyncGenerator<string> {
	yield "once";
};

describe("core/compile/compile", () => {
	describe("shared native grammar", () => {
		it("should resolve static, param, rest, query, and precedence identically", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/static", () => ok("static"))
					.route("GET", "/param/:id", () => ok("param"))
					.route("GET", "/wild/...rest", () => ok("wild"))
					.route("GET", "/priority/...rest", () => ok("wild-priority"))
					.route("GET", "/priority/:id", () => ok("param-priority"))
					.route("GET", "/priority/fixed", () => ok("static-priority")),
			);

			for (const [path, expected, serverFallbackCalls] of [
				["/static", "static", 0],
				["/static?q=1", "static", 0],
				["/param/1", "param", 0],
				["/wild/a/b", "wild", 1],
				["/priority/fixed", "static-priority", 0],
				["/priority/value", "param-priority", 0],
				["/priority/a/b", "wild-priority", 1],
			] as const) {
				const result = await compareRouters(server, path);

				expectSameResult(result);
				expect(result.native.body).toBe(expected);
				expect(result.serverFallbackCalls).toBe(serverFallbackCalls);
			}
		});

		it("should resolve methods identically", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/method", () => ok("get"))
					.route("POST", "/method", () => ok("post"))
					.route("PUT", "/method", () => ok("put"))
					.route("PATCH", "/method", () => ok("patch"))
					.route("DELETE", "/method", () => ok("delete"))
					.route("OPTIONS", "/method", () => ok("options")),
			);

			for (const [method, expected] of [
				["GET", "get"],
				["POST", "post"],
				["PUT", "put"],
				["PATCH", "patch"],
				["DELETE", "delete"],
				["OPTIONS", "options"],
			] as const) {
				const result = await compareRouters(server, "/method", { method });

				expectSameResult(result);
				expect(result.native.body).toBe(expected);
				expect(result.serverFallbackCalls).toBe(0);
			}
		});

		it("should resolve a static with a colon inside a segment as a literal, as Bun does", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/opens/09:30", () => ok("static"))
					.route("GET", "/files/:name/meta:x", (context) => ok(context.request.params))
					.route("POST", "/v1/:shelf/books:batchGet", (context) =>
						ok(context.request.params),
					)
					.route("GET", "/:id/v:id", (context) => ok(context.request.params)),
			);

			for (const [method, path, body] of [
				["GET", "/opens/09:30", "static"],
				["GET", "/files/report/meta:x", '{"name":"report"}'],
				["POST", "/v1/s1/books:batchGet", '{"shelf":"s1"}'],
				["GET", "/7/v:id", '{"id":"7"}'],
				["GET", "/opens/0930", ""],
			] as const) {
				const result = await compareRouters(server, path, { method });

				expectSameResult(result);
				expect(result.native).toEqual({ body, status: body === "" ? 404 : 200 });
			}
		});

		it("should serve natively the routes whose colon inside a segment Bun reads literally", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/files:batchGet/:id", (context) => ok(context.request.params))
					.route("GET", "/users:search", () => ok("search"))
					.route("GET", "/opens/09:30", () => ok("static"))
					.route("GET", "/v1/:shelf/books:batchGet", (context) =>
						ok(context.request.params),
					)
					.route("GET", "/:id/v:id", (context) => ok(context.request.params)),
			);

			for (const [path, body, serverFallbackCalls] of [
				["/files:batchGet/123", '{"id":"123"}', 0],
				["/users:search", "search", 0],
				["/opens/09:30", "static", 0],
				["/v1/s1/books:batchGet", '{"shelf":"s1"}', 0],
				["/7/v:id", '{"id":"7"}', 0],
				["/files:other/123", "", 1],
				["/users%3Asearch", "", 1],
				["/opens/09%3A30", "", 1],
				["/v1/s1/books:other", "", 1],
				["/7/v:x", "", 1],
			] as const) {
				const result = await compareRouters(server, path);

				expectSameResult(result);
				expect({ path, ...result.native }).toEqual({
					body,
					path,
					status: body === "" ? 404 : 200,
				});
				expect({ path, serverFallbackCalls: result.serverFallbackCalls }).toEqual({
					path,
					serverFallbackCalls,
				});
			}
		});
	});

	describe("fallback-only grammar", () => {
		it("should serve a declared trailing slash and a collapsed double slash from Bun's table", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/trailing/", () => ok("trailing"))
					.route("GET", "/double//slash", () => ok("double")),
			);

			for (const [path, status, body, serverFallbackCalls] of [
				["/trailing", 404, "", 1],
				["/trailing/", 200, "trailing", 0],
				["/double/slash", 200, "double", 0],
			] as const) {
				const result = await compareRouters(server, path);

				expectSameResult(result);
				expect(result.native).toEqual({ body, status });
				expect(result.serverFallbackCalls).toBe(serverFallbackCalls);
			}

			expect(Object.keys(appState(server.app).routes)).toEqual([
				"/trailing/",
				"/double/slash",
			]);
		});

		it("should keep literal star-prefixed segments out of Bun's wildcard grammar", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/literal/*suffix", () => ok("suffix"))
					.route("GET", "/literal/**", () => ok("double-star")),
			);

			for (const [path, status, body] of [
				["/literal/value", 404, ""],
				["/literal/value/deep", 404, ""],
				["/literal/*suffix", 200, "suffix"],
				["/literal/**", 200, "double-star"],
			] as const) {
				const result = await compareRouters(server, path);

				expectSameResult(result);
				expect(result.native).toEqual({ body, status });
				expect(result.serverFallbackCalls).toBe(1);
			}
		});

		it("should keep a static that Bun cannot match literally out of its table, next to a param sibling", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a b", () => ok("space"))
					.route("GET", "/a{b}", () => ok("braces"))
					.route("GET", "/a#b", () => ok("hash"))
					.route("GET", "/a\u007Fb", () => ok("delete"))
					.route("GET", "/x/a b", () => ok("nested"))
					.route("GET", "/:p", () => ok("param"))
					.route("GET", "/x/:p", () => ok("nested param")),
			);

			for (const [path, body] of [
				["/a%20b", "space"],
				["/a%7Bb%7D", "braces"],
				["/a%23b", "hash"],
				["/a%7Fb", "delete"],
				["/x/a%20b", "nested"],
				["/other", "param"],
				["/x/other", "nested param"],
			] as const) {
				const result = await compareRouters(server, path);

				expectSameResult(result);
				expect(result.native).toEqual({ body, status: 200 });
			}
		});

		it("should serve custom methods through the fallback", async () => {
			await using server = serveApp(
				new Module().route("PURGE", "/custom", () => ok("purge")),
			);

			const custom = await compareRouters(server, "/custom", { method: "PURGE" });

			expectSameResult(custom);
			expect(custom.native.body).toBe("purge");
			expect(custom.serverFallbackCalls).toBe(1);
		});

		it("should refuse to listen with a param name repeated by a trailing optional rest", () => {
			expect(() =>
				serveApp(
					new Module().route(
						"GET",
						"/duplicate-optional/:value/...value?" as "/x",
						ok("value"),
					),
				),
			).toThrow(
				'route path "/duplicate-optional/:value/...value?" repeats the param name "value"',
			);
		});

		it("should resolve early, middle, and late hits in a large fallback table", async () => {
			let module: AnyModule = new Module();

			for (let i = 0; i < 64; i++) {
				module = module.route(
					"GET",
					`/fallback/${i}/:value/...rest` as `/${string}`,
					ok(String(i)),
				);
			}

			await using server = serveApp(module);

			for (const index of [0, 31, 63]) {
				const result = await compareRouters(server, `/fallback/${index}/a/b`);

				expectSameResult(result);
				expect(result.native.body).toBe(String(index));
				expect(result.serverFallbackCalls).toBe(1);
			}
		});

		it("should resolve optional, rest, and non-terminal rest syntax identically", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/optional/:value?", (context) => ok(context.request.params))
					.route("GET", "/rest/...values", (context) => ok(context.request.params))
					.route("GET", "/middle/...middle/tail", () => ok("middle")),
			);

			for (const [path, expected] of [
				["/optional", "{}"],
				["/optional/value", '{"value":"value"}'],
				["/rest/a/b", '{"values":["a","b"]}'],
				["/middle/a/b/tail", "middle"],
			] as const) {
				const result = await compareRouters(server, path);

				expectSameResult(result);
				expect(result.native).toEqual({ body: expected, status: 200 });
				expect(result.serverFallbackCalls).toBe(1);
			}
		});

		it("should decode encoded slashes in named params and answer 404 for them in rest segments", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/pair/:first/:second", (context) =>
						ok([context.request.params.first, context.request.params.second]),
					)
					.route("GET", "/rest-encoded/...values", (context) =>
						ok(context.request.params.values),
					),
			);

			for (const [suffix, expected, restStatus] of [
				["a%2Fb/c", '["a/b","c"]', 404],
				["a/b%2Fc", '["a","b/c"]', 404],
				["%2F/c", '["/","c"]', 404],
				["a%252Fb/c", '["a%2Fb","c"]', 200],
				["a%/b", '["a%","b"]', 200],
				["%A/b", '["%A","b"]', 200],
			] as const) {
				const named = await compareRouters(server, `/pair/${suffix}`);
				const rest = await compareRouters(server, `/rest-encoded/${suffix}`);

				expectSameResult(named);
				expectSameResult(rest);
				expect(named.native).toEqual({ body: expected, status: 200 });
				expect(rest.native).toEqual(
					restStatus === 200 ? named.native : { body: "", status: 404 },
				);
				expect(named.serverFallbackCalls).toBe(0);
				expect(rest.serverFallbackCalls).toBe(1);
			}
		});
	});

	describe("precedence and collisions", () => {
		it("should refuse to listen with two structurally equivalent param routes", () => {
			expect(() =>
				serveApp(
					new Module()
						.route("GET", "/same/:x", () => ok("first"))
						.route("GET", "/same/:y", () => ok("second")),
				),
			).toThrow('duplicate route "GET /same/:y": "GET /same/:x" already matches it');
		});

		it("should preserve specificity beyond the twenty-second segment", async () => {
			const prefix = Array.from({ length: 22 }, (_, index) => `s${index}`).join("/");
			const paramPath = `/${prefix}/:value` as const;
			const staticPath = `/${prefix}/fixed` as const;

			await using server = serveApp(
				new Module()
					.route("GET", paramPath, () => ok("param"))
					.route("GET", staticPath, () => ok("static")),
			);

			const result = await compareRouters(server, staticPath);

			expectSameResult(result);
			expect(result.native.body).toBe("static");
			expect(result.serverFallbackCalls).toBe(0);
		});
	});

	describe("normalized context", () => {
		it("should expose decoded params identically without requiring a validator", async () => {
			await using server = serveApp(
				new Module().route("GET", "/params/:value", (context) =>
					ok(context.request.params),
				),
			);

			for (const [path, expected] of [
				["/params/hello%20world", '{"value":"hello world"}'],
				["/params/%C3%A9", '{"value":"é"}'],
				["/params/%2F", '{"value":"/"}'],
				["/params/%252F", '{"value":"%2F"}'],
				["/params/%FF", '{"value":"�"}'],
				["/params/%E0%A4%A", '{"value":"�%A"}'],
				["/params/%ED%A0%80", '{"value":"�"}'],
				["/params/%ZZ", '{"value":"%ZZ"}'],
				["/params/%%41", '{"value":"%A"}'],
			] as const) {
				const result = await compareRouters(server, path);

				expectSameResult(result);
				expect(result.native).toEqual({ body: expected, status: 200 });
				expect(result.serverFallbackCalls).toBe(0);
			}
		});

		it("should not expose the regexp matcher as request context", async () => {
			await using server = serveApp(
				new Module().route("GET", "/context/:value", (context) =>
					ok(Object.hasOwn(context, "match")),
				),
			);

			const result = await compareRouters(server, "/context/value");

			expectSameResult(result);
			expect(result.native.body).toBe("false");
		});
	});

	describe("HTTP transport boundary", () => {
		it("should select the same explicit HEAD handler without a body on either path", async () => {
			await using server = serveApp(
				new Module().route("HEAD", "/head", (context) => {
					context.response.headers.set("x-route", "head");

					return ok("head-body");
				}),
			);

			const result = await compareRouters(server, "/head", { method: "HEAD" });

			expect(result.native).toEqual({ body: "", marker: "head", status: 200 });
			expect(result.direct).toEqual({ body: "", marker: "head", status: 200 });
			expect(result.serverFallbackCalls).toBe(0);
		});

		it("should document Bun's conditional-cache behavior for static table responses", async () => {
			await using server = serveApp(new Module().route("GET", "/cached", ok("cached")));

			const live = await server.fetch("/cached");
			const direct = await server.app.fetch(new Request(server.url("/cached")));
			const etag = live.headers.get("etag");

			expect(live.status).toBe(direct.status);
			expect(await live.text()).toBe(await direct.text());
			expect(etag).not.toBeNull();
			expect(direct.headers.get("etag")).toBeNull();

			if (!etag) {
				throw new Error("Bun did not attach an ETag to a static route");
			}

			const conditionalLive = await server.fetch("/cached", {
				headers: { "if-none-match": etag },
			});
			const conditionalDirect = await server.app.fetch(
				new Request(server.url("/cached"), { headers: { "if-none-match": etag } }),
			);

			expect(conditionalLive.status).toBe(304);
			expect(conditionalDirect.status).toBe(200);
		});
	});

	describe("request semantics shared by both paths", () => {
		it("should join duplicate headers with a comma and cookies with a semicolon", async () => {
			await using server = serveApp(
				new Module().route("GET", "/headers", (context) => {
					const { headers } = context.request.raw;

					return ok({
						cookie: headers.get("cookie"),
						dup: headers.get("x-dup"),
						empty: headers.get("x-empty"),
					});
				}),
			);

			const native = await rawRouters(
				server,
				`GET /headers HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nX-Dup: a\r\nX-Dup: b\r\nCookie: a=1\r\nCookie: b=2\r\nX-Empty:\r\nConnection: close\r\n\r\n`,
			);
			const direct = await server.app.fetch(
				new Request(server.url("/headers"), {
					headers: [
						["x-dup", "a"],
						["x-dup", "b"],
						["cookie", "a=1"],
						["cookie", "b=2"],
						["x-empty", ""],
					],
				}),
			);

			expect(native.status).toBe(200);
			expect(native.body).toBe('{"cookie":"a=1; b=2","dup":"a, b","empty":""}');
			expect(await direct.text()).toBe(native.body);
			expect(native.serverFallbackCalls).toBe(0);
		});

		it("should expose the same url and query for exotic raw targets", async () => {
			await using server = serveApp(
				new Module().route("GET", "/url", (context) => ok(context.request.raw.url)),
			);

			for (const target of [
				"/url?a=<b>",
				"/url?a='b'",
				"/url?a=b|c",
				"/url?a=b^c",
				"/url?a=1?b=2",
				"/url?a=%zz",
				String.raw`/url?a=b\c`,
				"/url?a=1&&b=2",
				"/url?%",
				"/url??",
				"/url?a=[1]&b={}",
			]) {
				const native = await rawRouters(
					server,
					`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
				);
				const directUrl = new Request(server.url(target as `/${string}`)).url;

				expect(native.status).toBe(200);
				expect(native.body).toBe(directUrl);
				expect(parseQuery(native.body)).toEqual(parseQuery(directUrl));
			}
		});

		it("should decode malformed and exotic percent sequences identically", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/param/:value", (context) => ok(context.request.params))
					.route("GET", "/rest/...values", (context) => ok(context.request.params)),
			);

			for (const encoded of [
				"%C0%AF",
				"%E0%80%AF",
				"%F0%80%80%AF",
				"%ED%A0%80",
				"%F4%90%80%80",
				"%F8%88%80%80%80",
				"%80",
				"%C3",
				"%E2%82",
				"%E2%82%AC%E2%82",
				"%2",
				"%",
				"%%41",
				"%G1",
				"%4G",
				"%00",
				"a%C3%A9b%FFc%E2%82%ACd",
				"%EF%BB%BF",
				"%2F%2F",
				"%5C",
				"!$'()*,;",
				"%C3%A9".repeat(50),
				"%41".repeat(300),
			]) {
				const named = await compareRouters(server, `/param/${encoded}` as `/${string}`);
				const rest = await compareRouters(server, `/rest/${encoded}` as `/${string}`);

				expectSameResult(named);
				expectSameResult(rest);
				expect(named.native.status).toBe(200);
				expect(named.serverFallbackCalls).toBe(0);
				expect(rest.serverFallbackCalls).toBe(1);
			}
		});

		it("should answer a derived HEAD natively with the GET status and no body", async () => {
			await using server = serveApp(new Module().route("GET", "/head", () => ok("body")));

			const result = await compareRouters(server, "/head", { method: "HEAD" });

			expect(result.native).toEqual({ body: "", status: 200 });
			expect(result.direct).toEqual({ body: "", status: 200 });
			expect(result.serverFallbackCalls).toBe(0);
			expect(typeof appState(server.app).routes["/head"]?.HEAD).toBe("function");
		});

		it("should register TRACE and CONNECT routes in Bun's table", async () => {
			await using server = serveApp(
				new Module()
					.route("TRACE", "/trace", () => ok("trace"))
					.route("CONNECT", "/connect", () => ok("connect")),
			);

			expect(Object.keys(appState(server.app).routes["/trace"] ?? {})).toEqual([
				"TRACE",
				"OPTIONS",
			]);
			expect(Object.keys(appState(server.app).routes["/connect"] ?? {})).toEqual([
				"CONNECT",
				"OPTIONS",
			]);

			// the wire keeps the TRACE body fetch() drops
			const trace = await rawRouters(
				server,
				`TRACE /trace HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
			);
			const directTrace = await server.app.fetch(
				new Request(server.url("/trace"), { method: "TRACE" }),
			);
			const connect = await compareRouters(server, "/connect", { method: "CONNECT" });

			expect(trace).toEqual({ body: "trace", serverFallbackCalls: 0, status: 200 });
			expect(await directTrace.text()).toBe("trace");
			expectSameResult(connect);
			expect(connect.native.body).toBe("connect");
			expect(connect.serverFallbackCalls).toBe(0);
		});
	});

	describe("origin-less request urls", () => {
		it("should resolve fallback-only routes without a usable Host header", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/native", () => ok("native"))
					.route("GET", "/optional/:value?", (context) => ok(context.request.params))
					.route("PURGE", "/purge", () => ok("purge")),
			);

			for (const [request, status, body, serverFallbackCalls] of [
				["GET /native HTTP/1.0\r\n\r\n", 200, "native", 0],
				["GET /optional/value HTTP/1.0\r\n\r\n", 200, '{"value":"value"}', 1],
				["GET /optional?q=1 HTTP/1.0\r\n\r\n", 200, "{}", 1],
				["PURGE /purge HTTP/1.0\r\n\r\n", 200, "purge", 1],
				// Bun also leaves out the origin behind a malformed Host header
				[
					"GET /optional/value HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n",
					200,
					'{"value":"value"}',
					1,
				],
				[
					"GET /optional/value HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n",
					200,
					'{"value":"value"}',
					1,
				],
				["GET /missing/a HTTP/1.0\r\n\r\n", 404, "", 1],
			] as const) {
				expect(await rawRouters(server, request)).toEqual({
					body,
					serverFallbackCalls,
					status,
				});
			}
		});
	});

	describe("static table responses", () => {
		it("should keep a streamed static reply out of Bun's table and still serve it repeatedly", async () => {
			const encoder = new TextEncoder();
			const streamed = (): ReadableStream<Uint8Array> =>
				new ReadableStream<Uint8Array>({
					start(controller): void {
						controller.enqueue(encoder.encode("streamed"));
						controller.close();
					},
				});

			await using server = serveApp(
				new Module()
					.route("GET", "/stream", ok(streamed()))
					.route("GET", "/response-stream", ok(new Response(streamed())))
					.route("GET", "/text", ok("text"))
					.route("GET", "/json", ok({ a: 1 }))
					.route("GET", "/blob", ok(new Blob(["blob"])))
					.route("GET", "/file", ok(Bun.file(import.meta.path)))
					.route("GET", "/response", ok(new Response("response")))
					.route("GET", "/empty", ok(null)),
			);

			const table = appState(server.app).routes as Record<
				string,
				Record<string, unknown> | undefined
			>;

			expect(typeof table["/stream"]?.GET).toBe("function");
			expect(typeof table["/response-stream"]?.GET).toBe("function");
			expect(typeof table["/blob"]?.GET).toBe("function");
			expect(typeof table["/response"]?.GET).toBe("function");

			for (const path of ["/text", "/json", "/file", "/empty"]) {
				expect(table[path]?.GET).toBeInstanceOf(Response);
			}

			for (const path of ["/stream", "/response-stream"] as const) {
				for (let i = 0; i < 3; i++) {
					const result = await compareRouters(server, path);

					expectSameResult(result);
					expect(result.native).toEqual({ body: "streamed", status: 200 });
					expect(result.serverFallbackCalls).toBe(0);
				}
			}
		});

		it("should serve a one-shot static body on every request, with and without a chain", async () => {
			const encoder = new TextEncoder();
			const declare = (module: AnyModule): AnyModule =>
				module
					.route(
						"GET",
						"/stream",
						ok(
							new ReadableStream<Uint8Array>({
								start(controller): void {
									controller.enqueue(encoder.encode("once"));
									controller.close();
								},
							}),
						),
					)
					.route("GET", "/generator", ok(once()));

			for (const chained of [false, true]) {
				const module = new Module();

				await using server = serveApp(
					declare(chained ? module.middleware((_context, next) => next()) : module),
				);

				for (const path of ["/stream", "/generator"] as const) {
					for (let i = 0; i < 2; i++) {
						const memory = await server.app.fetch(new Request(server.url(path)));
						const served = await server.fetch(path);
						const memoryHead = await server.app.fetch(
							new Request(server.url(path), { method: "HEAD" }),
						);
						const servedHead = await server.fetch(path, { method: "HEAD" });

						expect([memory.status, await memory.text()]).toEqual([200, "once"]);
						expect([served.status, await served.text()]).toEqual([200, "once"]);
						expect([memoryHead.status, await memoryHead.text()]).toEqual([200, ""]);
						expect([servedHead.status, await servedHead.text()]).toEqual([200, ""]);
					}
				}
			}
		});

		it("should document Bun's conditional and range handling for static table responses", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/text", ok("text"))
					.route("GET", "/file", ok(Bun.file(import.meta.path)))
					.route("GET", "/failed", fail("nope")),
			);

			const text = await server.fetch("/text");
			const failed = await server.fetch("/failed");
			const etag = text.headers.get("etag");
			const failedEtag = failed.headers.get("etag");

			expect(etag).not.toBeNull();
			expect(failedEtag).not.toBeNull();

			if (!etag || !failedEtag) {
				throw new Error("Bun did not attach an ETag to a static route");
			}

			for (const [path, headers, nativeStatus, directStatus] of [
				// Bun validates preconditions only for its own static responses
				["/text", { "if-match": '"other"' }, 412, 200],
				["/text", { "if-none-match": etag }, 304, 200],
				["/text", { "if-none-match": `W/${etag}` }, 304, 200],
				["/text", { "if-match": etag }, 200, 200],
				// in-memory bodies ignore Range, file bodies answer it
				["/text", { range: "bytes=0-1" }, 200, 200],
				["/file", { range: "bytes=0-3" }, 206, 200],
				// a non-200 static reply carries an ETag but never turns into a 304
				["/failed", { "if-none-match": failedEtag }, 400, 400],
			] as const) {
				const result = await compareRouters(server, path, { headers });

				expect(result.native.status).toBe(nativeStatus);
				expect(result.direct.status).toBe(directStatus);
			}
		});
	});

	describe("raw request targets", () => {
		it("should keep fallback params and native precedence when both kinds share a method", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/users/:id", (context) =>
						ok(`native ${context.request.params.id}`),
					)
					.route("GET", "/files/:a/:b?", (context) =>
						ok(`fallback ${context.request.params.a} ${context.request.params.b}`),
					)
					.route("GET", "/:any?", () => ok("catch-all")),
			);

			for (const [path, body] of [
				["/files/x/y", "fallback x y"],
				["/files/x", "fallback x undefined"],
				["/users/7", "native 7"],
				["/", "catch-all"],
			] as const) {
				const result = await compareRouters(server, path);

				expectSameResult(result);
				expect(result.native).toEqual({ body, status: 200 });
			}

			for (const target of ["/users/../users/7", "/files/../users/7"]) {
				const raw = await rawRouters(
					server,
					`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
				);

				expect(raw).toEqual({ body: "native 7", serverFallbackCalls: 1, status: 200 });
			}
		});

		it("should send a raw backslash param that Bun matches before url normalization through the fallback", async () => {
			let calls = 0;

			await using server = serveApp(
				new Module().route("GET", "/param/:value", (context) => {
					calls++;

					return ok(context.request.params.value);
				}),
			);

			for (const target of [
				String.raw`/param/a\b`,
				String.raw`/param/..\secret`,
				"/param/\\",
			]) {
				const native = await rawRouters(
					server,
					`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
				);
				const direct = await server.app.fetch(
					new Request(server.url(`/${target.slice(1)}`)),
				);

				expect({ body: native.body, status: native.status, target }).toEqual({
					body: "",
					status: 404,
					target,
				});
				expect(direct.status).toBe(404);
			}

			expect(calls).toBe(0);

			const escaped = await compareRouters(server, "/param/a%5Cb");

			expectSameResult(escaped);
			expect(escaped.native).toEqual({ body: String.raw`a\b`, status: 200 });
		});

		it("should resolve normalized dot segments identically through the fallback", async () => {
			await using server = serveApp(new Module().route("GET", "/static", () => ok("static")));

			for (const [target, status, body] of [
				["/static/../static", 200, "static"],
				["/static/./", 404, ""],
				["//static", 404, ""],
				["/static#fragment", 200, "static"],
			] as const) {
				const native = await rawRouters(
					server,
					`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
				);
				const direct = await server.app.fetch(new Request(server.url(target)));

				expect(native).toEqual({ body, serverFallbackCalls: 1, status });
				expect(direct.status).toBe(status);
				expect(await direct.text()).toBe(body);
			}
		});
	});
});
