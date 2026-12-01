import type { AppState } from "@/core/compile/compile";
import { Cudenix, type ListenOptions } from "@/core/cudenix";
import type { AnyModule } from "@/core/module";

export interface ServeAppOptions {
	listen?: ListenOptions;
}

export interface ServedApp extends AsyncDisposable {
	app: Cudenix<AnyModule>;
	fallbackCalls: () => number;
	fetch: (path: `/${string}`, init?: RequestInit) => Promise<Response>;
	port: number;
	url: (path: `/${string}`) => string;
}

type ServeOptions = Parameters<typeof Bun.serve>[0];

export const appState = (app: Cudenix<AnyModule>): AppState =>
	app as unknown as AppState;

export const serveApp = (
	module: AnyModule,
	options?: ServeAppOptions,
): ServedApp => {
	const app = new Cudenix<AnyModule>(module);
	const { serve } = Bun;

	const listen = options?.listen;

	let fallbackCalls = 0;
	let port: number;

	Bun.serve = ((serveOptions: ServeOptions) =>
		serve({
			...serveOptions,
			fetch(request, server) {
				fallbackCalls++;

				return serveOptions.fetch?.call(this, request, server);
			},
		} as ServeOptions)) as typeof Bun.serve;

	try {
		port = app.listen(
			listen !== undefined && "unix" in listen
				? listen
				: ({
						hostname: "127.0.0.1",
						port: 0,
						...listen,
					} as ListenOptions),
		).port!;
	} finally {
		Bun.serve = serve;
	}

	return {
		app,
		fallbackCalls: () => fallbackCalls,
		fetch: (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init),
		port,
		async [Symbol.asyncDispose]() {
			await app.server?.stop(true);
		},
		url: (path) => `http://127.0.0.1:${port}${path}`,
	};
};
