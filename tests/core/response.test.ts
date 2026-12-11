import { afterEach, beforeEach, describe, expect, it, type Mock, spyOn } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { type AnyFail, type AnyOk, fail, ok } from "@/core/reply";
import {
	classifyContent,
	CONTENT_BYTES,
	CONTENT_JSON,
	CONTENT_RESPONSE,
	CONTENT_STREAM,
	CONTENT_TEXT,
	type ContentKind,
	response,
} from "@/core/response";
import { StagedHeaders } from "@/utils/headers/staged-headers";
import { IN_MEMORY_REQUESTS } from "@/utils/requests/in-memory-requests";

import { formData } from "../helpers/form-data";
import { serveApp } from "../helpers/serve-app";
import { socketPath } from "../helpers/socket-path";

interface BinaryExchange extends Exchange {
	client: Wire;
}

interface Exchange {
	memory: Wire;
	network: Wire;
}

type Reply = AnyFail | AnyOk;

interface Wire {
	body: string;
	headers: Headers;
	status: number;
}

class Point {
	x = 1;
}

class Redirected extends Response {}

class Ticks {
	async *[Symbol.asyncIterator](): AsyncGenerator<string> {
		yield "t1";
		yield "t2";
	}
}

const FILE = Bun.file(`${import.meta.dir}/../fixtures/small.txt`);

const JSON_TYPE = "application/json;charset=utf-8";

const TEXT_TYPE = "text/plain;charset=utf-8";

const BINARY_TYPE = "application/octet-stream";

const FORM_TYPE = "application/x-www-form-urlencoded;charset=UTF-8";

const read = async (result: Response): Promise<Wire> => {
	const { headers, status } = result;

	return { body: await result.text(), headers, status };
};

const exchange = async (module: AnyModule, init?: RequestInit): Promise<Exchange> => {
	await using server = serveApp(module);

	return {
		memory: await read(await server.app.fetch(new Request(server.url("/a"), init))),
		network: await read(await server.fetch("/a", init)),
	};
};

const binaryExchange = async (module: AnyModule, init?: RequestInit): Promise<BinaryExchange> => {
	await using server = serveApp(module);

	const marked = new Request(server.url("/a"), init);

	IN_MEMORY_REQUESTS.add(marked);

	return {
		client: await read(await server.app.fetch(marked)),
		memory: await read(await server.app.fetch(new Request(server.url("/a"), init))),
		network: await read(await server.fetch("/a", init)),
	};
};

const stream = (): ReadableStream<Uint8Array> =>
	new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode("v1"));
			controller.close();
		},
	});

const ticks = async function* (): AsyncGenerator<string> {
	yield "t1";
	yield "t2";
};

const iterableDictionary = (): AsyncIterable<string> =>
	Object.assign(Object.create(null) as object, { [Symbol.asyncIterator]: ticks });

const consumed = (staged: boolean): AnyModule =>
	new Module()
		.route("GET", "/a", async (context) => {
			const raw = new Response("raw");

			await raw.text();

			if (staged) {
				context.response.headers.set("x-a", "v1");
			}

			return ok(raw);
		})
		.route("GET", "/b/:x?", async () => {
			const raw = new Response("raw");

			await raw.text();

			return ok(raw);
		});

const missing = (): AnyModule => {
	const path = `${tmpdir()}/cudenix-missing-${crypto.randomUUID()}.txt`;

	return new Module()
		.route("GET", "/a", () => ok(Bun.file(path)))
		.route("GET", "/b", (context) => {
			context.response.headers.set("x-a", "v1");

			return ok(Bun.file(path), { status: 201 });
		})
		.route("GET", "/c", (context) => {
			context.response.headers.set("x-a", "v1");
			context.response.cookies.set("a", "1");

			return ok(Bun.file(path));
		});
};

const dictionary = (): Record<string, string> => {
	const value = Object.create(null) as Record<string, string>;

	value.a = "v1";

	return value;
};

describe("core/response", () => {
	describe("classifyContent", () => {
		it.each([
			["a plain object", { a: "v1" }],
			["an array", [1, 2]],
			["a null-prototype dictionary", dictionary()],
			["an object delegating to a plain object", Object.create({})],
			["null", null],
			["undefined", undefined],
			["a number", 42],
			["zero", 0],
			["a boolean", false],
			["a bigint", 1n],
			["a class instance", new Point()],
			["a Date", new Date(0)],
			["a Map", new Map()],
			["an Error", new Error("v1")],
		] as const)("should classify %s as JSON", (_, content) => {
			expect(classifyContent(content)).toBe(CONTENT_JSON);
		});

		it.each([
			["a Response", new Response("v1")],
			["a Response subclass", new Redirected("v1")],
		] as const)("should classify %s as a Response", (_, content) => {
			expect(classifyContent(content)).toBe(CONTENT_RESPONSE);
		});

		it.each([
			["a string", "v1"],
			["an empty string", ""],
		] as const)("should classify %s as text", (_, content) => {
			expect(classifyContent(content)).toBe(CONTENT_TEXT);
		});

		it.each([
			["an ArrayBuffer", new ArrayBuffer(2)],
			["a Uint8Array", new Uint8Array(2)],
			["a DataView", new DataView(new ArrayBuffer(2))],
			["URLSearchParams", new URLSearchParams("a=v1")],
		] as const)("should classify %s as bytes", (_, content) => {
			expect(classifyContent(content)).toBe(CONTENT_BYTES);
		});

		it.each([
			["a Blob", new Blob(["v1"])],
			["a Bun.file", FILE],
			["a ReadableStream", stream()],
			["FormData", formData()],
			["an async generator", ticks()],
			["an async iterable class instance", new Ticks()],
			["a plain object with an async iterator", { [Symbol.asyncIterator]: ticks }],
			["a null-prototype async iterable", iterableDictionary()],
		] as const)("should classify %s as a stream", (_, content) => {
			expect(classifyContent(content)).toBe(CONTENT_STREAM);
		});

		it("should number the five kinds from zero", () => {
			const kinds: ContentKind[] = [
				CONTENT_JSON,
				CONTENT_RESPONSE,
				CONTENT_TEXT,
				CONTENT_BYTES,
				CONTENT_STREAM,
			];

			expect(kinds).toEqual([0, 1, 2, 3, 4]);
		});
	});

	describe("json content", () => {
		it.each([
			["an object", () => ({ a: "v1", b: 2 }), '{"a":"v1","b":2}'],
			["an array", () => [1, 2, 3], "[1,2,3]"],
			["a null-prototype dictionary", dictionary, '{"a":"v1"}'],
			[
				"an object delegating to a plain object",
				() => Object.assign(Object.create({ inherited: "v1" }) as object, { own: "v2" }),
				'{"own":"v2"}',
			],
			["a number", () => 42, "42"],
			["zero", () => 0, "0"],
			["a boolean", () => false, "false"],
			["a class instance", () => new Point(), '{"x":1}'],
			["a Date", () => new Date(0), '"1970-01-01T00:00:00.000Z"'],
			["a Map", () => new Map([["a", "v1"]]), "{}"],
			["an Error", () => new Error("secret"), "{}"],
		] satisfies [string, () => unknown, string][])(
			"should serialize %s as JSON in memory and over the network",
			async (_, create, expected) => {
				const { memory, network } = await exchange(
					new Module().route("GET", "/a", () => ok(create())),
				);

				for (const wire of [memory, network]) {
					expect(wire.status).toBe(200);
					expect(wire.headers.get("content-type")).toBe(JSON_TYPE);
					expect(wire.body).toBe(expected);
				}
			},
		);

		it("should serialize the store dictionary as JSON", async () => {
			const { network } = await exchange(
				new Module()
					.store(() => ({ a: "v1" }))
					.route("GET", "/a", (context) => ok(context.store)),
			);

			expect(network.headers.get("content-type")).toBe(JSON_TYPE);
			expect(network.body).toBe('{"a":"v1"}');
		});

		it("should serialize a fail object under its status", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", () => fail({ error: "invalid" }, { status: 422 })),
			);

			expect(network.status).toBe(422);
			expect(network.body).toBe('{"error":"invalid"}');
		});

		describe("unserializable content", () => {
			let errors: Mock<typeof console.error>;

			beforeEach(() => {
				errors = spyOn(console, "error").mockReturnValue(undefined);
			});

			afterEach(() => {
				errors.mockRestore();
			});

			it("should answer an empty 500 for a bare bigint", async () => {
				const { memory, network } = await exchange(
					// @ts-expect-error
					new Module().route("GET", "/a", () => ok(1n)),
				);

				for (const wire of [memory, network]) {
					expect(wire.status).toBe(500);
					expect(wire.body).toBe("");
				}

				expect(errors).toHaveBeenCalledTimes(2);
			});

			it("should see Bun throw on a toJSON that returns undefined, and answer it like a bare bigint, from a handler and from a static route", async () => {
				const unserializable = { toJSON: (): undefined => undefined };

				expect(() => Response.json(unserializable)).toThrow(
					new TypeError("Value is not JSON serializable"),
				);

				const wires: [string, number, string, [string, string][]][] = [];

				for (const content of [1n, unserializable]) {
					const { memory, network } = await exchange(
						new Module().route("GET", "/a", () => ok(content as never)),
					);

					for (const [via, wire] of [
						["memory", memory],
						["network", network],
					] as const) {
						wires.push([
							via,
							wire.status,
							wire.body,
							[...wire.headers].filter(([name]) => name !== "date"),
						]);
					}

					const app = new Cudenix(new Module().route("GET", "/a", ok(content as never)));

					expect(() => app.fetch(new Request("http://localhost/a"))).toThrow(TypeError);
				}

				expect(wires.slice(2)).toEqual(wires.slice(0, 2));
				expect(wires[0]!.slice(1, 3)).toEqual([500, ""]);
				expect(errors).toHaveBeenCalledTimes(4);
			});
		});
	});

	describe("body content", () => {
		it.each([
			["a string", () => "v1", "v1"],
			["an empty string", () => "", ""],
			["an ArrayBuffer", () => new TextEncoder().encode("v1").buffer, "v1"],
			["a Uint8Array", () => new TextEncoder().encode("v1"), "v1"],
			["URLSearchParams", () => new URLSearchParams("a=v1"), "a=v1"],
			["a Blob", () => new Blob(["v1"]), "v1"],
			["a ReadableStream", stream, "v1"],
			["an async generator", ticks, "t1t2"],
			["an async iterable class instance", () => new Ticks(), "t1t2"],
			[
				"a plain object with an async iterator",
				() => ({ [Symbol.asyncIterator]: ticks }),
				"t1t2",
			],
			["a null-prototype async iterable", iterableDictionary, "t1t2"],
		] satisfies [string, () => unknown, string][])(
			"should send %s as the body",
			async (_, create, expected) => {
				const { memory, network } = await exchange(
					new Module().route("GET", "/a", () => ok(create())),
				);

				for (const wire of [memory, network]) {
					expect(wire.status).toBe(200);
					expect(wire.body).toBe(expected);
				}
			},
		);

		it("should send a Bun.file with its own content-type", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", () => ok(Bun.file(FILE.name!))),
			);

			for (const wire of [memory, network]) {
				expect(wire.headers.get("content-type")).toBe(FILE.type);
				expect(wire.body).toBe(await FILE.text());
			}
		});

		it("should send FormData as multipart", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", () => ok(formData())),
			);

			for (const wire of [memory, network]) {
				expect(wire.headers.get("content-type")).toStartWith(
					"multipart/form-data; boundary=",
				);
				expect(wire.body).toContain('name="a"');
			}
		});

		it("should carry a custom status onto a text body", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", () => ok("v1", { status: 201 })),
			);

			expect(network.status).toBe(201);
			expect(network.body).toBe("v1");
		});

		it("should default a fail text body to 400", async () => {
			const { network } = await exchange(new Module().route("GET", "/a", () => fail("nope")));

			expect(network.status).toBe(400);
			expect(network.body).toBe("nope");
		});
	});

	describe("implicit content-type", () => {
		it("should leave a string without a content-type in memory, also for client(app), and let Bun add it over the network", async () => {
			const { client, memory, network } = await binaryExchange(
				new Module().route("GET", "/a", () => ok("v1")),
			);

			expect(memory.headers.get("content-type")).toBeNull();
			expect(client.headers.get("content-type")).toBeNull();
			expect(client.body).toBe("v1");
			expect(network.headers.get("content-type")).toBe(TEXT_TYPE);
		});
	});

	describe("binary content-type", () => {
		const streams = [
			["a ReadableStream", stream],
			["an async iterable", ticks],
		] satisfies [string, () => unknown][];

		it.each(streams)(
			"should send %s as application/octet-stream in memory and over the network, so no browser sniffs it",
			async (_, create) => {
				for (const [status, module] of [
					[200, new Module().route("GET", "/a", () => ok(create()))],
					[202, new Module().route("GET", "/a", () => ok(create(), { status: 202 }))],
					[
						201,
						new Module().route("GET", "/a", (context) => {
							context.response.headers.set("x-a", "v1");

							return ok(create(), { status: 201 });
						}),
					],
				] as const) {
					const answers = await binaryExchange(module);
					const heads = await binaryExchange(module, { method: "HEAD" });

					for (const wire of [answers.client, answers.memory, answers.network]) {
						expect(wire.status).toBe(status);
						expect(wire.headers.get("content-type")).toBe(BINARY_TYPE);
						expect(wire.body).not.toBe("");
					}

					for (const wire of [heads.client, heads.memory, heads.network]) {
						expect(wire.headers.get("content-type")).toBe(BINARY_TYPE);
						expect(wire.body).toBe("");
					}
				}
			},
		);

		it.each(streams)(
			"should keep the content-type a handler stages for %s",
			async (_, create) => {
				const { client, memory, network } = await binaryExchange(
					new Module().route("GET", "/a", (context) => {
						context.response.headers.set("content-type", "text/csv");

						return ok(create(), { status: 201 });
					}),
				);

				for (const wire of [client, memory, network]) {
					expect(wire.status).toBe(201);
					expect(wire.headers.get("content-type")).toBe("text/csv");
					expect(wire.body).not.toBe("");
				}
			},
		);

		const binaries = [
			["a Uint8Array", () => new TextEncoder().encode("v1")],
			["an ArrayBuffer", () => new TextEncoder().encode("v1").buffer],
			["a DataView", () => new DataView(new TextEncoder().encode("v1").buffer)],
		] satisfies [string, () => ArrayBuffer | ArrayBufferView][];

		it.each(binaries)(
			"should send %s as application/octet-stream to the in-memory client and over the network, and without a type to a bare app.fetch",
			async (_, create) => {
				const { client, memory, network } = await binaryExchange(
					new Module().route("GET", "/a", () => ok(create())),
				);

				for (const wire of [client, network]) {
					expect(wire.status).toBe(200);
					expect(wire.headers.get("content-type")).toBe(BINARY_TYPE);
					expect(wire.body).toBe("v1");
				}

				expect(memory.headers.get("content-type")).toBeNull();
				expect(memory.body).toBe("v1");
			},
		);

		it.each([
			["an empty Uint8Array", () => new Uint8Array(0)],
			["an empty ArrayBuffer", () => new ArrayBuffer(0)],
			["an empty DataView", () => new DataView(new ArrayBuffer(0))],
		] satisfies [string, () => ArrayBuffer | ArrayBufferView][])(
			"should send %s without a type to the in-memory client, a bare app.fetch and over the network, GET and HEAD, as Bun serves empty bytes",
			async (_, create) => {
				for (const [status, module] of [
					[200, new Module().route("GET", "/a", () => ok(create()))],
					[201, new Module().route("GET", "/a", () => ok(create(), { status: 201 }))],
					[
						201,
						new Module().route("GET", "/a", (context) => {
							context.response.headers.set("x-a", "v1");

							return ok(create(), { status: 201 });
						}),
					],
				] as const) {
					const answers = await binaryExchange(module);
					const heads = await binaryExchange(module, { method: "HEAD" });

					for (const wire of [
						answers.client,
						answers.memory,
						answers.network,
						heads.client,
						heads.memory,
						heads.network,
					]) {
						expect(wire.status).toBe(status);
						expect(wire.headers.get("content-type")).toBeNull();
						expect(wire.body).toBe("");
					}
				}
			},
		);

		it.each(binaries)(
			"should send %s as application/octet-stream under a custom status",
			async (_, create) => {
				const { client, memory, network } = await binaryExchange(
					new Module().route("GET", "/a", () => ok(create(), { status: 201 })),
				);

				for (const wire of [client, network]) {
					expect(wire.status).toBe(201);
					expect(wire.headers.get("content-type")).toBe(BINARY_TYPE);
				}

				expect(memory.headers.get("content-type")).toBeNull();
			},
		);

		it.each(binaries)(
			"should send %s as application/octet-stream under a custom status next to a staged header",
			async (_, create) => {
				const { client, memory, network } = await binaryExchange(
					new Module().route("GET", "/a", (context) => {
						context.response.headers.set("x-a", "v1");

						return ok(create(), { status: 201 });
					}),
				);

				for (const wire of [client, network]) {
					expect(wire.status).toBe(201);
					expect(wire.headers.get("x-a")).toBe("v1");
					expect(wire.headers.get("content-type")).toBe(BINARY_TYPE);
				}

				expect(memory.status).toBe(201);
				expect(memory.headers.get("x-a")).toBe("v1");
				expect(memory.headers.get("content-type")).toBeNull();
			},
		);

		it.each(binaries)(
			"should send %s as application/octet-stream next to a staged header without a content-type",
			async (_, create) => {
				const { client, memory, network } = await binaryExchange(
					new Module().route("GET", "/a", (context) => {
						context.response.headers.set("x-a", "v1");

						return ok(create());
					}),
				);

				for (const wire of [client, network]) {
					expect(wire.headers.get("x-a")).toBe("v1");
					expect(wire.headers.get("content-type")).toBe(BINARY_TYPE);
					expect(wire.body).toBe("v1");
				}

				expect(memory.headers.get("x-a")).toBe("v1");
				expect(memory.headers.get("content-type")).toBeNull();
			},
		);

		it.each(binaries)(
			"should keep the content-type a handler stages for %s",
			async (_, create) => {
				const { client, memory, network } = await binaryExchange(
					new Module().route("GET", "/a", (context) => {
						context.response.headers.set("content-type", "image/png");

						return ok(create());
					}),
				);

				for (const wire of [client, memory, network]) {
					expect(wire.headers.get("content-type")).toBe("image/png");
					expect(wire.body).toBe("v1");
				}
			},
		);

		it.each(binaries)(
			"should keep the content-type a middleware stages for %s",
			async (_, create) => {
				const { client, memory, network } = await binaryExchange(
					new Module()
						.middleware(async (context, next) => {
							context.response.headers.set("content-type", "application/pdf");

							return next();
						})
						.route("GET", "/a", () => ok(create())),
				);

				for (const wire of [client, memory, network]) {
					expect(wire.headers.get("content-type")).toBe("application/pdf");
				}
			},
		);

		it("should keep the urlencoded content-type of URLSearchParams with and without a staged header", async () => {
			for (const stage of [false, true]) {
				const { client, memory, network } = await binaryExchange(
					new Module().route("GET", "/a", (context) => {
						if (stage) {
							context.response.headers.set("x-a", "v1");
						}

						return ok(new URLSearchParams("a=v1"));
					}),
				);

				for (const wire of [client, memory, network]) {
					expect(wire.headers.get("content-type")).toBe(FORM_TYPE);
					expect(wire.body).toBe("a=v1");
				}
			}
		});

		it.each([
			["a function", () => ok(new TextEncoder().encode("v1"))],
			["a static", ok(new TextEncoder().encode("v1"))],
		] as const)(
			"should answer HEAD on %s binary route with the content-type and no body",
			async (_, handler) => {
				const { client, memory, network } = await binaryExchange(
					new Module().route("GET", "/a", handler),
					{ method: "HEAD" },
				);

				for (const wire of [client, memory, network]) {
					expect(wire.status).toBe(200);
					expect(wire.headers.get("content-type")).toBe(BINARY_TYPE);
					expect(wire.body).toBe("");
				}
			},
		);

		it("should serve a static binary envelope from Bun's native table with the content-type", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", ok(new TextEncoder().encode("v1"))),
			);

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");
			const memory = await server.app.fetch(new Request(server.url("/a")));

			for (const wire of [first, second, memory]) {
				expect(wire.headers.get("content-type")).toBe(BINARY_TYPE);
				expect(await wire.text()).toBe("v1");
			}

			expect(server.fallbackCalls()).toBe(0);
		});
	});

	describe("missing file", () => {
		let errors: Mock<typeof console.error>;

		beforeEach(() => {
			errors = spyOn(console, "error").mockReturnValue(undefined);
		});

		afterEach(() => {
			errors.mockRestore();
		});

		it.each(["/a", "/b", "/c"])(
			"should answer %s with an empty 500 without staged headers or cookies to the in-memory client and over the network, as Bun does when it serves it",
			async (path) => {
				await using server = serveApp(missing());

				const marked = new Request(server.url(path));

				IN_MEMORY_REQUESTS.add(marked);

				const client = await read(await server.app.fetch(marked));
				const network = await read(await server.fetch(path));

				for (const wire of [client, network]) {
					expect(wire.status).toBe(500);
					expect(wire.headers.get("x-a")).toBeNull();
					expect(wire.headers.get("set-cookie")).toBeNull();
					expect(wire.body).toBe("");
				}

				expect([...client.headers]).toEqual([]);

				expect(errors).toHaveBeenCalledTimes(2);

				for (const [error] of errors.mock.calls) {
					expect(error).toMatchObject({ code: "ENOENT" });
				}
			},
		);

		it.each(["/a", "/b", "/c"])(
			"should answer HEAD of %s with an empty 500 in memory, to the in-memory client, and over the network",
			async (path) => {
				await using server = serveApp(missing());

				const marked = new Request(server.url(path), { method: "HEAD" });

				IN_MEMORY_REQUESTS.add(marked);

				for (const wire of [
					await read(
						await server.app.fetch(new Request(server.url(path), { method: "HEAD" })),
					),
					await read(await server.app.fetch(marked)),
					await read(await server.fetch(path, { method: "HEAD" })),
				]) {
					expect(wire.status).toBe(500);
					expect(wire.headers.get("x-a")).toBeNull();
					expect(wire.headers.get("set-cookie")).toBeNull();
					expect(wire.headers.get("content-type")).toBeNull();
					expect(wire.body).toBe("");
				}

				expect(errors).toHaveBeenCalledTimes(3);
			},
		);

		it("should answer a bare app.fetch GET with an empty 500, as its HEAD", async () => {
			const result = await read(
				await new Cudenix(missing()).fetch(new Request("http://localhost/a")),
			);

			expect(result.status).toBe(500);
			expect(result.body).toBe("");
			expect(errors.mock.calls[0]![0]).toMatchObject({ code: "ENOENT" });
		});
	});

	describe("unservable file", () => {
		let errors: Mock<typeof console.error>;
		let root: string;

		beforeEach(async () => {
			errors = spyOn(console, "error").mockReturnValue(undefined);
			root = await mkdtemp(nodePath.join(tmpdir(), "cudenix-unservable-"));

			await writeFile(nodePath.join(root, "locked.txt"), "v1");
			await chmod(nodePath.join(root, "locked.txt"), 0o000);
		});

		afterEach(async () => {
			errors.mockRestore();
			await rm(root, { force: true, recursive: true });
		});

		const files = (): AnyModule =>
			new Module()
				.route("GET", "/missing", () => ok(Bun.file(nodePath.join(root, "missing.txt"))))
				.route("GET", "/directory", () => ok(Bun.file(root)))
				.route("GET", "/locked", () => ok(Bun.file(nodePath.join(root, "locked.txt"))));

		it.each(["/missing", "/directory", "/locked"] as const)(
			"should answer GET and HEAD of %s with an empty 500 in memory, to the in-memory client and over the network",
			async (route) => {
				await using server = serveApp(files());

				for (const method of ["GET", "HEAD"]) {
					const marked = new Request(server.url(route), { method });

					IN_MEMORY_REQUESTS.add(marked);

					for (const wire of [
						await read(
							await new Cudenix(files()).fetch(
								new Request(server.url(route), { method }),
							),
						),
						await read(await server.app.fetch(marked)),
						await read(await server.fetch(route, { method })),
					]) {
						expect(wire.status).toBe(500);
						expect(wire.headers.get("content-type")).toBeNull();
						expect(wire.body).toBe("");
					}
				}

				expect(errors).toHaveBeenCalledTimes(6);
			},
		);

		it("should leave GET and HEAD of an unservable file to a Bun.serve({ fetch: app.fetch }) without an error handler, which answers an empty 404, or 403 when unreadable, in development and production", async () => {
			const child = Bun.spawn(
				[
					process.execPath,
					"-e",
					`import nodePath from "node:path";
import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
const root = ${JSON.stringify(root)};
const app = new Cudenix(new Module()
	.route("GET", "/missing", () => ok(Bun.file(nodePath.join(root, "missing.txt"))))
	.route("GET", "/directory", () => ok(Bun.file(root)))
	.route("GET", "/locked", () => ok(Bun.file(nodePath.join(root, "locked.txt")))));
const logged = [];
console.error = (error) => { logged.push(error); };
const answers = [];
for (const development of [true, false]) {
	const server = Bun.serve({ development, fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
	for (const route of ["/missing", "/directory", "/locked"]) {
		for (const method of ["GET", "HEAD"]) {
			const result = await fetch("http://127.0.0.1:" + server.port + route, { method });
			answers.push([development, route, method, result.status, result.headers.get("content-type"), result.headers.get("content-length"), await result.text()]);
		}
	}
	await server.stop(true);
}
process.stdout.write(JSON.stringify([answers, logged.length]));`,
				],
				{ cwd: `${import.meta.dir}/../..`, stderr: "ignore", stdout: "pipe" },
			);
			const [output, code] = await Promise.all([
				new Response(child.stdout).text(),
				child.exited,
			]);

			expect(code).toBe(0);
			expect(JSON.parse(output)).toEqual([
				[true, false].flatMap((development) =>
					(
						[
							["/missing", 404],
							["/directory", 404],
							["/locked", 403],
						] as const
					).flatMap(([route, status]) =>
						["GET", "HEAD"].map((method) => [
							development,
							route,
							method,
							status,
							null,
							"0",
							"",
						]),
					),
				),
				0,
			]);
		});

		it.each([
			["/missing", "ENOENT"],
			["/directory", "EISDIR"],
			["/locked", "EACCES"],
		] as const)(
			"should leave GET and HEAD of %s to the error handler of a Bun.serve({ fetch: app.fetch }), which Bun hands %s",
			async (route, code) => {
				const unix = socketPath();
				const codes: unknown[] = [];
				const foreign = Bun.serve({
					error: (error) => {
						codes.push((error as NodeJS.ErrnoException).code);

						return new Response("handled", { status: 503 });
					},
					fetch: new Cudenix(files()).fetch,
					unix,
				});

				try {
					const get = await read(await fetch(`http://localhost${route}`, { unix }));
					const head = await read(
						await fetch(`http://localhost${route}`, { method: "HEAD", unix }),
					);

					expect([get.status, get.body, head.status, head.body]).toEqual([
						503,
						"handled",
						503,
						"",
					]);
					expect(codes).toEqual([code, code]);
					expect(errors).not.toHaveBeenCalled();
				} finally {
					await foreign.stop(true);
				}
			},
		);

		const serveBare = (): { codes: unknown[]; server: Bun.Server<undefined>; unix: string } => {
			const unix = socketPath();
			const codes: unknown[] = [];

			return {
				codes,
				server: Bun.serve({
					development: false,
					error: (error) => {
						codes.push((error as NodeJS.ErrnoException).code);

						return new Response(undefined, { status: 500 });
					},
					fetch: (request) =>
						new Response(
							Bun.file(nodePath.join(root, new URL(request.url).pathname.slice(1))),
						),
					unix,
				}),
				unix,
			};
		};

		it.each([
			["missing.txt", "ENOENT"],
			["", "EISDIR"],
			["locked.txt", "EACCES"],
		])(
			"should see Bun hand the HEAD of an unservable Bun.file %j to its error handler, as its GET, with %s",
			async (name, code) => {
				const { codes, server, unix } = serveBare();

				try {
					const head = await fetch(`http://localhost/${name}`, { method: "HEAD", unix });
					const get = await fetch(`http://localhost/${name}`, { unix });

					await head.arrayBuffer();
					await get.arrayBuffer();

					expect([
						head.status,
						head.headers.get("content-type"),
						head.headers.get("content-length"),
					]).toEqual([500, null, null]);
					expect([
						get.status,
						get.headers.get("content-type"),
						get.headers.get("content-length"),
					]).toEqual([500, null, "0"]);
					expect(codes).toEqual([code, code]);
				} finally {
					await server.stop(true);
				}
			},
		);

		it("should see a Bun.serve without an error handler answer GET and HEAD of a missing Bun.file with an empty 404, and of an unreadable one with 403, also in development", () => {
			const unix = socketPath();
			const probe = Bun.spawnSync(
				[
					process.execPath,
					"-e",
					`const answers = [];
for (const development of [true, false]) {
	for (const name of ["missing.txt", "locked.txt"]) {
		const server = Bun.serve({ development, fetch: () => new Response(Bun.file(${JSON.stringify(root)} + "/" + name)), unix: ${JSON.stringify(unix)} });
		for (const method of ["GET", "HEAD"]) {
			const result = await fetch("http://localhost/", { method, unix: ${JSON.stringify(unix)} });
			answers.push([development, name, method, result.status, result.headers.get("content-type"), await result.text()]);
		}
		await server.stop(true);
	}
}
console.log(JSON.stringify(answers));`,
				],
				{ stderr: "ignore" },
			);

			expect(JSON.parse(probe.stdout.toString())).toEqual(
				[true, false].flatMap((development) =>
					[
						["missing.txt", 404],
						["locked.txt", 403],
					].flatMap(([name, status]) =>
						["GET", "HEAD"].map((method) => [
							development,
							name,
							method,
							status,
							null,
							"",
						]),
					),
				),
			);
		});

		it("should see Bun drop the type of an unservable Bun.file from the 500 its error handler answers", async () => {
			const { server, unix } = serveBare();

			try {
				for (const method of ["GET", "HEAD"]) {
					const result = await fetch("http://localhost/missing.json", { method, unix });

					expect(result.status).toBe(500);
					expect(result.headers.get("content-type")).toBeNull();
					await result.arrayBuffer();
				}
			} finally {
				await server.stop(true);
			}
		});
	});

	describe("content-type before body", () => {
		it.each([
			["FormData", formData, "multipart/form-data; boundary="],
			["a typed Blob", () => new Blob(["a,b"], { type: "text/csv" }), "text/csv"],
			[
				"URLSearchParams",
				() => new URLSearchParams("a=v1"),
				"application/x-www-form-urlencoded;charset=UTF-8",
			],
		] as const)(
			"should keep the implicit content-type of %s when headers are read first",
			async (_, create, expected) => {
				const result = await new Cudenix(
					new Module().route("GET", "/a", () => ok(create())),
				).fetch(new Request("http://localhost/a"));

				expect(result.headers.get("content-type")).toStartWith(expected);
			},
		);

		it.each([
			["FormData", formData, "multipart/form-data; boundary="],
			["a typed Blob", () => new Blob(["a,b"], { type: "text/csv" }), "text/csv"],
			[
				"URLSearchParams",
				() => new URLSearchParams("a=v1"),
				"application/x-www-form-urlencoded;charset=UTF-8",
			],
		] as const)(
			"should keep the implicit content-type of %s with a staged header even when the body is read first",
			async (_, create, expected) => {
				const result = await new Cudenix(
					new Module().route("GET", "/a", (context) => {
						context.response.headers.set("x-a", "v1");

						return ok(create());
					}),
				).fetch(new Request("http://localhost/a"));

				expect(result.body).not.toBeNull();
				expect(result.headers.get("content-type")).toStartWith(expected);
			},
		);

		it.each([
			["FormData", formData, "multipart/form-data; boundary="],
			["a typed Blob", () => new Blob(["a,b"], { type: "text/csv" }), "text/csv"],
			[
				"URLSearchParams",
				() => new URLSearchParams("a=v1"),
				"application/x-www-form-urlencoded;charset=UTF-8",
			],
		] as const)(
			"should see Bun keep the implicit content-type of %s when the body is read first",
			(_, create, expected) => {
				const result = new Response(create());

				expect(result.body).not.toBeNull();
				expect(result.headers.get("content-type")).toStartWith(expected);
			},
		);
	});

	describe("empty content", () => {
		it.each([
			["a fail without content under 401", () => fail(undefined, { status: 401 }), 401],
			["a fail with null content", () => fail(null), 400],
			["a fail with null content under 404", () => fail(null, { status: 404 }), 404],
			["an ok with null content under 202", () => ok(null, { status: 202 }), 202],
			["an ok with null content under 201", () => ok(null, { status: 201 }), 201],
			["an ok with null content", () => ok(null), 204],
			["an ok with undefined content", () => ok(undefined), 204],
			["an ok with undefined content under 205", () => ok(undefined, { status: 205 }), 205],
			["an ok with null content under 205", () => ok(null, { status: 205 }), 205],
		] satisfies [string, () => Reply, number][])(
			"should answer %s with its status and no body",
			async (_, create, status) => {
				const { memory, network } = await exchange(
					new Module().route("GET", "/a", (): Reply => create()),
				);

				for (const wire of [memory, network]) {
					expect(wire.status).toBe(status);
					expect(wire.headers.get("content-type")).toBeNull();
					expect(wire.body).toBe("");
				}
			},
		);

		it("should keep the status of an empty fail with a staged header", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("www-authenticate", "Bearer");

					return fail(undefined, { status: 401 });
				}),
			);

			for (const wire of [memory, network]) {
				expect(wire.status).toBe(401);
				expect(wire.headers.get("www-authenticate")).toBe("Bearer");
				expect(wire.body).toBe("");
			}
		});

		it("should redirect with a staged location and an empty 302", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("location", "/b");

					return ok(null, { status: 302 });
				}),
				{ redirect: "manual" },
			);

			for (const wire of [memory, network]) {
				expect(wire.status).toBe(302);
				expect(wire.headers.get("location")).toBe("/b");
			}
		});

		it("should answer a static empty fail with its status", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", fail(null, { status: 401 })),
			);

			for (const wire of [memory, network]) {
				expect(wire.status).toBe(401);
				expect(wire.body).toBe("");
			}
		});

		it("should serve a static null envelope as a prebuilt 204", async () => {
			const { network } = await exchange(new Module().route("GET", "/a", ok(null)));

			expect(network.status).toBe(204);
			expect(network.body).toBe("");
		});

		it("should carry staged headers onto a 204", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("x-a", "v1");

					return ok(null);
				}),
			);

			expect(network.status).toBe(204);
			expect(network.headers.get("x-a")).toBe("v1");
			expect(network.body).toBe("");
		});

		it("should answer 204 when the chain ends without a reply", async () => {
			const { memory, network } = await exchange(
				new Module()
					// @ts-expect-error
					.middleware(() => undefined)
					.route("GET", "/a", () => ok("v1")),
			);

			for (const wire of [memory, network]) {
				expect(wire.status).toBe(204);
				expect(wire.body).toBe("");
			}
		});

		it("should answer 204 with the staged headers when the chain ends without a reply", async () => {
			const { memory, network } = await exchange(
				new Module()
					// @ts-expect-error
					.middleware((context) => {
						context.response.headers.set("x-a", "v1");
					})
					.route("GET", "/a", () => ok("v1")),
			);

			for (const wire of [memory, network]) {
				expect(wire.status).toBe(204);
				expect(wire.headers.get("x-a")).toBe("v1");
				expect(wire.body).toBe("");
			}
		});
	});

	describe("raw response", () => {
		describe("whose body was already read", () => {
			let errors: Mock<typeof console.error>;

			beforeEach(() => {
				errors = spyOn(console, "error").mockReturnValue(undefined);
			});

			afterEach(() => {
				errors.mockRestore();
			});

			it.each([
				["without", false],
				["with", true],
			] as const)(
				"should answer an empty 500 %s staged headers in memory, on a native route and on the fallback",
				async (_, staged) => {
					await using server = serveApp(consumed(staged));

					const answers = [
						await server.app.fetch(new Request(server.url("/a"))),
						await server.fetch("/a"),
						await server.fetch("/b"),
					];

					for (const answer of answers) {
						expect(answer.status).toBe(500);
						expect(await answer.text()).toBe("");
					}

					expect(errors).toHaveBeenCalledTimes(3);

					for (const [error] of errors.mock.calls) {
						expect(error).toEqual(
							new TypeError(
								"a route returned a Response whose body was already read",
							),
						);
					}
				},
			);
		});

		it("should pass a Response through with its own status and headers", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", () =>
					ok(new Response("raw", { headers: { "x-custom": "v1" }, status: 207 })),
				),
			);

			for (const wire of [memory, network]) {
				expect(wire.status).toBe(207);
				expect(wire.headers.get("x-custom")).toBe("v1");
				expect(wire.body).toBe("raw");
			}
		});

		it("should pass a Response subclass through instead of serializing it", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", () => ok(new Redirected("v1", { status: 201 }))),
			);

			expect(network.status).toBe(201);
			expect(network.body).toBe("v1");
		});

		it("should return the very Response the handler created", async () => {
			let created: Response | undefined;

			const result = await new Cudenix(
				new Module().route("GET", "/a", () => {
					created = new Response("raw");

					return ok(created);
				}),
			).fetch(new Request("http://localhost/a"));

			expect(result).toBe(created!);
			expect(await result.text()).toBe("raw");
		});

		it("should return the very Response the handler created with staged headers applied", async () => {
			let created: Response | undefined;

			const result = await new Cudenix(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("x-a", "v1");
					created = new Response("raw");

					return ok(created);
				}),
			).fetch(new Request("http://localhost/a"));

			expect(result).toBe(created!);
			expect(result.headers.get("x-a")).toBe("v1");
		});

		it("should merge staged headers onto a Response, appending vary", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("x-a", "v1");
					context.response.headers.append("vary", "accept-encoding");

					return ok(
						new Response("raw", {
							headers: { vary: "origin", "x-a": "v2", "x-b": "v2" },
							status: 207,
						}),
					);
				}),
			);

			expect(network.status).toBe(207);
			expect(network.headers.get("x-a")).toBe("v1");
			expect(network.headers.get("x-b")).toBe("v2");
			expect(network.headers.get("vary")).toBe("origin, accept-encoding");
			expect(network.body).toBe("raw");
		});

		it("should append every staged set-cookie onto a Response", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.append("set-cookie", "a=v1");
					context.response.headers.append("set-cookie", "b=v2");

					return ok(new Response("raw", { headers: { "set-cookie": "c=v3" } }));
				}),
			);

			for (const wire of [memory, network]) {
				expect(wire.headers.getSetCookie()).toEqual(["c=v3", "a=v1", "b=v2"]);
			}
		});
	});

	describe("staged headers", () => {
		it("should carry staged headers onto a JSON response under its status", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("x-a", "v1");
					context.response.headers.set("x-b", "v2");

					return ok({ a: "v1" }, { status: 201 });
				}),
			);

			expect(network.status).toBe(201);
			expect(network.headers.get("x-a")).toBe("v1");
			expect(network.headers.get("x-b")).toBe("v2");
			expect(network.headers.get("content-type")).toBe(JSON_TYPE);
			expect(network.body).toBe('{"a":"v1"}');
		});

		it("should carry a staged header onto a text body under its status", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("x-a", "v1");

					return ok("v1", { status: 201 });
				}),
			);

			expect(network.status).toBe(201);
			expect(network.headers.get("x-a")).toBe("v1");
			expect(network.headers.get("content-type")).toBe(TEXT_TYPE);
			expect(network.body).toBe("v1");
		});

		it("should let a staged content-type override the JSON default", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("content-type", "application/vnd.api+json");

					return ok({ a: "v1" });
				}),
			);

			expect(network.headers.get("content-type")).toBe("application/vnd.api+json");
			expect(network.body).toBe('{"a":"v1"}');
		});

		it("should let a staged content-type override the one inferred from a text body", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("content-type", "text/csv");

					return ok("a,b,c");
				}),
			);

			expect(network.headers.get("content-type")).toBe("text/csv");
			expect(network.body).toBe("a,b,c");
		});

		it("should keep both values of a twice-appended vary", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.append("vary", "origin");
					context.response.headers.append("vary", "accept-encoding");

					return ok({ a: "v1" });
				}),
			);

			expect(network.headers.get("vary")).toBe("origin, accept-encoding");
		});

		it("should keep every staged set-cookie on a JSON response", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.append("set-cookie", "a=v1");
					context.response.headers.append("set-cookie", "b=v2");

					return ok({ a: "v1" });
				}),
			);

			for (const wire of [memory, network]) {
				expect(wire.headers.getSetCookie()).toEqual(["a=v1", "b=v2"]);
			}
		});

		it("should append staged cookies after staged headers", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("x-a", "v1");
					context.response.cookies.set("a", "v1");
					context.response.cookies.set("b", "v2");

					return ok({ a: "v1" });
				}),
			);

			const setCookie = network.headers.getSetCookie();

			expect(network.headers.get("x-a")).toBe("v1");
			expect(setCookie).toHaveLength(2);
			expect(setCookie[0]).toContain("a=v1");
			expect(setCookie[1]).toContain("b=v2");
		});

		it("should keep every set-cookie staged by a middleware on a stream", async () => {
			const { memory, network } = await exchange(
				new Module()
					.middleware(async (context, next) => {
						context.response.headers.append("set-cookie", "a=v1");
						context.response.headers.append("set-cookie", "b=v2");

						return next();
					})
					.sse("GET", "/a", async function* () {
						yield { data: "v1" };
					}),
			);

			for (const wire of [memory, network]) {
				expect(wire.headers.get("content-type")).toBe("text/event-stream");
				expect(wire.headers.getSetCookie()).toEqual(["a=v1", "b=v2"]);
			}
		});

		it("should leave the defaults alone when a handler reads headers without staging any", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.get("x-a");

					return ok({ a: "v1" });
				}),
			);

			expect(network.status).toBe(200);
			expect(network.headers.get("x-a")).toBeNull();
			expect(network.headers.get("content-type")).toBe(JSON_TYPE);
			expect(network.body).toBe('{"a":"v1"}');
		});
	});

	describe("http patterns", () => {
		it("should answer a range request on a Bun.file with 206", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", () => ok(Bun.file(FILE.name!))),
				{ headers: { range: "bytes=0-5" } },
			);

			expect(network.status).toBe(206);
			expect(network.headers.get("content-range")).toBe(`bytes 0-5/${FILE.size}`);
			const text = await FILE.text();

			expect(network.body).toBe(text.slice(0, 6));
		});

		it("should let Bun answer 304 for the etag of a static native route", async () => {
			await using server = serveApp(new Module().route("GET", "/a", ok("v1")));

			const first = await server.fetch("/a");
			const etag = first.headers.get("etag");

			expect(etag).toStartWith('"');
			expect(await first.text()).toBe("v1");

			const second = await server.fetch("/a", { headers: { "if-none-match": etag! } });

			expect(second.status).toBe(304);
			expect(await second.text()).toBe("");
			expect(server.fallbackCalls()).toBe(0);

			const memory = await server.app.fetch(new Request(server.url("/a")));

			expect(memory.headers.get("etag")).toBeNull();
		});

		it("should let Bun answer 304 by last-modified, without an etag, for a static Bun.file", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", ok(Bun.file(FILE.name!))),
			);

			const first = await server.fetch("/a");

			expect(first.headers.get("etag")).toBeNull();
			expect(first.headers.get("last-modified")).not.toBeNull();
			expect(await first.text()).toBe(await FILE.text());

			const second = await server.fetch("/a", {
				headers: {
					"if-modified-since": new Date(FILE.lastModified + 60_000).toUTCString(),
				},
			});

			expect(second.status).toBe(304);
			expect(await second.text()).toBe("");
		});

		it("should redirect with 303 and a staged location", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("location", "/b");

					return ok(null, { status: 303 });
				}),
				{ redirect: "manual" },
			);

			for (const wire of [memory, network]) {
				expect(wire.status).toBe(303);
				expect(wire.headers.get("location")).toBe("/b");
				expect(wire.body).toBe("");
			}
		});

		it.each(['"v1"', 'W/"v1"', '"v0", W/"v1"', "*"])(
			"should answer 304 without a body when if-none-match %p matches the etag weakly",
			async (condition) => {
				const module = new Module().route("GET", "/a", (context) => {
					context.response.headers.set("etag", '"v1"');

					const field = context.request.raw.headers.get("if-none-match");

					return field !== null &&
						field
							.split(",")
							.some(
								(tag) =>
									tag.trim() === "*" ||
									tag.trim().replace(/^W\//u, "") === '"v1"',
							)
						? ok(null, { status: 304 })
						: ok("body");
				});

				const fresh = await exchange(module);
				const cached = await exchange(module, { headers: { "if-none-match": condition } });

				for (const wire of [fresh.memory, fresh.network]) {
					expect(wire.status).toBe(200);
					expect(wire.body).toBe("body");
				}

				for (const wire of [cached.memory, cached.network]) {
					expect(wire.status).toBe(304);
					expect(wire.headers.get("etag")).toBe('"v1"');
					expect(wire.body).toBe("");
				}
			},
		);
	});

	describe("static handlers", () => {
		it("should serialize a static object envelope as JSON under its status", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", ok({ a: "v1" }, { status: 201 })),
			);

			expect(network.status).toBe(201);
			expect(network.headers.get("content-type")).toBe(JSON_TYPE);
			expect(network.body).toBe('{"a":"v1"}');
		});

		it("should keep the inferred content-type on a static string envelope", async () => {
			const { network } = await exchange(new Module().route("GET", "/a", ok("v1")));

			expect(network.headers.get("content-type")).toBe(TEXT_TYPE);
			expect(network.body).toBe("v1");
		});

		it("should serve a large static envelope identically on every request", async () => {
			const payload = Array.from({ length: 500 }, (_, index) => ({ a: `v${index}` }));

			await using server = serveApp(new Module().route("GET", "/a", ok(payload)));

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");

			expect(first.headers.get("content-type")).toBe(JSON_TYPE);
			expect(await first.json()).toEqual(payload);
			expect(await second.json()).toEqual(payload);
		});

		it("should serve a static empty-string envelope as a prebuilt 200", async () => {
			const { network } = await exchange(new Module().route("GET", "/a", ok("")));

			expect(network.status).toBe(200);
			expect(network.body).toBe("");
		});

		it("should serialize a static fail object envelope under its status", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", fail({ error: "invalid" }, { status: 422 })),
			);

			expect(network.status).toBe(422);
			expect(network.body).toBe('{"error":"invalid"}');
		});

		it("should serialize a static envelope identically through Bun's table and the regexp fallback", async () => {
			const { memory, network } = await exchange(
				new Module().route("GET", "/a", ok({ a: "v1" }, { status: 201 })),
			);

			expect(network.status).toBe(memory.status);
			expect(network.body).toBe(memory.body);
		});

		it("should produce identical responses for a static and a function object handler", async () => {
			const fn = await exchange(
				new Module().route("GET", "/a", () => ok({ a: "v1" }, { status: 201 })),
			);
			const value = await exchange(
				new Module().route("GET", "/a", ok({ a: "v1" }, { status: 201 })),
			);

			expect(fn.network.status).toBe(value.network.status);
			expect(fn.network.body).toBe(value.network.body);
		});
	});

	describe("content factories", () => {
		it("should send the value returned by a content factory", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", () => ok(() => ({ a: "v1" }), { status: 201 })),
			);

			expect(network.status).toBe(201);
			expect(network.body).toBe('{"a":"v1"}');
		});

		it("should await the value of an async content factory", async () => {
			const { network } = await exchange(
				new Module().route("GET", "/a", async () =>
					ok(async () => {
						await Bun.sleep(1);

						return "v1";
					}),
				),
			);

			expect(network.status).toBe(200);
			expect(network.body).toBe("v1");
		});

		it("should call the factory of a static envelope on every request", async () => {
			let calls = 0;

			await using server = serveApp(
				new Module().route(
					"GET",
					"/a",
					ok(() => ({ a: ++calls })),
				),
			);

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");

			expect(await first.json()).toEqual({ a: 1 });
			expect(await second.json()).toEqual({ a: 2 });
		});

		it("should call the factory once and let middlewares read its value", async () => {
			let calls = 0;
			let seen: unknown;

			await using server = serveApp(
				new Module()
					.middleware(async (context, next) => {
						const done = await next();

						const { content } = context.response;

						seen = content instanceof ReadableStream ? content : content?.content;

						return done;
					})
					.route("GET", "/a", () => ok(() => ({ a: ++calls }))),
			);

			const result = await server.fetch("/a");

			expect(await result.json()).toEqual({ a: 1 });
			expect(seen).toEqual({ a: 1 });
			expect(calls).toBe(1);
		});

		it("should resolve the factory of a reply returned by a middleware", async () => {
			const { network } = await exchange(
				new Module()
					.middleware(() => fail(async () => "blocked", { status: 403 }))
					.route("GET", "/a", () => ok("v1")),
			);

			expect(network.status).toBe(403);
			expect(network.body).toBe("blocked");
		});

		it("should resolve the factory of a fail returned by a store", async () => {
			const { network } = await exchange(
				new Module()
					.store(() => fail(() => ({ error: "denied" }), { status: 401 }))
					.route("GET", "/a", () => ok("v1")),
			);

			expect(network.status).toBe(401);
			expect(network.body).toBe('{"error":"denied"}');
		});
	});
});

const sharing = (shared: () => Response): AnyModule =>
	new Module()
		.middleware((context, next) => {
			context.response.cookies.set("seen", context.request.raw.headers.get("x-user") ?? "");
			context.response.headers.append("vary", "origin");

			return next();
		})
		.route("GET", "/a", () => ok(shared()));

const expectOwn = (result: Response, user: string): void => {
	expect(result.headers.getSetCookie()).toEqual([`seen=${user}; Path=/; SameSite=Lax`]);
	expect(result.headers.get("vary")).toBe("origin");
};

const expectUntouched = (shared: Response): void => {
	expect(shared.headers.getSetCookie()).toEqual([]);
	expect(shared.headers.get("vary")).toBeNull();
};

const serveRaw = (respond: () => Response): { server: Bun.Server<undefined>; unix: string } => {
	const unix = socketPath();

	return {
		server: Bun.serve({
			error: () => new Response(undefined, { status: 599 }),
			fetch: respond,
			unix,
		}),
		unix,
	};
};

const exchangeShared = async (shared: Response, method: string, served: boolean): Promise<void> => {
	const app = new Cudenix(sharing(() => shared));
	const unix = socketPath();

	if (served) {
		app.listen({ unix });
	}

	try {
		for (const user of ["alice", "bob"]) {
			const init = { headers: { "x-user": user }, method };
			const result = served
				? await fetch("http://localhost/a", { ...init, redirect: "manual", unix })
				: await app.fetch(new Request("http://localhost/a", init));

			await result.arrayBuffer();

			if (result.status < 500) {
				expectOwn(result, user);
			}
		}
	} finally {
		await app.server?.stop(true);
	}
};

describe("core/response shared Response", () => {
	const fileFixture = `${import.meta.dir}/../fixtures/shared-response.txt`;

	const KINDS: readonly (readonly [string, () => Response])[] = [
		["a null body", () => new Response(null, { status: 410 })],
		["an empty string", () => new Response("")],
		["a redirect", () => Response.redirect("http://localhost/b", 302)],
		["a string", () => new Response("hello")],
		["bytes", () => new Response(new Uint8Array([104, 105]))],
		["a Blob", () => new Response(new Blob(["blob"]))],
		["a Bun.file", () => new Response(Bun.file(fileFixture))],
		[
			"a stream",
			() =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new Uint8Array([115]));
							controller.close();
						},
					}),
				),
		],
		["Response.json", () => Response.json({ a: 1 })],
	];

	it("should still see Bun serve again only a Response whose body it did not consume", async () => {
		const reusable: Record<string, string[]> = {};
		const logged = spyOn(console, "error").mockImplementation((): void => undefined);

		try {
			for (const [name, create] of KINDS) {
				for (const method of ["GET", "HEAD"]) {
					const shared = create();
					const { server, unix } = serveRaw(() => shared);

					try {
						const statuses: number[] = [];

						for (let i = 0; i < 2; i++) {
							const result = await fetch("http://localhost/", {
								method,
								redirect: "manual",
								unix,
							});

							await result.arrayBuffer();
							statuses.push(result.status);
						}

						if (statuses[1] !== 599 && !shared.bodyUsed) {
							(reusable[method] ??= []).push(name);
						}
					} finally {
						await server.stop(true);
					}
				}
			}
		} finally {
			logged.mockRestore();
		}

		expect(reusable).toEqual({
			GET: ["a null body", "an empty string", "a redirect"],
			HEAD: ["a null body", "an empty string", "a redirect", "a Blob", "a Bun.file"],
		});
	});

	it("should see Bun send a string Response whose body was read as text/plain", async () => {
		const { server, unix } = serveRaw(() => {
			const streamed = new Response("hello");

			expect(streamed.body).not.toBeNull();

			return streamed;
		});

		try {
			const result = await fetch("http://localhost/", { unix });

			expect(await result.text()).toBe("hello");
			expect(result.headers.get("content-type")).toBe(TEXT_TYPE);
		} finally {
			await server.stop(true);
		}
	});

	it("should still see the original of a cloned stream keep every chunk the clone reads", async () => {
		const original = new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(new Uint8Array([1, 2, 3]));
					controller.close();
				},
			}),
		);
		const copy = original.clone();

		expect(await copy.bytes()).toEqual(new Uint8Array([1, 2, 3]));
		expect(await original.bytes()).toEqual(new Uint8Array([1, 2, 3]));
	});

	const REUSABLE: readonly (readonly [string, () => Response, boolean])[] = [
		["a null body under 204", () => new Response(null, { status: 204 }), true],
		["a null body under 304", () => new Response(null, { status: 304 }), true],
		["a null body under 401", () => new Response(null, { status: 401 }), true],
		["a null body under 404", () => new Response(null, { status: 404 }), true],
		["a redirect", () => Response.redirect("http://localhost/b", 302), true],
		["an untyped empty string", () => new Response(""), false],
		["a Blob", () => new Response(new Blob(["blob"])), false],
		["a typed Blob", () => new Response(new Blob(["blob"], { type: "text/html" })), false],
		["a Bun.file", () => new Response(Bun.file(fileFixture)), false],
	];

	it.each(REUSABLE)(
		"should keep the staged cookies of one request from another through a shared Response with %s, in memory and over the network",
		async (_, create, again) => {
			for (const [method, served] of [
				["GET", false],
				["GET", true],
				["HEAD", false],
				["HEAD", true],
			] as const) {
				if (method === "HEAD" || again) {
					const shared = create();

					await exchangeShared(shared, method, served);

					expectUntouched(shared);
					expect(shared.headers.get("date")).toBeNull();
				}
			}
		},
	);

	it.each([
		["new Response()", () => new Response()],
		["new Response(null)", () => new Response(null)],
		['new Response("")', () => new Response("")],
		[
			'a typed new Response("")',
			() => new Response("", { headers: { "content-type": "text/plain" } }),
		],
	])(
		"should accumulate staged headers on a shared 200 %s, served or left unread in memory: documented limit",
		async (_, create) => {
			for (const served of [false, true]) {
				const shared = create();
				const app = new Cudenix(sharing(() => shared));
				const unix = socketPath();

				if (served) {
					app.listen({ unix });
				}

				try {
					for (const user of ["alice", "bob"]) {
						const init = { headers: { "x-user": user } };
						if (served) {
							const result = await fetch("http://localhost/a", { ...init, unix });

							await result.arrayBuffer();
						} else {
							await app.fetch(new Request("http://localhost/a", init));
						}
					}

					expect(shared.headers.get("vary")).toBe("origin, origin");
					expect(shared.headers.getSetCookie()).toEqual([
						"seen=alice; Path=/; SameSite=Lax",
						"seen=bob; Path=/; SameSite=Lax",
					]);
				} finally {
					await app.server?.stop(true);
				}
			}
		},
	);

	it("should accumulate staged headers on a typed shared Response the caller of app.fetch never reads: documented limit", async () => {
		const shared = Response.json({ a: 1 });
		const app = new Cudenix(sharing(() => shared));

		for (const user of ["alice", "bob"]) {
			await app.fetch(new Request("http://localhost/a", { headers: { "x-user": user } }));
		}

		expect(shared.headers.getSetCookie()).toEqual([
			"seen=alice; Path=/; SameSite=Lax",
			"seen=bob; Path=/; SameSite=Lax",
		]);
	});

	it("should stage on the very typed 200 Response that a GET consumes", async () => {
		let created: Response | undefined;

		const result = await new Cudenix(
			sharing(() => {
				created = new Response("raw", { headers: { "content-type": "text/plain" } });

				return created;
			}),
		).fetch(new Request("http://localhost/a"));

		expect(result).toBe(created!);
		expectOwn(result, "");
	});

	it("should stage on the very Response only when it is the one the framework built for this request", () => {
		const built = new Response("built");
		const user = new Response("user");
		const headers = new StagedHeaders();

		headers.set("x-a", "1");

		const own = response(ok(built), undefined, headers, undefined, undefined, built);
		const copied = response(ok(user), undefined, headers, undefined, undefined, built);

		expect(own).toBe(built);
		expect(built.headers.get("x-a")).toBe("1");
		expect(copied).not.toBe(user);
		expect(copied.headers.get("x-a")).toBe("1");
		expect(user.headers.get("x-a")).toBeNull();
	});

	it("should answer a shared body-less Response again on every request", async () => {
		const gone = new Response(null, { status: 410 });
		const app = new Cudenix(sharing(() => gone));

		for (const user of ["alice", "bob", "carol"]) {
			const result = await app.fetch(
				new Request("http://localhost/a", { headers: { "x-user": user } }),
			);

			expect(result.status).toBe(410);
			expectOwn(result, user);
		}
	});

	it("should keep the type Bun gives a string Response a route returns with staged headers", async () => {
		const unix = socketPath();
		const app = new Cudenix(sharing(() => new Response("hello")));

		app.listen({ unix });

		try {
			const result = await fetch("http://localhost/a", { unix });

			expect(await result.text()).toBe("hello");
			expect(result.headers.get("content-type")).toBe("text/plain;charset=utf-8");
		} finally {
			await app.server?.stop(true);
		}
	});

	it("should ignore a stream that fails to be released once its copy is cancelled too", async () => {
		const cancelled: unknown[] = [];
		const original = new Response(
			new ReadableStream({
				cancel(reason) {
					cancelled.push(reason);

					throw new Error("cannot cancel");
				},
				start(controller) {
					controller.enqueue(new Uint8Array([1]));
				},
			}),
			{ status: 201 },
		);
		const app = new Cudenix(sharing(() => original));
		const result = await app.fetch(new Request("http://localhost/a"));

		const cancel = await result
			.body!.cancel("client gone")
			.catch((error: unknown) => (error as Error).message);

		expect(cancel).toBe("cannot cancel");
		expect(cancelled).toHaveLength(1);
	});

	it("should release the stream a staged Response no longer sends", async () => {
		const original = new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(new Uint8Array([1]));
					controller.close();
				},
			}),
			{ status: 201 },
		);
		const app = new Cudenix(sharing(() => original));
		const result = await app.fetch(new Request("http://localhost/a"));

		expect(await result.bytes()).toEqual(new Uint8Array([1]));
		expect(original.bodyUsed).toBe(true);
	});
});
