import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	spyOn,
} from "bun:test";

import { dispatch, type Endpoint } from "@/core/compile/router";
import type { AnyContext } from "@/core/context";
import { Cudenix } from "@/core/cudenix";
import { handle, handleHead, handleUpgrade } from "@/core/handle";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import type { SocketRoute } from "@/core/socket";

import { HANDSHAKE } from "../helpers/raw-request";
import { appState } from "../helpers/serve-app";

const ORIGIN = "http://localhost";

const URL = `${ORIGIN}/a`;

const endpoint = (): Endpoint => {
	const app = new Cudenix(
		new Module().route("GET", "/a", () => ok("v1")),
	).compile();

	return appState(app).methods.GET!.endpoints[0]!;
};

const fail = (): never => {
	throw new Error("late");
};

const concrete = (path: string): string =>
	path.replace(":id", "1").replace("...r", "a");

const stageConsumed = async (context: AnyContext): Promise<void> => {
	const raw = new Response("raw");

	await raw.text();

	context.response.content = ok(raw);
};

const reject = async (): Promise<void> => {
	await Promise.resolve();

	throw new Error("late");
};

describe("core/handle guard", () => {
	let errors: Mock<typeof console.error>;

	beforeEach(() => {
		errors = spyOn(console, "error").mockReturnValue(undefined);
	});

	afterEach(() => {
		errors.mockRestore();
	});

	it("should answer 500 and log once when a pending chain rejects", async () => {
		const answer = await handle(
			endpoint(),
			reject,
			new Request(URL),
			undefined,
		);

		expect(answer.status).toBe(500);
		expect(errors).toHaveBeenCalledTimes(1);
	});

	it("should answer 500 and log once when a HEAD reply fails to materialize after a pending chain", async () => {
		const answer = await handleHead(
			endpoint(),
			stageConsumed,
			new Request(URL, { method: "HEAD" }),
			undefined,
			undefined,
			false,
		);

		expect(answer.status).toBe(500);
		expect(errors).toHaveBeenCalledTimes(1);
		expect(errors.mock.calls[0]![0]).toEqual(
			new TypeError(
				"a route returned a Response whose body was already read",
			),
		);
	});

	it("should answer 500 and log once when an upgrade route replies with a read body after a pending chain", async () => {
		const answer = await handleUpgrade(
			endpoint(),
			stageConsumed,
			{} as SocketRoute,
			undefined,
			false,
			new Request(URL, { headers: HANDSHAKE }),
			undefined,
		);

		expect(answer!.status).toBe(500);
		expect(errors).toHaveBeenCalledTimes(1);
	});

	it.each([
		["a middleware rejects", true],
		["a handler throws after a pending middleware", false],
	])(
		"should never hand back a promise that rejects from any dispatch when %s",
		async (_label, rejects) => {
			const app = new Cudenix(
				new Module()
					.middleware(async (_context, next) => {
						await Promise.resolve();

						if (rejects) {
							throw new Error("late");
						}

						return next();
					})
					.route("GET", "/plain", fail)
					.route("GET", "/p/:id", fail)
					.route("GET", "/rest/...r", fail)
					.route("POST", "/plain", fail)
					.route("HEAD", "/head", fail)
					.route("GET", "/chat", fail)
					.ws("/chat", {})
					.ws("/alone", {}),
			).compile();
			const state = appState(app);

			state.serve!();

			const answers: unknown[] = [];

			for (const tables of [state.methods, state.serverMethods]) {
				for (const [method, table] of Object.entries(tables)) {
					for (const { path } of table.endpoints) {
						for (const headers of [{}, HANDSHAKE]) {
							answers.push(
								dispatch(
									table,
									new Request(`${ORIGIN}${concrete(path)}`, {
										headers,
										method,
									}),
									undefined,
								),
							);
						}
					}
				}
			}

			for (const [path, handlers] of Object.entries(state.routes)) {
				for (const [method, handler] of Object.entries(handlers)) {
					if (typeof handler === "function") {
						answers.push(
							(
								handler as unknown as (
									request: Request,
									server: undefined,
								) => unknown
							)(
								Object.assign(
									new Request(`${ORIGIN}${concrete(path)}`, {
										headers: HANDSHAKE,
										method,
									}),
									{ params: { id: "1", r: "a" } },
								),
								undefined,
							),
						);
					}
				}
			}

			const statuses = new Set<number>();

			for (const answer of answers) {
				const settled: unknown = await Promise.resolve(answer).catch(
					() => "rejected",
				);

				expect(settled).toBeInstanceOf(Response);

				if (answer instanceof Promise) {
					statuses.add((settled as Response).status);
				}
			}

			expect(
				answers.filter((answer) => answer instanceof Promise).length,
			).toBeGreaterThan(20);
			expect(statuses.has(500)).toBe(true);
			expect(
				[...statuses].filter(
					(status) => ![204, 426, 500].includes(status),
				),
			).toEqual([]);
		},
	);
});
