import type { AppState } from "@/core/compile/compile";
import { BUN_ROUTE_METHODS } from "@/core/compile/native";
import { coverKeys, isPatternSegment } from "@/utils/paths/cover-keys";
import type { HttpMethod } from "@/utils/types/http-method";
import type { MaybePromise } from "@/utils/types/maybe-promise";

export type ServedFetch = (
	request: Request,
	server: Bun.Server<unknown>,
) => MaybePromise<Response>;

type ListenRoutes = Readonly<Record<string, Bun.Serve.BaseRouteValue>>;

const PARAM_SEGMENT = /\/:[^/]+/gu;

const isPatternKey = (key: string): boolean =>
	key.includes("*") || key.includes(":");

const isMethodMap = (value: unknown): boolean =>
	typeof value === "object" &&
	value !== null &&
	!(value instanceof Response) &&
	!(value instanceof Blob) &&
	Object.keys(value).every((method) =>
		BUN_ROUTE_METHODS.has(method as HttpMethod),
	);

export const joinRoutes = (
	compiled: AppState["routes"],
	declared: ListenRoutes,
	paths: AppState["paths"],
	fetch: ServedFetch,
): Bun.Serve.Routes<unknown, string> => {
	const joined: Record<string, unknown> = { ...compiled };
	const declaredPaths = Object.keys(declared);
	const unroutable = declaredPaths.find((key) => isPatternKey(key));
	const hasRootWildcard = Object.hasOwn(declared, "/*");
	const shapes = new Set<string>();

	for (const path of Object.keys(compiled)) {
		shapes.add(path.replaceAll(PARAM_SEGMENT, "/:"));
	}

	for (const [path, methods] of paths) {
		const keys = coverKeys(path);

		if (hasRootWildcard && keys.includes("/*")) {
			const segment = path
				.split("/")
				.find((piece) => isPatternSegment(piece));

			if (segment !== undefined) {
				throw new Error(
					`listen routes cannot cover the compiled route "${path}": Bun reads its segment "${segment}" as a pattern`,
				);
			}
		}

		for (let i = 0; i < keys.length; i++) {
			const key = keys[i]!;

			shapes.add(key.replaceAll(PARAM_SEGMENT, "/:"));

			if (unroutable === undefined) {
				continue;
			}

			// Bun closes the connection when a method outside its nine reaches a method map under "/*"
			if (key === "/*") {
				joined[key] = fetch;

				continue;
			}

			const own = compiled[key];

			let handlers = joined[key] as Record<string, unknown> | undefined;

			if (handlers === undefined || handlers === own) {
				handlers = { ...own };
				joined[key] = handlers;
			}

			for (const method of BUN_ROUTE_METHODS) {
				// compile() registers the HEAD of every static GET but a file, whose HEAD Bun answers with Date and Last-Modified
				if (method !== "HEAD" || !(handlers.GET instanceof Response)) {
					handlers[method] ??= fetch;
				}
			}
		}

		for (const method of methods) {
			if (unroutable !== undefined && !BUN_ROUTE_METHODS.has(method)) {
				throw new Error(
					`listen route "${unroutable}" can shadow the compiled route "${method} ${path}", whose method Bun cannot route`,
				);
			}
		}
	}

	for (let i = 0; i < declaredPaths.length; i++) {
		const path = declaredPaths[i]!;
		const value = declared[path];

		if (typeof value === "function" || isMethodMap(value)) {
			throw new TypeError(
				`listen route "${path}" must be a static value: declare a handler with route()`,
			);
		}

		if (shapes.has(path.replaceAll(PARAM_SEGMENT, "/:"))) {
			throw new Error(
				`listen route "${path}" collides with a compiled route`,
			);
		}

		joined[path] = value;
	}

	return joined as Bun.Serve.Routes<unknown, string>;
};
