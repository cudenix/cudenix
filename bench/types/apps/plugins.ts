import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { compress } from "@/ecosystem/plugins/compress/compress";
import { cors } from "@/ecosystem/plugins/cors/cors";

const users = new Module({ prefix: "/users" })
	.middleware(
		cors({
			credentials: true,
			exposeHeaders: ["x-total"],
			maxAge: 600,
			origin: ["https://app.example", "https://admin.example"],
		}),
	)
	.middleware(compress({ threshold: 512 }))
	.middleware(async (_context, next) => {
		try {
			return await next();
		} catch {
			return fail("internal" as const, { status: 500 });
		}
	})
	.route("GET", "/", () => ok([{ id: "1", name: "a" }]))
	.route("GET", "/:id", ({ request }) =>
		request.params.id === "0"
			? fail("missing" as const, { status: 404 })
			: ok({ id: request.params.id, name: "a" }),
	)
	.route("DELETE", "/:id", () => ok(undefined, { status: 204 }));

const root = new Module()
	.middleware(cors({ origin: /^https:\/\/[a-z]+\.example$/u }))
	.use(users)
	.route("GET", "/health", () => ok({ status: "up" as const }));

export const app = new Cudenix(root);

export interface Usages {
	routes: NonNullable<(typeof root)["~routes"]>;
}
