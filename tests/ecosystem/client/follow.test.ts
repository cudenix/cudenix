import { afterAll, describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import { client } from "@/ecosystem/client/client";

import { rejection } from "../../helpers/rejection";
import { socketPath } from "../../helpers/socket-path";

const ECHOED = ["authorization", "cookie", "proxy-authorization", "content-type", "x-keep"];
const CREDENTIALS = { authorization: "a", "proxy-authorization": "p", "x-keep": "k" };

let other = "";

const moved = (status: string, location: null | string) =>
	ok(
		new Response("moved", {
			headers: location === null ? {} : { location },
			status: Number(status),
		}),
	);

const target = (raw: Request): null | string => new URL(raw.url).searchParams.get("to");

const echo = async (raw: Request) => {
	const { headers, method } = raw;
	const fields = ECHOED.map((name) => `${name}=${headers.get(name)}`);
	const body = method === "GET" ? "" : await raw.text();

	return ok(`${method} ${fields.join(" ")} ${body}`);
};

const redirects = () =>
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
		.route("GET", "/loop", () =>
			ok(new Response(undefined, { headers: { location: "/loop" }, status: 302 })),
		)
		.route("GET", "/nested/deep", () =>
			ok(new Response(undefined, { headers: { location: "../echo" }, status: 302 })),
		)
		.route("GET", "/r/:status", ({ request }) =>
			moved(request.params.status, target(request.raw)),
		)
		.route("HEAD", "/r/:status", ({ request }) =>
			moved(request.params.status, target(request.raw)),
		)
		.route("POST", "/r/:status", ({ request }) =>
			moved(request.params.status, target(request.raw)),
		)
		.route("PUT", "/r/:status", ({ request }) =>
			moved(request.params.status, target(request.raw)),
		)
		.route("POST", "/away/:status", ({ request }) =>
			moved(request.params.status, `${other}/echo`),
		)
		.route("GET", "/proxy", async () => ok(await fetch(`${other}/hops/0`)))
		.route("GET", "/echo", async ({ request }) => echo(request.raw))
		.route("POST", "/echo", async ({ request }) => echo(request.raw))
		.route("PUT", "/echo", async ({ request }) => echo(request.raw));

const tcp = new Cudenix(redirects()).listen({ hostname: "127.0.0.1", port: 0 });
const unix = socketPath();
const local = new Cudenix(redirects()).listen({ unix });

other = `http://localhost:${tcp.port}`;

const MODES = {
	app: { api: client(new Cudenix(redirects())), base: "http://localhost" },
	unix: {
		api: client<Cudenix<ReturnType<typeof redirects>>>("http://localhost", { unix }),
		base: "http://localhost",
	},
	url: {
		api: client<Cudenix<ReturnType<typeof redirects>>>(tcp.url.origin),
		base: tcp.url.origin,
	},
};

type Api = (typeof MODES)["app"]["api"];

afterAll(async () => {
	await Promise.all([tcp.stop(true), local.stop(true)]);
	await rm(unix, { force: true });
});

const stream = (): ReadableStream<Uint8Array> =>
	new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode("s"));
			controller.close();
		},
	});

const SCENARIOS: [string, (api: Api) => Promise<unknown>][] = [
	["two hops to the final url", (api) => api.hops[":n"].get({ params: { n: "2" } })],
	["126 hops", (api) => api.hops[":n"].get({ params: { n: "126" } })],
	["127 hops", (api) => api.hops[":n"].get({ params: { n: "127" } })],
	["a loop", (api) => api.loop.get()],
	["redirect error", (api) => api.hops[":n"].get({ params: { n: "1" }, redirect: "error" })],
	[
		"redirect error without a location",
		(api) => api.r[":status"].get({ params: { status: "302" }, redirect: "error" }),
	],
	["redirect manual", (api) => api.hops[":n"].get({ params: { n: "1" }, redirect: "manual" })],
	["a 302 without a location", (api) => api.r[":status"].get({ params: { status: "302" } })],
	[
		"an empty location",
		(api) => api.r[":status"].get({ params: { status: "302" }, query: { to: "" } }),
	],
	[
		"an invalid location",
		(api) => api.r[":status"].get({ params: { status: "302" }, query: { to: "http://[" } }),
	],
	[
		"a location of another protocol",
		(api) =>
			api.r[":status"].get({
				params: { status: "302" },
				query: { to: "ftp://example.test/a" },
			}),
	],
	[
		"a hop to a 302 without a location",
		(api) => api.r[":status"].get({ params: { status: "302" }, query: { to: "/r/302" } }),
	],
	["a relative location", (api) => api.nested.deep.get()],
	[
		"a location with a fragment",
		(api) => api.r[":status"].get({ params: { status: "302" }, query: { to: "/echo#part" } }),
	],
	...(["301", "302", "303", "307", "308"] as const).flatMap((status) =>
		(["post", "put"] as const).map((method): [string, (api: Api) => Promise<unknown>] => [
			`a ${method.toUpperCase()} through a ${status}`,
			(api) =>
				api.r[":status"][method]({
					body: "x",
					headers: { "content-type": "text/plain" },
					params: { status },
					query: { to: "/echo" },
				}),
		]),
	),
	[
		"a HEAD through a 303",
		(api) => api.r[":status"].head({ params: { status: "303" }, query: { to: "/echo" } }),
	],
	[
		"credentials within the origin",
		(api) =>
			api.r[":status"].post({
				body: "x",
				cookies: { c: "1" },
				headers: CREDENTIALS,
				params: { status: "307" },
				query: { to: "/echo" },
			}),
	],
	[
		"credentials across origins",
		(api) =>
			api.away[":status"].post({
				body: "x",
				cookies: { c: "1" },
				headers: CREDENTIALS,
				params: { status: "307" },
			}),
	],
	[
		"a stream body through a 307",
		(api) =>
			api.r[":status"].post({
				body: stream(),
				params: { status: "307" },
				query: { to: "/echo" },
			}),
	],
	[
		"a stream body through a 303",
		(api) =>
			api.r[":status"].post({
				body: stream(),
				params: { status: "303" },
				query: { to: "/echo" },
			}),
	],
];

// documented limit: app mode answers its own origin in memory, so those responses read "default" where fetch gives "basic"
const documentedType = (mode: string, url: string): string =>
	mode === "app" && !url.startsWith(other) ? "default" : "basic";

const observe = async (pending: Promise<unknown>, base: string, mode: string): Promise<unknown> => {
	const normalize = (value: unknown): unknown =>
		typeof value === "string"
			? value.replaceAll(other, "<other>").replaceAll(base, "<base>")
			: value;

	try {
		const reply = (await pending) as { content: unknown; raw: Response; status: number };
		const { type, url } = reply.raw;

		return {
			content: reply.content,
			location: reply.raw.headers.get("location"),
			redirected: reply.raw.redirected,
			status: reply.status,
			type: type === documentedType(mode, url) ? "<documented type>" : type,
			url: normalize(url),
		};
	} catch (error) {
		const thrown = error as Error & Record<string, unknown>;

		return {
			class: thrown.constructor.name,
			code: thrown.code,
			errno: thrown.errno,
			message: normalize(thrown.message),
			name: thrown.name,
			path: normalize(thrown.path),
		};
	}
};

describe("ecosystem/client/follow", () => {
	it.each(SCENARIOS)("should behave the same in app, url and unix modes: %s", async (_, call) => {
		const seen: Record<string, unknown> = {};

		for (const [mode, { api, base }] of Object.entries(MODES)) {
			seen[mode] = await observe(call(api), base, mode);
		}

		expect(seen.app).toEqual(seen.url);
		expect(seen.unix).toEqual(seen.url);
	});

	it("should leave response.url empty in app mode for a response that does not redirect: documented limit", async () => {
		const urls: Record<string, string> = {};

		for (const [mode, { api }] of Object.entries(MODES)) {
			const reply = await api.hops[":n"].get({ params: { n: "0" } });

			urls[mode] = reply.raw.url;
		}

		expect(urls).toEqual({
			app: "",
			unix: "http://localhost/hops/0",
			url: `${tcp.url.origin}/hops/0`,
		});
	});

	it("should give response.type default in app mode and basic in url and unix modes, a clone of a fetch response included: documented limit", async () => {
		const types: Record<string, string[]> = {};

		for (const [mode, { api }] of Object.entries(MODES)) {
			const direct = await api.hops[":n"].get({ params: { n: "0" } });
			const followed = await api.hops[":n"].get({ params: { n: "1" } });

			types[mode] = [direct.raw.type, followed.raw.type];
		}

		const fetched = await fetch(`${tcp.url.origin}/hops/0`);

		expect(types).toEqual({
			app: ["default", "default"],
			unix: ["basic", "basic"],
			url: ["basic", "basic"],
		});
		expect([fetched.type, fetched.clone().type]).toEqual(["basic", "basic"]);
	});

	it("should give response.type default in app mode and basic in url and unix modes with a signal too: documented limit", async () => {
		const { signal } = new AbortController();
		const types: Record<string, string[]> = {};

		for (const [mode, { api }] of Object.entries(MODES)) {
			const direct = await api.hops[":n"].get({ params: { n: "0" }, signal });
			const followed = await api.hops[":n"].get({ params: { n: "1" }, signal });

			types[mode] = [direct.raw.type, followed.raw.type];
		}

		expect(types).toEqual({
			app: ["default", "default"],
			unix: ["basic", "basic"],
			url: ["basic", "basic"],
		});
	});

	it("should give response.type basic after a hop to another origin in app, url and unix modes, with a signal and without, like Bun's fetch", async () => {
		const { signal } = new AbortController();
		const to = `${other}/hops/0`;
		const types: Record<string, string[]> = {};

		for (const [mode, { api }] of Object.entries(MODES)) {
			const plain = await api.r[":status"].get({ params: { status: "302" }, query: { to } });
			const signalled = await api.r[":status"].get({
				params: { status: "302" },
				query: { to },
				signal,
			});

			types[mode] = [plain.raw.type, signalled.raw.type];
		}

		const fetched = await fetch(`${tcp.url.origin}/r/302?to=${encodeURIComponent(to)}`, {
			signal,
		});

		expect(types).toEqual({
			app: ["basic", "basic"],
			unix: ["basic", "basic"],
			url: ["basic", "basic"],
		});
		expect([fetched.redirected, fetched.type]).toEqual([true, "basic"]);
	});

	it("should give response.type basic in app, url and unix modes, with a signal and without, when a handler returns a fetch response", async () => {
		const { signal } = new AbortController();
		const types: Record<string, unknown[]> = {};

		for (const [mode, { api }] of Object.entries(MODES)) {
			const plain = await api.proxy.get();
			const signalled = await api.proxy.get({ signal });

			types[mode] = [plain.raw.type, signalled.raw.type, plain.content, signalled.content];
		}

		expect(types).toEqual({
			app: ["basic", "basic", "landed", "landed"],
			unix: ["basic", "basic", "landed", "landed"],
			url: ["basic", "basic", "landed", "landed"],
		});
	});
});

const HINT = ". For more information, pass `verbose: true` in the second argument to fetch()";

const failure = async (url: string, init?: RequestInit) => {
	const thrown = (await rejection(fetch(url, init))) as Error & Record<string, unknown>;

	return {
		cause: thrown.cause,
		class: thrown.constructor.name,
		code: thrown.code,
		errno: thrown.errno,
		keys: Object.keys(thrown),
		message: thrown.message,
		name: thrown.name,
		path: thrown.path,
	};
};
const bunError = (code: string, message: string, path: string) => ({
	cause: undefined,
	class: "TypeError",
	code,
	errno: 0,
	keys: ["code", "path", "errno"],
	message,
	name: "TypeError",
	path,
});

describe("Bun's fetch, which every mode of the client follows", () => {
	let requests = 0;

	const server = Bun.serve({
		fetch: (request) => {
			requests++;

			const { pathname, searchParams } = new URL(request.url);
			const n = Number(pathname.slice("/hops/".length));
			const location = searchParams.get("to");

			if (location !== null) {
				return new Response(null, {
					headers: { location },
					status: Number(searchParams.get("status") ?? 302),
				});
			}

			if (pathname === "/a" || pathname === "/b") {
				return new Response(null, {
					headers: { location: pathname === "/a" ? "/b" : "/a" },
					status: 302,
				});
			}

			return n === 0
				? new Response("landed")
				: new Response(null, { headers: { location: `/hops/${n - 1}` }, status: 302 });
		},
		hostname: "127.0.0.1",
		port: 0,
	});
	const base = server.url.origin;

	afterAll(async () => {
		await server.stop(true);
	});

	it("should still reject redirect error with an UnexpectedRedirect TypeError", async () => {
		const url = `${base}/hops/1`;

		expect(await failure(url, { redirect: "error" })).toEqual(
			bunError("UnexpectedRedirect", `UnexpectedRedirect fetching "${url}"${HINT}`, url),
		);
	});

	it("should still follow 126 redirects and reject the 127th with the url of the call", async () => {
		requests = 0;

		const landed = await fetch(`${base}/hops/126`);

		expect([await landed.text(), requests]).toEqual(["landed", 127]);

		requests = 0;

		expect(await failure(`${base}/hops/127`)).toEqual(
			bunError(
				"TooManyRedirects",
				`TooManyRedirects: The response redirected too many times${HINT}`,
				`${base}/hops/127`,
			),
		);
		expect(requests).toBe(127);
	});

	it("should still count a loop as too many redirects, never detecting it", async () => {
		requests = 0;

		expect(await failure(`${base}/a`)).toEqual(
			bunError(
				"TooManyRedirects",
				`TooManyRedirects: The response redirected too many times${HINT}`,
				`${base}/a`,
			),
		);
		expect(requests).toBe(127);
	});

	it("should still reject an invalid location and one of another protocol with the url of the call", async () => {
		const invalid = `${base}/r?to=${encodeURIComponent("http://[")}`;
		const ftp = `${base}/r?to=${encodeURIComponent("ftp://example.test/a")}`;

		expect(await failure(invalid)).toEqual(
			bunError(
				"RedirectURLInvalid",
				"RedirectURLInvalid: Redirect URL in Location header is invalid.",
				invalid,
			),
		);
		expect(await failure(ftp)).toEqual(
			bunError(
				"UnsupportedRedirectProtocol",
				`UnsupportedRedirectProtocol fetching "${ftp}"${HINT}`,
				ftp,
			),
		);
	});

	it("should see Bun give a followed fetch response type basic and a Response rebuilt from its body type default", async () => {
		const fetched = await fetch(`${base}/hops/1`);
		const rebuilt = new Response(
			fetched.body!.pipeThrough(new TransformStream(), {
				signal: new AbortController().signal,
			}),
			{ headers: fetched.headers, status: fetched.status, statusText: fetched.statusText },
		);

		expect([fetched.redirected, fetched.type, rebuilt.type, await rebuilt.text()]).toEqual([
			true,
			"basic",
			"default",
			"landed",
		]);
	});

	it("should still hand back a redirect with an empty location", async () => {
		const url = `${base}/r?to=`;
		const response = await fetch(url);

		expect([response.status, response.redirected, response.url]).toEqual([302, false, url]);
	});

	it("should still refuse to replay a stream body through a 307", async () => {
		const thrown = await rejection(
			fetch(`${base}/r?status=307&to=${encodeURIComponent("/hops/0")}`, {
				body: stream(),
				duplex: "half",
				method: "POST",
			}),
		);

		expect(thrown).toEqual(
			new TypeError(
				"Request body is a ReadableStream and cannot be replayed for this redirect",
			),
		);
		expect(Object.keys(thrown as object)).toEqual([]);
	});
});
