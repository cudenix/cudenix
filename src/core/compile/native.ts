import type { AppState, CompiledRoute } from "@/core/compile/compile";
import { isInMemory } from "@/core/compile/head";
import type { Endpoint } from "@/core/compile/router";
import { isPathFile } from "@/utils/files/is-path-file";
import { matchesEntityTag } from "@/utils/headers/matches-entity-tag";
import { stampDate } from "@/utils/headers/stamp-date";
import { LITERAL_SYNTAX_SOURCE } from "@/utils/paths/encode-path-literal";
import { isStaticSegment, PLAIN_SEGMENT } from "@/utils/paths/segment-kind";
import type { HttpMethod } from "@/utils/types/http-method";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import { isDotSegment } from "@/utils/urls/is-dot-segment";

type NativeFallback = (
	request: Request,
	server: Bun.Server<unknown>,
) => MaybePromise<Response>;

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

// Bun matches the raw target, which a client sends with the characters of needsPathEncoding encoded, and reads any ":" as a param
const NON_NATIVE = new RegExp(
	String.raw`${LITERAL_SYNTAX_SOURCE}|/\*|[^/]:|\.\.\.`,
	"u",
);

export const isNativePath = (path: string): boolean => !NON_NATIVE.test(path);

const mayShadow = (
	other: readonly string[],
	native: readonly string[],
): boolean => {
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
		if (
			segment !== fixed &&
			isStaticSegment(segment) &&
			PLAIN_SEGMENT.test(fixed)
		) {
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

			for (
				let j = 0;
				candidates !== undefined && j < candidates.length;
				j++
			) {
				if (mayShadow(candidates[j]!, segments)) {
					isShadowed = true;

					break;
				}
			}

			// a synthetic route follows every declared one, natives included, whatever the rank Bun goes by
			for (
				let j = 0;
				!isShadowed && declared !== undefined && j < declared.length;
				j++
			) {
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

const NOT_MODIFIED_STATUS = 304;
const PRECONDITION_FAILED_STATUS = 412;

const entityTagOf = (response: Response, body: Blob): string | undefined => {
	const declared = response.headers.get("etag");

	if (declared !== null || body.size === 0) {
		return declared ?? undefined;
	}

	const hash = new DataView(new ArrayBuffer(8));

	// Bun tags a static route with the xxHash64 of its body as 16 hex digits
	hash.setBigUint64(
		0,
		Bun.hash.xxHash64(Bun.peek(body.bytes()) as Uint8Array),
	);

	return `"${new Uint8Array(hash.buffer).toHex()}"`;
};

interface StaticHead {
	readonly etag: string | undefined;
	readonly failed: Response | undefined;
	readonly head: Response;
	readonly unchanged: Response | undefined;
}

const preconditionFailedOf = (headers: Headers): Response => {
	const failed = new Headers(headers);

	failed.set("content-length", "0");

	return new Response(undefined, {
		headers: failed,
		status: PRECONDITION_FAILED_STATUS,
	});
};

const buildStaticHead = (response: Response): StaticHead => {
	const body = Bun.peek(response.clone().blob()) as Blob;
	const etag = entityTagOf(response, body);
	const isOk = response.status === 200;

	if (etag === undefined) {
		return {
			etag,
			failed: isOk ? preconditionFailedOf(response.headers) : undefined,
			head: response,
			unchanged: undefined,
		};
	}

	const headers = new Headers(response.headers);

	headers.set("etag", etag);

	const head = new Response(body, {
		headers,
		status: response.status,
		statusText: response.statusText,
	});

	if (!isOk) {
		return { etag, failed: undefined, head, unchanged: undefined };
	}

	const notModified = new Headers(headers);

	notModified.delete("content-length");

	return {
		etag,
		failed: preconditionFailedOf(headers),
		head,
		unchanged: new Response(undefined, {
			headers: notModified,
			status: NOT_MODIFIED_STATUS,
		}),
	};
};

// Bun derives the HEAD of a static GET with its ETag, its 412 and its 304 but without Date, so cudenix derives it the same way, on the first HEAD that hashing the body waits for, and stamps the date
const createStaticHead = (response: Response): NativeFallback => {
	let built: StaticHead | undefined;

	return (request): Response => {
		const { etag, failed, head, unchanged } = (built ??=
			buildStaticHead(response));

		if (failed !== undefined) {
			const { headers } = request;
			const required = headers.get("if-match");

			// Bun ignores an empty condition, which as a list would match nothing
			if (required && !matchesEntityTag(required, etag, false)) {
				return stampDate(failed.clone());
			}

			const cached = headers.get("if-none-match");

			if (
				unchanged !== undefined &&
				cached &&
				matchesEntityTag(cached, etag, true)
			) {
				return stampDate(unchanged.clone());
			}
		}

		return stampDate(head.clone());
	};
};

// apart from registerNativeRoute, so an app without static routes never compiles it
const registerStaticRoute = (
	pathRoutes: AppState["routes"][string],
	method: HttpMethod,
	endpoint: Endpoint,
	response: Response,
	content: unknown,
): boolean => {
	const { dispatch } = endpoint;
	// an in-memory body names its type and is no file, and no content leaves no body, so only the others are read to choose
	const isRead = content !== undefined && !isInMemory(content);
	const settled = isRead ? Bun.peek(response.clone().blob()) : undefined;

	if (isRead && !(settled instanceof Blob)) {
		return false;
	}

	const body = settled as Blob | undefined;
	const isDerived =
		endpoint.route.method === "GET" && pathRoutes.GET instanceof Response;

	if (method !== "HEAD") {
		// a static Response route tags every method with an ETag, which a PUT must not send, and names no type for an untyped body, which Bun sniffs only from a handler
		pathRoutes[method] =
			method === "GET" &&
			(body === undefined ||
				body.size === 0 ||
				response.headers.has("content-type"))
				? response
				: dispatch;
	} else if (body !== undefined && isPathFile(body)) {
		// Bun stats a file route on each request and answers its HEAD with Date and Last-Modified
		if (!isDerived) {
			pathRoutes.HEAD = dispatch;
		}
	} else if (isDerived) {
		pathRoutes.HEAD = createStaticHead(response);
	} else {
		// Bun hands a method it does not know to fetch as GET when a static Response sits under HEAD
		pathRoutes.HEAD = (): Response => stampDate(response.clone());
	}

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
