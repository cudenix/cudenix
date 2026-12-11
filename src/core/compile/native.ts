import type { AppState, CompiledRoute } from "@/core/compile/compile";
import { isInMemory } from "@/core/compile/head";
import type { Endpoint } from "@/core/compile/router";
import { LITERAL_SYNTAX_SOURCE } from "@/utils/paths/encode-path-literal";
import { isStaticSegment, PLAIN_SEGMENT } from "@/utils/paths/segment-kind";
import type { HttpMethod } from "@/utils/types/http-method";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import { isDotSegment } from "@/utils/urls/is-dot-segment";

type NativeFallback = (request: Request, server: Bun.Server<unknown>) => MaybePromise<Response>;

export const BUN_ROUTE_METHODS: ReadonlySet<HttpMethod> = new Set([
	"CONNECT",
	"DELETE",
	"GET",
	"HEAD",
	"OPTIONS",
	"PATCH",
	"POST",
	"PUT",
	"TRACE",
]);

// Bun matches the raw target, which a client sends with the characters of needsPathEncoding encoded
const NON_NATIVE = new RegExp(String.raw`${LITERAL_SYNTAX_SOURCE}|/\*|\.\.\.`, "u");

export const isNativePath = (path: string): boolean => !NON_NATIVE.test(path);

const mayShadow = (other: readonly string[], native: readonly string[]): boolean => {
	let isBounded = true;
	let required = 0;

	for (let i = 1; i < other.length; i++) {
		const segment = other[i]!;

		if (segment.startsWith("...")) {
			isBounded = false;
		}

		if (!segment.endsWith("?")) {
			required++;
		}
	}

	const count = native.length - 1;

	if (count < required || (isBounded && count > other.length - 1)) {
		return false;
	}

	for (let i = 1; i < other.length; i++) {
		const segment = other[i]!;

		if (segment.endsWith("?") || segment.startsWith("...")) {
			return true;
		}

		const fixed = native[i]!;

		// a router static matches its decoded literal and a plain native its raw one, so two different ones never meet
		if (segment !== fixed && isStaticSegment(segment) && PLAIN_SEGMENT.test(fixed)) {
			return false;
		}
	}

	return true;
};

export const degradeShadowedNatives = (compiled: CompiledRoute[]): void => {
	const byFirstSegment = new Map<string, string[][]>();
	const earlier: string[][] = [];

	let declared: string[][] | undefined;

	for (let i = 0; i < compiled.length; i++) {
		const route = compiled[i]!;
		const segments = route.path.split("/");
		const first = segments[1]!;
		const keyed = byFirstSegment.get(first);

		// synthetic routes sort after every declared one, so the first of them finds all the declared ones before it
		if (route.synthetic && declared === undefined) {
			declared = [];

			for (let j = 0; j < i; j++) {
				declared.push(compiled[j]!.path.split("/"));
			}
		}

		if (route.native) {
			// routes are sorted by rank, so none that starts with a param precedes a native that starts with a plain static
			const candidates = PLAIN_SEGMENT.test(first) ? keyed : earlier;

			let isShadowed = false;

			for (let j = 0; candidates !== undefined && j < candidates.length; j++) {
				if (mayShadow(candidates[j]!, segments)) {
					isShadowed = true;

					break;
				}
			}

			// a synthetic route follows every declared one, natives included, whatever the rank Bun goes by
			for (let j = 0; !isShadowed && declared !== undefined && j < declared.length; j++) {
				isShadowed = mayShadow(declared[j]!, segments);
			}

			if (!isShadowed) {
				continue;
			}

			route.native = false;
		}

		earlier.push(segments);

		if (!isStaticSegment(first)) {
			continue;
		}

		if (keyed === undefined) {
			byFirstSegment.set(first, [segments]);
		} else {
			keyed.push(segments);
		}
	}
};

// apart from registerNativeRoute, so an app without static routes never compiles it
const registerStaticRoute = (
	pathRoutes: AppState["routes"][string],
	method: HttpMethod,
	endpoint: Endpoint,
	response: Response,
	content: unknown,
): boolean => {
	// Bun answers the HEAD of a static GET like the GET itself, tags any other method of a static Response with an ETag, and gives a static HEAD a Content-Length 0 and conditionals that memory never sends, after registering it about twice as slowly as a handler
	if (method !== "GET") {
		return (
			method === "HEAD" &&
			endpoint.route.method === "GET" &&
			pathRoutes.GET instanceof Response
		);
	}

	// an in-memory body names its type and is no file, and no content leaves no body, so only the others are read to choose
	const isRead = content !== undefined && !isInMemory(content);
	const settled = isRead ? Bun.peek(response.clone().blob()) : undefined;

	if (isRead && !(settled instanceof Blob)) {
		return false;
	}

	const body = settled as Blob | undefined;

	// a static Response names no type for an untyped body, which Bun sniffs only from a handler
	pathRoutes[method] =
		body === undefined || body.size === 0 || response.headers.has("content-type")
			? response
			: endpoint.dispatch;

	return true;
};

export const registerNativeRoute = (
	routes: AppState["routes"],
	method: HttpMethod,
	endpoint: Endpoint,
	fallback: NativeFallback,
	content: unknown,
): void => {
	const { dispatch, path, response } = endpoint;

	let pathRoutes = routes[path];

	if (pathRoutes === undefined) {
		pathRoutes = {};

		routes[path] = pathRoutes;
	}

	if (
		response !== undefined &&
		endpoint.paramKeys.length === 0 &&
		registerStaticRoute(pathRoutes, method, endpoint, response, content)
	) {
		return;
	}

	if (endpoint.paramKeys.length === 0) {
		pathRoutes[method] = dispatch;

		return;
	}

	// Bun matches its routes on the raw target, so ".." or a backslash reaches a param that the normalized url no longer has
	pathRoutes[method] = (request, server): MaybePromise<Response> => {
		const { params } = request;

		for (const key in params) {
			if (isDotSegment(params[key]!) || params[key]!.includes("\\")) {
				return fallback(request, server);
			}
		}

		return dispatch(request, server);
	};
};
