import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

const schema = <Output, Input = Output>(): StandardSchemaV1<Input, Output> => ({
	"~standard": {
		validate: (value) => ({ value: value as Output }),
		vendor: "sse",
		version: 1,
	},
});

const auth = new Module()
	.validator({ request: { headers: schema<{ authorization: string }>() } })
	.store(({ request }) =>
		request.headers.authorization === "secret"
			? { user: { id: "u1" } }
			: fail("unauthorized" as const, { status: 401 }),
	);

const feeds = new Module({ prefix: "/feeds" })
	.use(auth)
	.sse("GET", "/ticks", async function* () {
		yield { data: { tick: 1 } };
		yield { data: "named", event: "named", id: "1", retry: 1000 };
	})
	.sse(
		"GET",
		"/:room",
		async function* ({ request, store }) {
			if (request.params.room === "closed") {
				return fail({ reason: "closed" }, { status: 404 });
			}

			yield {
				data: { from: store.user.id, text: "hi" },
				event: "message",
			};
			yield { data: { typing: true }, event: "typing" };

			return ok({ seen: request.query.since });
		},
		{
			validator: {
				request: {
					query: schema<{ since: number }, { since: string }>(),
				},
				response: { 200: schema<{ seen: number }>() },
			},
		},
	)
	.sse(
		"POST",
		"/chat",
		async function* ({ request }) {
			for (const token of request.body.prompt.split(" ")) {
				yield { data: token, event: "token" };
			}

			return ok({ tokens: 3 });
		},
		{ validator: { request: { body: schema<{ prompt: string }>() } } },
	);

export const root = new Module().use(feeds);

export const app = new Cudenix(root);

export interface Usages {
	routes: NonNullable<(typeof root)["~routes"]>;
}
