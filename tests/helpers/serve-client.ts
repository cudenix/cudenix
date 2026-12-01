import { Cudenix } from "@/core/cudenix";
import type { AnyModule } from "@/core/module";
import { client, type ClientInit } from "@/ecosystem/client/client";

export type ClientMode = "app" | "url";

export const CLIENT_MODES: readonly ClientMode[] = ["app", "url"];

export const serveClient = <const App extends AnyModule>(
	mode: ClientMode,
	module: App,
	init?: ClientInit,
) => {
	const app = new Cudenix(module);
	const server =
		mode === "url"
			? app.listen({ hostname: "127.0.0.1", port: 0 })
			: undefined;

	return {
		api:
			server === undefined
				? client(app, init)
				: client<typeof app>(server.url.origin, init),
		app,
		origin: server === undefined ? "http://localhost" : server.url.origin,
		async [Symbol.asyncDispose]() {
			await server?.stop(true);
		},
	};
};
