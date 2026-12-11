import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import { client } from "@/ecosystem/client/client";
import {
	type AnyCudenix,
	APP_ORIGIN,
	appTransport,
	urlTransport,
} from "@/ecosystem/client/transport";

import { rejection } from "../../helpers/rejection";
import { TLS } from "../../helpers/tls";

const restores: { mockRestore: () => void }[] = [];

afterEach(() => {
	for (const spy of restores.splice(0)) {
		spy.mockRestore();
	}
});

const fakeApp = (fetch: (request: Request) => unknown): AnyCudenix =>
	({ fetch }) as unknown as AnyCudenix;

const watchRedirectedFeed = () => {
	const aborted = Promise.withResolvers<boolean>();
	const app = new Cudenix(
		new Module()
			.route("GET", "/found", () =>
				ok(new Response(undefined, { headers: { location: "/feed" }, status: 302 })),
			)
			.route("GET", "/temporary", () =>
				ok(new Response(undefined, { headers: { location: "/feed" }, status: 307 })),
			)
			.sse("GET", "/feed", async function* ({ request }) {
				const { signal } = request.raw;
				const fired = Promise.withResolvers<void>();

				signal.addEventListener("abort", () => {
					fired.resolve();
				});

				yield { data: 1 };

				await fired.promise;
				aborted.resolve(signal.aborted);
			}),
	);

	return { aborted: aborted.promise, api: client(app) };
};

describe("appTransport", () => {
	it("should hand back a synchronous non-redirect response as it is", () => {
		const response = new Response("x");
		const transport = appTransport(fakeApp(() => response));

		expect(transport(new Request(`${APP_ORIGIN}/a`), { method: "GET" })).toBe(response);
	});

	it("should resolve a pending response and follow a redirect it carries", async () => {
		const app = new Cudenix(
			new Module()
				.route("GET", "/a", async () => {
					await Bun.sleep(0);

					return ok(
						new Response(undefined, { headers: { location: "/b" }, status: 302 }),
					);
				})
				.route("GET", "/b", () => ok("b")),
		);
		const response = await appTransport(app)(new Request(`${APP_ORIGIN}/a`), {});

		expect(await response.text()).toBe("b");
	});

	it("should follow a synchronous redirect", async () => {
		const app = new Cudenix(
			new Module()
				.route("GET", "/a", () =>
					ok(new Response(undefined, { headers: { location: "/b" }, status: 301 })),
				)
				.route("GET", "/b", () => ok("b")),
		);
		const response = await appTransport(app)(new Request(`${APP_ORIGIN}/a`), {});

		expect(await response.text()).toBe("b");
	});

	it("should hand back a redirect without a location", async () => {
		const transport = appTransport(fakeApp(() => new Response(undefined, { status: 302 })));
		const response = await transport(new Request(`${APP_ORIGIN}/a`), {});

		expect(response.status).toBe(302);
	});

	it("should throw the reason of an already aborted signal before calling the app", () => {
		const controller = new AbortController();
		const reason = new Error("stop");
		let calls = 0;

		controller.abort(reason);

		expect(() =>
			appTransport(
				fakeApp(() => {
					calls++;

					return new Response("x");
				}),
			)(new Request(`${APP_ORIGIN}/a`, { signal: controller.signal }), {
				signal: controller.signal,
			}),
		).toThrow(reason);
		expect(calls).toBe(0);
	});

	it("should reject on abort and cancel a body that arrives late", async () => {
		const controller = new AbortController();
		const reason = new Error("stop");
		const pending = Promise.withResolvers<Response>();
		let cancelled: unknown;
		const body = new ReadableStream({
			cancel(cause): void {
				cancelled = cause;
			},
		});
		const call = appTransport(fakeApp(async () => pending.promise))(
			new Request(`${APP_ORIGIN}/a`),
			{ signal: controller.signal },
		);

		controller.abort(reason);

		expect(await rejection(call)).toBe(reason);

		pending.resolve(new Response(body));
		await Bun.sleep(0);

		expect(cancelled).toBe(reason);
	});

	it("should pass through a synchronous reply when a signal is given and never fires", async () => {
		const controller = new AbortController();
		const response = await appTransport(fakeApp(() => new Response("x")))(
			new Request(`${APP_ORIGIN}/a`),
			{ signal: controller.signal },
		);

		expect(await response.text()).toBe("x");
	});

	it("should reject with the error of the app when a signal is given", async () => {
		const controller = new AbortController();
		const failure = new Error("app");
		const call = appTransport(
			fakeApp(async () => {
				await Bun.sleep(0);

				throw failure;
			}),
		)(new Request(`${APP_ORIGIN}/a`), { signal: controller.signal });

		expect(await rejection(call)).toBe(failure);
	});
});

describe("appTransport parity with fetch", () => {
	const redirecting = new Cudenix(
		new Module()
			.route("GET", "/to", ({ request }) =>
				ok(
					new Response(undefined, {
						headers: { location: new URL(request.raw.url).searchParams.get("next")! },
						status: 302,
					}),
				),
			)
			.route("GET", "/b", () => ok("b"))
			.route("GET", "/encoding", ({ request }) =>
				ok(request.raw.headers.get("accept-encoding") ?? "none"),
			),
	);

	it.each([
		"file:///etc/hosts",
		"data:text/plain,x",
		"blob:http://localhost/x",
		"ftp://localhost/x",
	])("should reject a redirect to %p", async (next) => {
		const error = await rejection(
			appTransport(redirecting)(
				new Request(`${APP_ORIGIN}/to?next=${encodeURIComponent(next)}`),
				{ method: "GET" },
			),
		);

		expect(error).toBeInstanceOf(TypeError);
		expect(error).toMatchObject({
			code: "UnsupportedRedirectProtocol",
			path: `${APP_ORIGIN}/to?next=${encodeURIComponent(next)}`,
		});
	});

	it("should mark a followed response as redirected with its final url", async () => {
		const response = await appTransport(redirecting)(new Request(`${APP_ORIGIN}/to?next=/b`), {
			method: "GET",
		});
		const direct = await appTransport(redirecting)(new Request(`${APP_ORIGIN}/b`), {
			method: "GET",
		});

		expect([response.redirected, response.url]).toEqual([true, `${APP_ORIGIN}/b`]);
		expect(await response.text()).toBe("b");
		expect(direct.redirected).toBe(false);
	});

	it("should keep the redirect marks and an empty body under a signal", async () => {
		const { signal } = new AbortController();
		const followed = await appTransport(redirecting)(new Request(`${APP_ORIGIN}/to?next=/b`), {
			method: "GET",
			signal,
		});
		const empty = await appTransport(fakeApp(() => new Response(undefined, { status: 204 })))(
			new Request(`${APP_ORIGIN}/a`),
			{ method: "GET", signal },
		);

		expect([followed.redirected, followed.url]).toEqual([true, `${APP_ORIGIN}/b`]);
		expect(await followed.text()).toBe("b");
		expect([empty.status, empty.body]).toEqual([204, null]);
	});

	it("should keep the content-type of a guarded body", async () => {
		const { signal } = new AbortController();
		const form = new FormData();

		form.append("a", "1");

		const response = await appTransport(fakeApp(() => new Response(form)))(
			new Request(`${APP_ORIGIN}/a`),
			{ method: "GET", signal },
		);

		expect(response.headers.get("content-type")).toStartWith("multipart/form-data");
		const read = await response.formData();

		expect(read.get("a")).toBe("1");
	});

	it("should cancel the body of an in-memory reply aborted after its headers", async () => {
		const controller = new AbortController();
		const { promise: canceled, resolve } = Promise.withResolvers<unknown>();
		const app = fakeApp(
			() =>
				new Response(
					new ReadableStream({ cancel: resolve, pull: async () => Bun.sleep(1000) }),
				),
		);
		const response = await appTransport(app)(new Request(`${APP_ORIGIN}/a`), {
			method: "GET",
			signal: controller.signal,
		});
		const reading = rejection(response.text());

		controller.abort();

		expect(await reading).toBe(controller.signal.reason);
		expect(await canceled).toBe(controller.signal.reason);
	});

	it("should leave the body unguarded without a signal", async () => {
		const response = new Response("x");
		const returned = await appTransport(fakeApp(() => response))(
			new Request(`${APP_ORIGIN}/a`),
			{ method: "GET" },
		);

		expect(returned).toBe(response);
	});

	it("should drop accept-encoding, which only the network transport negotiates", async () => {
		const init = { headers: new Headers({ "accept-encoding": "gzip" }), method: "GET" };
		const response = await appTransport(redirecting)(
			new Request(`${APP_ORIGIN}/encoding`, init),
			init,
		);

		expect(await response.text()).toBe("none");
	});

	it("should drop accept-encoding even when an untyped init asks for undecoded bodies", async () => {
		const init = {
			decompress: false,
			headers: new Headers({ "accept-encoding": "gzip" }),
			method: "GET",
		};
		const response = await appTransport(redirecting)(
			new Request(`${APP_ORIGIN}/encoding`, init),
			init,
		);

		expect(await response.text()).toBe("none");
	});

	describe("redirects through client(app)", () => {
		let slowAborted = Promise.withResolvers<boolean>();

		const app = new Cudenix(
			new Module()
				.route("GET", "/hops/:n", ({ request }) => {
					const n = Number(request.params.n);

					return n === 0
						? ok("landed")
						: ok(
								new Response(undefined, {
									headers: { location: `/hops/${n - 1}` },
									status: 302,
								}),
							);
				})
				.route("POST", "/see-other", () =>
					ok(new Response(undefined, { headers: { location: "/target" }, status: 303 })),
				)
				.route("HEAD", "/see-other", () =>
					ok(new Response(undefined, { headers: { location: "/target" }, status: 303 })),
				)
				.route("GET", "/target", ({ request }) =>
					ok(
						new Response(String(request.raw.headers.get("content-type")), {
							headers: { "x-method": "GET" },
						}),
					),
				)
				.route("HEAD", "/target", () =>
					ok(new Response(undefined, { headers: { "x-method": "HEAD" } })),
				)
				.route("GET", "/start", () =>
					ok(new Response(undefined, { headers: { location: "/slow" }, status: 302 })),
				)
				.route("GET", "/slow", async ({ request }) => {
					await Bun.sleep(100);
					slowAborted.resolve(request.raw.signal.aborted);

					return ok("late");
				})
				.route("POST", "/moved/:status", ({ request }) =>
					ok(
						new Response(undefined, {
							headers: { location: "/form" },
							status: Number(request.params.status),
						}),
					),
				)
				.route("POST", "/form", async ({ request }) => {
					const form = await request.raw.formData();

					return ok(form.get("name") as string);
				}),
		);
		const api = client(app);

		it("should reject a redirect with redirect error", async () => {
			expect(
				await rejection(api.hops[":n"].get({ params: { n: "1" }, redirect: "error" })),
			).toBeInstanceOf(TypeError);
		});

		it("should follow 126 redirects and reject the 127th like Bun's fetch", async () => {
			const landed = await api.hops[":n"].get({ params: { n: "126" } });

			expect([landed.status, landed.content]).toEqual([200, "landed"]);
			expect(landed.raw.redirected).toBe(true);
			expect(await rejection(api.hops[":n"].get({ params: { n: "127" } }))).toMatchObject({
				code: "TooManyRedirects",
				path: `${APP_ORIGIN}/hops/127`,
			});
		});

		it("should keep HEAD through a 303", async () => {
			const reply = await api["see-other"].head();

			expect(reply.raw.headers.get("x-method")).toBe("HEAD");
		});

		it("should turn a POST into a GET without content-type through a 303", async () => {
			const reply = await api["see-other"].post({ body: { a: 1 } } as never);

			expect([reply.status, reply.content]).toEqual([200, "null"]);
			expect(reply.raw.headers.get("x-method")).toBe("GET");
		});

		it.each(["307", "308"])(
			"should send a form again with a fresh boundary through a %s",
			async (status) => {
				const form = new FormData();

				form.set("name", "a");

				const reply = await api.moved[":status"].post({ body: form, params: { status } });

				expect([reply.status, reply.content]).toEqual([200, "a"]);
			},
		);

		it("should pass the signal to the redirected handler", async () => {
			slowAborted = Promise.withResolvers<boolean>();

			const controller = new AbortController();
			const pending = api.start.get({ signal: controller.signal });

			setTimeout(() => {
				controller.abort(new Error("stop"));
			}, 20);

			expect(((await rejection(pending)) as Error).message).toBe("stop");
			expect(await slowAborted.promise).toBe(true);
		});
	});

	describe("event streams behind a redirect through client(app)", () => {
		it.each([
			["302", false, "found"],
			["302", true, "found"],
			["307", false, "temporary"],
			["307", true, "temporary"],
		] as const)(
			"should abort the redirected generator's signal on break after a %s (call signal: %p)",
			async (_status, withSignal, path) => {
				const { aborted, api } = watchRedirectedFeed();
				const controller = new AbortController();
				const reply = await api[path].get(
					withSignal ? { signal: controller.signal } : undefined,
				);

				expect(reply.raw.redirected).toBe(true);

				for await (const frame of reply.content as AsyncIterable<unknown>) {
					expect(frame).toEqual({ data: 1, event: "message", id: "" });

					break;
				}

				expect(await aborted).toBe(true);
				expect(controller.signal.aborted).toBe(false);
			},
		);

		it("should still abort the redirected generator's signal with the call signal", async () => {
			const { aborted, api } = watchRedirectedFeed();
			const controller = new AbortController();
			const reason = new Error("stop");
			const reply = await api.found.get({ signal: controller.signal });
			const iterator = (reply.content as AsyncIterable<unknown>)[Symbol.asyncIterator]();

			await iterator.next();

			const pending = iterator.next();

			controller.abort(reason);

			expect(await rejection(pending)).toBe(reason);
			expect(await aborted).toBe(true);
		});
	});

	it("should send a redirect to another origin, and the rest of its chain, to the network and not to the unix socket of the init", async () => {
		const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;
		const socket = Bun.serve({
			fetch: (request) => new Response(`socket ${new URL(request.url).pathname}`),
			unix,
		});
		const tcp = Bun.serve({
			fetch: (request) => {
				const { pathname } = new URL(request.url);

				return pathname === "/hop"
					? Response.redirect("/there", 302)
					: new Response(`tcp ${pathname}`);
			},
			hostname: "127.0.0.1",
			port: 0,
		});

		try {
			const away = new Cudenix(
				new Module().route("GET", "/away", () =>
					ok(
						new Response(undefined, {
							headers: { location: `http://127.0.0.1:${tcp.port}/hop` },
							status: 302,
						}),
					),
				),
			);
			const init = { method: "GET", unix };
			const response = await appTransport(away)(
				new Request(`${APP_ORIGIN}/away`, init),
				init,
			);

			expect(await response.text()).toBe("tcp /there");
			expect([response.redirected, response.url]).toEqual([
				true,
				`http://127.0.0.1:${tcp.port}/there`,
			]);
		} finally {
			await Promise.all([socket.stop(true), tcp.stop(true)]);
			await rm(unix, { force: true });
		}
	});

	it("should still send the other Bun options of the init, tls included, to another origin beside a unix socket", async () => {
		const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;
		const socket = Bun.serve({
			fetch: (request) => new Response(`socket ${new URL(request.url).pathname}`),
			unix,
		});
		const secure = Bun.serve({
			fetch: (request) => {
				const { pathname } = new URL(request.url);

				return pathname === "/hop"
					? Response.redirect("/there", 302)
					: new Response(`tls ${pathname}`);
			},
			hostname: "127.0.0.1",
			port: 0,
			tls: TLS,
		});

		try {
			const away = new Cudenix(
				new Module().route("GET", "/away", () =>
					ok(
						new Response(undefined, {
							headers: { location: `https://127.0.0.1:${secure.port}/hop` },
							status: 302,
						}),
					),
				),
			);
			const trusting = { method: "GET", tls: { rejectUnauthorized: false }, unix };
			const strict = { method: "GET", unix };
			const response = await appTransport(away)(
				new Request(`${APP_ORIGIN}/away`, trusting),
				trusting,
			);

			expect(await response.text()).toBe("tls /there");
			expect([response.redirected, response.url]).toEqual([
				true,
				`https://127.0.0.1:${secure.port}/there`,
			]);
			expect(
				await rejection(
					appTransport(away)(new Request(`${APP_ORIGIN}/away`, strict), strict),
				),
			).toMatchObject({ code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
		} finally {
			await Promise.all([socket.stop(true), secure.stop(true)]);
			await rm(unix, { force: true });
		}
	});

	it("should abort a redirect to another origin with the call signal", async () => {
		const started = Promise.withResolvers<void>();
		const aborted = Promise.withResolvers<boolean>();
		const other = Bun.serve({
			fetch: async (request) => {
				const { signal } = request;
				const fired = Promise.withResolvers<void>();

				signal.addEventListener("abort", () => {
					fired.resolve();
				});
				started.resolve();
				await Promise.race([fired.promise, Bun.sleep(1000)]);
				aborted.resolve(signal.aborted);

				return new Response("late");
			},
			hostname: "127.0.0.1",
			port: 0,
		});

		try {
			const away = new Cudenix(
				new Module().route("GET", "/away", () =>
					ok(
						new Response(undefined, {
							headers: { location: `http://127.0.0.1:${other.port}/slow` },
							status: 302,
						}),
					),
				),
			);
			const controller = new AbortController();
			const reason = new Error("stop");
			const init = { method: "GET", signal: controller.signal };
			const pending = appTransport(away)(new Request(`${APP_ORIGIN}/away`, init), init);

			await started.promise;
			controller.abort(reason);

			expect(await rejection(pending)).toBe(reason);
			expect(await aborted.promise).toBe(true);
		} finally {
			await other.stop(true);
		}
	});
});

describe("urlTransport", () => {
	it("should let Bun's fetch follow every same-origin hop over the unix socket of the init, a form included", async () => {
		const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;
		const server = Bun.serve({
			fetch: async (request) => {
				const { pathname } = new URL(request.url);

				if (pathname === "/a") {
					return Response.redirect("/m", 302);
				}

				if (pathname === "/m") {
					return Response.redirect("/b", 302);
				}

				if (pathname === "/p") {
					return Response.redirect("/b", 307);
				}

				const form = request.method === "POST" ? await request.formData() : null;

				return new Response(
					`${request.method} ${request.headers.get("authorization")} ${(form?.get("name") as null | string) ?? ""}`,
				);
			},
			unix,
		});

		try {
			const init = { headers: { authorization: "secret" }, unix };
			const form = new FormData();

			form.set("name", "a");

			const got = await urlTransport(new Request("http://localhost/a", init), init);
			const posted = await urlTransport(
				new Request("http://localhost/p", { ...init, body: form, method: "POST" }),
				{ ...init, body: form, method: "POST" },
			);

			expect(await got.text()).toBe("GET secret ");
			expect([got.redirected, got.url]).toEqual([true, "http://localhost/b"]);
			expect(await posted.text()).toBe("POST secret a");

			const manual = await urlTransport(
				new Request("http://localhost/a", { ...init, redirect: "manual" }),
				init,
			);

			expect(manual.status).toBe(302);
		} finally {
			await server.stop(true);
			await rm(unix, { force: true });
		}
	});

	it("should hand a followed, manual or error redirect over the unix socket to Bun's fetch with the redirect of the call", async () => {
		const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;
		const fetchSpy = spyOn(globalThis, "fetch");
		const server = Bun.serve({
			fetch: (request) =>
				new URL(request.url).pathname === "/a"
					? Response.redirect("/b", 302)
					: new Response("b"),
			unix,
		});

		restores.push(fetchSpy);

		try {
			const init = { unix };
			const manual = await urlTransport(
				new Request("http://localhost/a", { redirect: "manual" }),
				init,
			);
			const failed = await rejection(
				urlTransport(new Request("http://localhost/a", { redirect: "error" }), init),
			);
			const followed = await urlTransport(new Request("http://localhost/a"), init);

			expect([manual.status, manual.headers.get("location"), manual.redirected]).toEqual([
				302,
				"/b",
				false,
			]);
			expect(failed).toBeInstanceOf(TypeError);
			expect((failed as { code?: string }).code).toBe("UnexpectedRedirect");
			expect([followed.redirected, followed.url, await followed.text()]).toEqual([
				true,
				"http://localhost/b",
				"b",
			]);
			expect(
				fetchSpy.mock.calls.map(([request, options]): unknown => [
					(request as Request).redirect,
					options,
				]),
			).toEqual([
				["manual", init],
				["error", init],
				["follow", init],
			]);
		} finally {
			await server.stop(true);
			await rm(unix, { force: true });
		}
	});

	it("should hand back, reject or follow a redirect of a call over the unix socket like Bun's fetch", async () => {
		const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;
		const app = new Cudenix(
			new Module()
				.route("GET", "/a", () => ok(Response.redirect("/b", 302)))
				.route("GET", "/b", () => ok("b")),
		);
		const server = app.listen({ unix });

		try {
			const api = client<typeof app>("http://localhost", { unix });
			const manual = await api.a.get({ redirect: "manual" });
			const failed = await rejection(api.a.get({ redirect: "error" }));
			const followed = await api.a.get();

			expect([
				manual.status,
				manual.raw.headers.get("location"),
				manual.raw.redirected,
			]).toEqual([302, "/b", false]);
			expect(failed).toBeInstanceOf(TypeError);
			expect((failed as { code?: string }).code).toBe("UnexpectedRedirect");
			expect([followed.content, followed.raw.redirected, followed.raw.url]).toEqual([
				"b",
				true,
				"http://localhost/b",
			]);
		} finally {
			await server.stop(true);
			await rm(unix, { force: true });
		}
	});

	it("should see Bun follow a same-origin redirect over the unix socket and send another origin to the network", async () => {
		const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;
		const tcp = Bun.serve({
			fetch: (request) => new Response(`tcp ${new URL(request.url).pathname}`),
			hostname: "127.0.0.1",
			port: 0,
		});
		const away = `http://127.0.0.1:${tcp.port}/there`;
		const server = Bun.serve({
			fetch: (request) => {
				const { pathname } = new URL(request.url);

				if (pathname === "/a") {
					return Response.redirect("/b", 302);
				}

				return pathname === "/away"
					? Response.redirect(away, 302)
					: new Response(`unix ${pathname}`);
			},
			unix,
		});

		try {
			const same = await fetch(`http://127.0.0.1:${tcp.port}/a`, { unix });
			const other = await fetch("http://localhost/away", { unix });

			expect([same.redirected, same.url, await same.text()]).toEqual([
				true,
				`http://127.0.0.1:${tcp.port}/b`,
				"unix /b",
			]);
			expect([other.redirected, other.url, await other.text()]).toEqual([
				true,
				away,
				"tcp /there",
			]);
		} finally {
			await Promise.all([server.stop(true), tcp.stop(true)]);
			await rm(unix, { force: true });
		}
	});

	it("should follow a same-origin redirect over the unix socket and send another origin to the network through client(app) as Bun's fetch does", async () => {
		const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;
		const tcp = Bun.serve({
			fetch: (request) => {
				const { pathname } = new URL(request.url);

				return pathname === "/hop"
					? Response.redirect("/there", 302)
					: new Response(`tcp ${pathname}`);
			},
			hostname: "127.0.0.1",
			port: 0,
		});
		const app = new Cudenix(
			new Module()
				.route("GET", "/a", () => ok(Response.redirect("/b", 302)))
				.route("GET", "/away", () =>
					ok(Response.redirect(`http://127.0.0.1:${tcp.port}/hop`, 302)),
				)
				.route("GET", "/b", () => ok("socket /b"))
				.route("GET", "/hop", () => ok("socket /hop"))
				.route("GET", "/there", () => ok("socket /there")),
		);
		const server = app.listen({ unix });
		const viaFetch = async (path: string) => {
			const response = await fetch(`http://localhost${path}`, { unix });

			return [response.status, response.redirected, response.url, await response.text()];
		};

		try {
			const api = client(app, { unix });
			const same = await api.a.get();
			const other = await api.away.get();

			expect([same.status, same.raw.redirected, same.raw.url, same.content]).toEqual(
				await viaFetch("/a"),
			);
			expect([other.status, other.raw.redirected, other.raw.url, other.content]).toEqual(
				await viaFetch("/away"),
			);
		} finally {
			await Promise.all([server.stop(true), tcp.stop(true)]);
			await rm(unix, { force: true });
		}
	});

	it("should send the request through the global fetch", async () => {
		const response = new Response("x");
		const spy = spyOn(globalThis, "fetch").mockImplementation(
			(async () => response) as unknown as typeof fetch,
		);

		restores.push(spy);

		const request = new Request("http://example.test/a");

		expect(await urlTransport(request, { credentials: "include" })).toBe(response);
		expect(spy).toHaveBeenCalledWith(request, undefined);
	});

	it("should pass the Bun fetch options that a Request does not carry, except decompress, and no redirect of its own over a unix socket", async () => {
		const response = new Response("x");
		const spy = spyOn(globalThis, "fetch").mockImplementation(
			(async () => response) as unknown as typeof fetch,
		);

		restores.push(spy);

		const request = new Request("http://example.test/a");
		const session = {} as Bun.FetchSession;

		await urlTransport(request, {
			credentials: "include",
			decompress: false,
			protocol: "http1.1",
			proxy: false,
			session,
			tls: { rejectUnauthorized: false },
			unix: "/tmp/a.sock",
			verbose: false,
		});

		expect(spy).toHaveBeenCalledWith(request, {
			protocol: "http1.1",
			proxy: false,
			session,
			tls: { rejectUnauthorized: false },
			unix: "/tmp/a.sock",
			verbose: false,
		});
	});
});
