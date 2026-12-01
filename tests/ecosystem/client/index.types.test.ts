import { describe, expectTypeOf, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import type * as Entry from "@/ecosystem/client/index";
import {
	client,
	type Client,
	type ClientCallInit,
	type ClientCallOptions,
	type ClientChain,
	type ClientInit,
	type ClientReply,
	type ClientRequestInit,
	type ClientSocket,
	type ClientSocketInit,
	type ClientSocketOptions,
	type ClientSSEFrame,
	type ClientSSEReturnFrame,
	type ClientSSEStream,
	type Jsonify,
} from "@/ecosystem/client/index";

import { schema } from "../../helpers/schema";

const app = new Cudenix(
	new Module()
		.route("GET", "/users/:id", ({ request }) =>
			ok({ id: request.params.id }),
		)
		.route("POST", "/users", ({ request }) => ok(request.body), {
			validator: { request: { body: schema<{ name: string }>() } },
		})
		.sse("GET", "/events", async function* () {
			yield { data: { at: 1 }, event: "tick" };

			return ok("done" as const);
		})
		.ws("/chat", {
			incoming: schema<{ text: string }>(),
			outgoing: schema<{ at: Date }>(),
		}),
);

const api = client(app);

type ChatWs = Leaf<Routes["chat"]["ws"]>;

type EventsGet = Leaf<Routes["events"]["get"]>;

type Leaf<Node> = Node extends {
	method: infer Method;
	request: infer Request;
	response: infer Response;
}
	? { method: Method; request: Request; response: Response }
	: never;

type Routes = NonNullable<NonNullable<(typeof app)["~module"]>["~routes"]>;

type UserGet = Leaf<Routes["users"][":id"]["get"]>;

describe("client index types", () => {
	it("should name the client and the tree it returns", () => {
		expectTypeOf(client).toEqualTypeOf<Client>();
		expectTypeOf(api).toEqualTypeOf<ClientChain<Routes>>();
		expectTypeOf(api.users[":id"]).toEqualTypeOf<
			ClientChain<Routes["users"][":id"]>
		>();
		expectTypeOf<Parameters<typeof client>[1]>().toEqualTypeOf<
			ClientInit | undefined
		>();
	});

	it("should name the options and the reply of a call", () => {
		expectTypeOf<Parameters<typeof api.users.post>[0]>().toEqualTypeOf<
			ClientCallOptions<Leaf<Routes["users"]["post"]>["request"]>
		>();
		expectTypeOf<Parameters<typeof api.users.post>[0]>().toHaveProperty(
			"body",
		);
		expectTypeOf<
			Awaited<ReturnType<(typeof api.users)[":id"]["get"]>>
		>().toEqualTypeOf<ClientReply<UserGet["response"], "GET">>();
		expectTypeOf<
			Extract<
				Awaited<ReturnType<(typeof api.users)[":id"]["get"]>>,
				{ success: true }
			>["content"]
		>().toEqualTypeOf<{ id: string }>();
	});

	it("should name the socket options and the socket", () => {
		expectTypeOf<Parameters<typeof api.chat.ws>[0]>().toEqualTypeOf<
			ClientSocketOptions<ChatWs["request"]> | undefined
		>();
		expectTypeOf<ReturnType<typeof api.chat.ws>>().toEqualTypeOf<
			ClientSocket<{ text: string }, { at: string }>
		>();
	});

	it("should name the event stream, its frames and the return frame", () => {
		type Success = Extract<
			Awaited<ReturnType<typeof api.events.get>>,
			{ success: true }
		>["content"];

		expectTypeOf<Success>().toEqualTypeOf<
			ClientSSEStream<
				{ data: { at: 1 }; event: "tick" },
				EventsGet["response"] extends { content: { result: infer R } }
					? R
					: never
			>
		>();
		expectTypeOf<
			Success extends AsyncIterable<infer Item> ? Item : never
		>().toEqualTypeOf<
			| ClientSSEFrame<{ data: { at: 1 }; event: "tick" }>
			| ClientSSEReturnFrame<
					EventsGet["response"] extends {
						content: { result: infer R };
					}
						? R
						: never
			  >
		>();
		expectTypeOf<
			ClientSSEFrame<{ data: { at: 1 }; event: "tick" }>
		>().toEqualTypeOf<{
			readonly data: { at: 1 };
			readonly event: "tick";
			readonly id: string;
		}>();
	});

	it("should name the per-call, per-socket and client-wide init that the options are built from", () => {
		expectTypeOf<ClientCallOptions<object>>().toExtend<ClientCallInit>();
		expectTypeOf<ClientCallInit>().toHaveProperty("cookies");
		expectTypeOf<ClientCallInit["headers"]>().toEqualTypeOf<
			Record<string, string> | undefined
		>();
		expectTypeOf<
			ClientSocketOptions<object>
		>().toExtend<ClientSocketInit>();
		expectTypeOf<ClientSocketInit["protocols"]>().toEqualTypeOf<
			string | string[] | undefined
		>();
		expectTypeOf<
			Exclude<ClientInit, (...args: never[]) => unknown>
		>().toEqualTypeOf<ClientRequestInit>();
		expectTypeOf<
			ReturnType<Extract<ClientInit, (...args: never[]) => unknown>>
		>().toEqualTypeOf<ClientRequestInit | Promise<ClientRequestInit>>();
	});

	it("should jsonify a date as a string", () => {
		expectTypeOf<Jsonify<{ d: Date }>>().toEqualTypeOf<{ d: string }>();
	});

	it("should not export the plumbing types", () => {
		// @ts-expect-error HttpCall is plumbing, not part of ./client
		expectTypeOf<Entry.HttpCall<"GET", object, never>>();
		// @ts-expect-error SocketContent lives in utils/types and is not re-exported
		expectTypeOf<Entry.SocketContent<1>>();
	});
});

const sendPong = (socket: ClientSocket<"ping" | "pong", unknown>): void => {
	socket.send("pong");
};

describe("ClientSocket variance", () => {
	it("should not pass a socket where one that sends more messages is expected", () => {
		const pingOnly = {} as ClientSocket<"ping", unknown>;

		// @ts-expect-error - the socket only sends "ping"
		void (() => sendPong(pingOnly));
		expectTypeOf<ClientSocket<"ping", unknown>>().not.toExtend<
			ClientSocket<"ping" | "pong", unknown>
		>();
		expectTypeOf<ClientSocket<"ping" | "pong", unknown>>().toExtend<
			ClientSocket<"ping", unknown>
		>();
	});
});
