import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { publish, topic } from "@/core/socket";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

const schema = <Output, Input = Output>(): StandardSchemaV1<Input, Output> => ({
	"~standard": {
		validate: (value) => ({ value: value as Output }),
		vendor: "ws",
		version: 1,
	},
});

const ChatIn = schema<{ text: string }>();
const ChatOut = schema<
	{ at: Date; from: string; text: string },
	{ at: string; from: string; text: string }
>();

const auth = new Module()
	.validator({ request: { headers: schema<{ authorization: string }>() } })
	.store(({ request }) =>
		request.headers.authorization === "secret"
			? { user: { id: "u1" } }
			: fail("unauthorized" as const, { status: 401 }),
	);

const rooms = new Module({ prefix: "/rooms" })
	.use(auth)
	.store(() => ({ seen: new Set<string>() }))
	.ws(
		"/:room",
		{
			close(socket, code, reason) {
				socket.unsubscribe(
					topic(
						`room:${socket.data.request.params.room}:${code}:${reason}`,
						ChatOut,
					),
				);
			},
			drain(socket) {
				socket.getBufferedAmount();
			},
			incoming: ChatIn,
			message(socket, message) {
				socket.data.store.seen.add(message.text);
				socket.publish(
					topic(`room:${socket.data.request.params.room}`, ChatOut),
					{
						at: String(socket.data.request.query.since),
						from: socket.data.store.user.id,
						text: message.text,
					},
				);
			},
			open(socket) {
				socket.subscribe(
					topic(`room:${socket.data.request.params.room}`, ChatOut),
				);
			},
			outgoing: ChatOut,
		},
		{
			validator: {
				request: {
					query: schema<{ since: number }, { since: string }>(),
				},
			},
		},
	)
	.route("GET", "/:room", ({ request }) => ok({ room: request.params.room }))
	.route("POST", "/:room/announce", ({ request, server }) =>
		ok({
			sent: publish(
				server,
				topic(`room:${request.params.room}`, ChatOut),
				{ at: "now", from: "system", text: "announce" },
			),
		}),
	);

const tools = new Module({ prefix: "/tools" })
	.ws("/echo", {
		message(socket, message) {
			socket.send(message);
		},
	})
	.ws("/bytes", {
		incoming: schema<Uint8Array>(),
		message(socket, message) {
			socket.send(message.byteLength);
		},
		outgoing: schema<number>(),
	});

export const root = new Module().use(rooms).use(tools);

export const app = new Cudenix(root);

export interface Usages {
	bytes: Routes["tools"]["bytes"]["ws"];
	echo: Routes["tools"]["echo"]["ws"];
	room: Routes["rooms"][":room"]["ws"];
	routes: Routes;
}

type Routes = NonNullable<(typeof root)["~routes"]>;
