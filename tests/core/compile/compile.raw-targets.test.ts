import { describe, expect, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { ok } from "@/core/reply";

import { openRawConnection } from "../../helpers/raw-connection";
import { HANDSHAKE } from "../../helpers/raw-request";
import { socketPath } from "../../helpers/socket-path";

interface Kind {
	readonly method: string;
	readonly name: string;
	readonly prefix: string;
	readonly rest: boolean;
	readonly suffix?: string;
	readonly upgrade?: boolean;
}

interface Served extends AsyncDisposable {
	readonly unix: string;
}

const KINDS: readonly Kind[] = [
	{ method: "GET", name: "rest", prefix: "/static", rest: true },
	{ method: "GET", name: "tail rest", prefix: "/tail", rest: true },
	{
		method: "GET",
		name: "inner rest",
		prefix: "/inner",
		rest: true,
		suffix: "/edit",
	},
	{ method: "GET", name: "static rest", prefix: "/frozen", rest: true },
	{ method: "GET", name: "native param", prefix: "/native", rest: false },
	{ method: "GET", name: "static param", prefix: "/still", rest: false },
	{ method: "GET", name: "optional param", prefix: "/optional", rest: false },
	{ method: "PURGE", name: "fallback param", prefix: "/purge", rest: false },
	{ method: "PURGE", name: "fallback rest", prefix: "/purges", rest: true },
	{
		method: "GET",
		name: "socket param",
		prefix: "/socket",
		rest: false,
		upgrade: true,
	},
	{
		method: "GET",
		name: "socket rest",
		prefix: "/sockets",
		rest: true,
		upgrade: true,
	},
];

const PARAM_VALUES = [
	"..",
	".",
	"%2e%2e",
	".%2E",
	"%2E",
	String.raw`a\b`,
	String.raw`..\secret`,
	"\\",
];

const REST_VALUES = [
	"../secret",
	"./secret",
	"a/../../secret",
	"a/..",
	"..",
	".",
	"a//../b",
	"%2e%2e/secret",
	"a/.%2E/secret",
	String.raw`a\b`,
	String.raw`..\secret`,
	String.raw`a/..\..\secret`,
];

// Bun keeps the raw target as the url behind each of these, relative or with an unnormalized origin
const INVALID_HOSTS = [
	"",
	"localhost/x",
	"localhost:x",
	"%",
	"[",
	"a b",
	"a@b",
	"localhost:99999",
];

const targetsOf = (kind: Kind): string[] =>
	(kind.rest ? REST_VALUES : PARAM_VALUES).map(
		(value) => `${kind.prefix}/${value}${kind.suffix ?? ""}`,
	);

const createApp = (calls: Map<string, number>): Cudenix<AnyModule> => {
	const respond = (name: string, params: unknown) => {
		calls.set(name, (calls.get(name) ?? 0) + 1);

		return ok(JSON.stringify(params));
	};

	return new Cudenix<AnyModule>(
		new Module()
			.group((module) =>
				module
					.middleware((_context, next) => {
						calls.set("chain", (calls.get("chain") ?? 0) + 1);

						return next();
					})
					.route("GET", "/static/...path", (context) =>
						respond("rest", context.request.params),
					)
					.route("GET", "/tail/...path?", (context) =>
						respond("tail rest", context.request.params),
					)
					.route("GET", "/inner/...path/edit", (context) =>
						respond("inner rest", context.request.params),
					)
					.route("GET", "/native/:name", (context) =>
						respond("native param", context.request.params),
					)
					.route("GET", "/optional/:name?", (context) =>
						respond("optional param", context.request.params),
					)
					.route("PURGE", "/purge/:name", (context) =>
						respond("fallback param", context.request.params),
					)
					.route("PURGE", "/purges/...path", (context) =>
						respond("fallback rest", context.request.params),
					)
					.ws("/socket/:room", {
						open() {
							calls.set("open", (calls.get("open") ?? 0) + 1);
						},
					})
					.ws("/sockets/...path", {
						open() {
							calls.set("open", (calls.get("open") ?? 0) + 1);
						},
					}),
			)
			.route("GET", "/frozen/...path", ok("frozen"))
			.route("GET", "/still/:name", ok("still")),
	);
};

const serve = (app: Cudenix<AnyModule>, mode: string): Served => {
	const unix = socketPath();
	const server =
		mode === "listen"
			? app.listen({ unix })
			: Bun.serve({ fetch: app.fetch, unix });

	return {
		async [Symbol.asyncDispose]() {
			await server.stop(true);
		},
		unix,
	};
};

const requestOf = (
	method: string,
	target: string,
	host: string | undefined,
	upgrade: boolean,
): string => {
	const fields = upgrade
		? Object.entries(HANDSHAKE)
				.map(([name, value]) => `${name}: ${value}\r\n`)
				.join("")
		: "";

	return host === undefined
		? `${method} ${target} HTTP/1.0\r\n${fields}\r\n`
		: `${method} ${target} HTTP/1.1\r\nHost: ${host}\r\n${fields}\r\n`;
};

describe("core/compile/compile raw targets", () => {
	it("should still see Bun hand the raw target as request.url without a valid Host header", async () => {
		const unix = socketPath();
		const server = Bun.serve({
			fetch: (request) => new Response(request.url),
			routes: { "/p/:id": (request) => new Response(request.params.id) },
			unix,
		});
		const connection = await openRawConnection(unix);
		const legacy = await openRawConnection(unix);
		const read = async (
			request: string,
			sender = connection,
		): Promise<string> => {
			const { body } = await sender.send(request);

			return new TextDecoder().decode(body);
		};

		try {
			for (const [target, host, url] of [
				["/a/../b/./c", "localhost", "http://localhost/b/c"],
				["/a/../b/./c", "localhost/x", "/a/../b/./c"],
				["/a/../b/./c", "", "/a/../b/./c"],
				["/a/../b/./c", "localhost:x", "http://localhost:x/a/../b/./c"],
				[String.raw`/a/..\b`, "%", String.raw`http://%/a/..\b`],
				["/p/%2e%2e", "localhost", ".."],
				[String.raw`/p/..\x`, "localhost", String.raw`..\x`],
			] as const) {
				expect({
					host,
					target,
					url: await read(
						`GET ${target} HTTP/1.1\r\nHost: ${host}\r\n\r\n`,
					),
				}).toEqual({ host, target, url });
			}

			expect(await read("GET /a/../b HTTP/1.0\r\n\r\n", legacy)).toBe(
				"/a/../b",
			);
			const rejected = await connection.send(
				"GET * HTTP/1.1\r\nHost: localhost\r\n\r\n",
			);

			expect(rejected.status).toBe(400);
			const closed = await connection
				.send("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
				.catch((error: unknown) => error);

			expect(closed).toEqual(
				new Error("connection closed before the response"),
			);
		} finally {
			connection.close();
			legacy.close();
			await server.stop(true);
		}
	});

	for (const mode of ["listen", "Bun.serve app.fetch"]) {
		it(`should answer 404 without running the route to every unsafe param of a raw target (${mode})`, async () => {
			const calls = new Map<string, number>();

			await using served = serve(createApp(calls), mode);

			const offenders: string[] = [];
			const check = (
				label: string,
				status: number,
				body: Uint8Array,
			): void => {
				if (status !== 404 || body.length > 0 || calls.size > 0) {
					offenders.push(
						`${label} -> ${status} ${new TextDecoder().decode(body)} ${JSON.stringify([...calls])}`,
					);
					calls.clear();
				}
			};

			for (const kind of KINDS) {
				const methods =
					kind.method === "GET" ? ["GET", "HEAD"] : [kind.method];

				for (const host of INVALID_HOSTS) {
					const connection = await openRawConnection(served.unix);

					try {
						for (const target of targetsOf(kind)) {
							for (const method of methods) {
								for (const form of [
									target,
									`http://localhost${target}`,
								]) {
									const isUpgrade =
										kind.upgrade === true &&
										method === "GET" &&
										form === target;
									const sender = isUpgrade
										? await openRawConnection(served.unix)
										: connection;

									try {
										const { body, status } =
											await sender.send(
												requestOf(
													method,
													form,
													host,
													isUpgrade,
												),
												method === "HEAD",
											);

										check(
											`${kind.name} ${method} ${form} Host: ${JSON.stringify(host)}`,
											status,
											body,
										);
									} finally {
										if (isUpgrade) {
											sender.close();
										}
									}
								}
							}
						}
					} finally {
						connection.close();
					}
				}

				for (const target of targetsOf(kind)) {
					for (const method of methods) {
						const connection = await openRawConnection(served.unix);

						try {
							const { body, status } = await connection.send(
								requestOf(method, target, undefined, false),
								method === "HEAD",
							);

							check(
								`${kind.name} ${method} ${target} HTTP/1.0`,
								status,
								body,
							);
						} finally {
							connection.close();
						}
					}
				}
			}

			expect(offenders).toEqual([]);
		});
	}

	it("should still see Bun hand a raw # inside a native param", async () => {
		const app = new Cudenix<AnyModule>(
			new Module()
				.route("GET", "/native/:name", (context) =>
					ok(context.request.params.name),
				)
				.route("PURGE", "/native/:name", (context) =>
					ok(context.request.params.name),
				),
		);

		await using served = serve(app, "listen");

		const answers: string[] = [];

		for (const method of ["GET", "PURGE"]) {
			const connection = await openRawConnection(served.unix);

			try {
				const { body } = await connection.send(
					requestOf(method, "/native/x#y", "localhost", false),
				);

				answers.push(`${method} ${new TextDecoder().decode(body)}`);
			} finally {
				connection.close();
			}
		}

		const memory = await app.fetch(
			new Request("http://localhost/native/x#y"),
		);

		answers.push(`app.fetch ${await memory.text()}`);

		expect(answers).toEqual(["GET x#y", "PURGE x", "app.fetch x"]);
	});

	it("should still serve the safe values of the same routes from a raw target", async () => {
		const calls = new Map<string, number>();

		await using served = serve(createApp(calls), "listen");

		const connection = await openRawConnection(served.unix);
		const read = async (
			request: string,
		): Promise<{ body: string; status: number }> => {
			const { body, status } = await connection.send(request);

			return { body: new TextDecoder().decode(body), status };
		};

		try {
			for (const [target, body] of [
				["/static/a/.b/..c/c.", '{"path":["a",".b","..c","c."]}'],
				["/static/a%20b/c", '{"path":["a b","c"]}'],
				["/tail/a//b/", '{"path":["a","","b",""]}'],
				["/inner/x/y/edit", '{"path":["x","y"]}'],
				["/native/...", '{"name":"..."}'],
				["/native/a%5Cb", String.raw`{"name":"a\\b"}`],
				["/optional/.a", '{"name":".a"}'],
				["/frozen/a/b", "frozen"],
				["/still/x", "still"],
			] as const) {
				for (const host of ["localhost", "localhost/x"]) {
					expect({
						host,
						target,
						...(await read(
							`GET ${target} HTTP/1.1\r\nHost: ${host}\r\n\r\n`,
						)),
					}).toEqual({ body, host, status: 200, target });
				}
			}

			expect(
				await read(
					"PURGE /purges/a/.b HTTP/1.1\r\nHost: localhost/x\r\n\r\n",
				),
			).toEqual({ body: '{"path":["a",".b"]}', status: 200 });
		} finally {
			connection.close();
		}
	});
});
