import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

const schema = <Output, Input = Output>(): StandardSchemaV1<Input, Output> => ({
	"~standard": {
		validate: (value) => ({ value: value as Output }),
		vendor: "response",
		version: 1,
	},
});

interface UserRow {
	createdAt: Date;
	id: string;
	name: string;
	passwordHash: string;
}

const row = (): UserRow => ({
	createdAt: new Date(0),
	id: "1",
	name: "a",
	passwordHash: "x",
});

const publicUser = schema<
	{ createdAt: string; id: string; name: string },
	{ createdAt: Date; id: string; name: string }
>();

const users = new Module({ prefix: "/users" })
	.route(
		"GET",
		"/:id",
		({ request }) =>
			request.params.id === "0"
				? fail({ reason: "missing" as const }, { status: 404 })
				: ok(row()),
		{
			validator: {
				response: {
					200: publicUser,
					404: schema<{ reason: "missing" }>(),
				},
			},
		},
	)
	.route("GET", "/", () => ok([row()]), {
		validator: { response: { 200: schema<{ id: string }[], UserRow[]>() } },
	})
	.route(
		"POST",
		"/",
		({ request }) =>
			ok({ ...row(), name: request.body.name }, { status: 201 }),
		{
			validator: {
				request: { body: schema<{ name: string }>() },
				response: { 201: publicUser },
			},
		},
	)
	.route("GET", "/raw", () => ok(new Response("x")), {
		validator: { response: { 200: schema<string>() } },
	})
	.route("GET", "/plain", () => ok({ untouched: true as const }));

const root = new Module().use(users);

export const app = new Cudenix(root);

export interface Usages {
	routes: NonNullable<(typeof root)["~routes"]>;
}
