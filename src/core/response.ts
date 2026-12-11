import type { ContextResponse } from "@/core/context";
import { internalServerError } from "@/core/guard";
import { untimedBody } from "@/core/servers";
import { unservableFileError } from "@/utils/files/unservable-file-error";
import type { StagedHeadersInstance } from "@/utils/headers/staged-headers";
import {
	IN_MEMORY_REQUESTS,
	UNSERVED,
	type UnservedRequest,
} from "@/utils/requests/in-memory-requests";

export const CONTENT_JSON = 0;
export const CONTENT_RESPONSE = 1;
export const CONTENT_TEXT = 2;
export const CONTENT_BYTES = 3;
export const CONTENT_STREAM = 4;

export type ContentKind = 0 | 1 | 2 | 3 | 4;

export const NOT_FOUND =
	/* @__PURE__ */
	new Response(undefined, { status: 404 });

const NOT_CONTENT =
	/* @__PURE__ */
	new Response(undefined, { status: 204 });

const BINARY_TYPE = "application/octet-stream";

const ignore = (): void => undefined;

const BINARY_HEADERS =
	/* @__PURE__ */
	new Headers({ "content-type": BINARY_TYPE });

const BINARY_INIT = { headers: BINARY_HEADERS };

const OBJECT_PROTOTYPE = Object.prototype;

const STREAM_INIT = {
	headers: { "cache-control": "no-cache", "content-type": "text/event-stream" },
};

export const classifyContent = (inner: unknown): ContentKind => {
	if (typeof inner !== "object") {
		return typeof inner === "string" ? CONTENT_TEXT : CONTENT_JSON;
	}

	if (inner === null || Array.isArray(inner)) {
		return CONTENT_JSON;
	}

	const prototype: unknown = Object.getPrototypeOf(inner);

	if (
		(prototype === OBJECT_PROTOTYPE || prototype === null) &&
		!(Symbol.asyncIterator in inner)
	) {
		return CONTENT_JSON;
	}

	if (inner instanceof Response) {
		return CONTENT_RESPONSE;
	}

	if (
		ArrayBuffer.isView(inner) ||
		inner instanceof ArrayBuffer ||
		inner instanceof URLSearchParams
	) {
		return CONTENT_BYTES;
	}

	return inner instanceof Blob ||
		inner instanceof ReadableStream ||
		inner instanceof FormData ||
		Symbol.asyncIterator in inner
		? CONTENT_STREAM
		: CONTENT_JSON;
};

const applyCookies = (result: Response, cookies: Bun.CookieMap): void => {
	const setCookieHeaders = cookies.toSetCookieHeaders();

	for (let i = 0; i < setCookieHeaders.length; i++) {
		result.headers.append("set-cookie", setCookieHeaders[i]!);
	}
};

const applyHeaders = (result: Response, headers: StagedHeadersInstance): void => {
	const target = result.headers;
	const { fieldNames, fieldValues } = headers;

	for (let i = 0; i < fieldNames.length; i++) {
		const name = fieldNames[i]!;

		// a materialized response holds at most these two, so the rest skip the lookup of set
		if (name === "content-type" || name === "cache-control") {
			target.set(name, fieldValues[i]!);
		} else {
			target.append(name, fieldValues[i]!);
		}
	}
};

const applyOwnHeaders = (result: Response, headers: StagedHeadersInstance): void => {
	const target = result.headers;
	const { fieldNames, fieldValues } = headers;

	for (let i = 0; i < fieldNames.length; i++) {
		const name = fieldNames[i]!;

		if (name === "set-cookie" || name === "vary") {
			target.append(name, fieldValues[i]!);
		} else {
			target.set(name, fieldValues[i]!);
		}
	}
};

const finish = (
	result: Response,
	cookies: Bun.CookieMap | undefined,
	headers: StagedHeadersInstance | undefined,
): Response => {
	if (headers !== undefined && headers.fieldNames.length > 0) {
		applyHeaders(result, headers);
	}

	if (cookies !== undefined) {
		applyCookies(result, cookies);
	}

	return result;
};

// a route may return one Response again, so the staged headers go on a clone, and the original lets go of a stream it would otherwise buffer for that clone
export const copyResponse = (inner: Response): Response => {
	const copy = inner.clone();

	inner.body?.cancel().catch(ignore);

	return copy;
};

const finishOwn = (
	inner: Response,
	cookies: Bun.CookieMap | undefined,
	headers: StagedHeadersInstance | undefined,
	raw: Request | undefined,
	owned: Response | undefined,
): Response => {
	// a 200 that a GET sends is consumed, so only a HEAD or another status may come back with the staged headers
	const result =
		inner === owned || (raw !== undefined && inner.status === 200)
			? inner
			: copyResponse(inner);

	if (headers !== undefined && headers.fieldNames.length > 0) {
		applyOwnHeaders(result, headers);
	}

	if (cookies !== undefined) {
		applyCookies(result, cookies);
	}

	return result;
};

const assertUnread = (inner: Response): Response => {
	if (inner.bodyUsed) {
		throw new TypeError("a route returned a Response whose body was already read");
	}

	return inner;
};

// a Response of a missing, unreadable or directory file fails only once its body is read, so a request Bun does not serve answers it here
export const unservableFile = (content: unknown): Response | undefined => {
	const error = unservableFileError(content);

	return error === undefined ? undefined : internalServerError(error);
};

const servesFileItself = (
	raw: Request | undefined,
	server: Bun.Server<unknown> | undefined,
): boolean =>
	raw === undefined ||
	(!IN_MEMORY_REQUESTS.has(raw) &&
		server !== undefined &&
		(raw as UnservedRequest)[UNSERVED] !== true);

const needsBinaryType = (
	raw: Request | undefined,
	server: Bun.Server<unknown> | undefined,
): boolean => (raw === undefined ? server === undefined : IN_MEMORY_REQUESTS.has(raw));

// Bun serves empty bytes with no type, so in memory they get none either
const binaryInit = (
	inner: ArrayBuffer | ArrayBufferView,
	status: number,
): ResponseInit | undefined => {
	if (inner.byteLength === 0) {
		return status === 200 ? undefined : { status };
	}

	return status === 200 ? BINARY_INIT : { headers: BINARY_HEADERS, status };
};

const materialize = (
	content: ContextResponse["content"],
	raw: Request | undefined,
	server: Bun.Server<unknown> | undefined,
): Response => {
	if (!content) {
		return NOT_CONTENT.clone();
	}

	if (content instanceof ReadableStream) {
		return new Response(content, STREAM_INIT);
	}

	const inner = content.content;
	const { status } = content;

	if (inner === null || inner === undefined) {
		return status === 204 ? NOT_CONTENT.clone() : new Response(undefined, { status });
	}

	const kind = classifyContent(inner);

	if (kind === CONTENT_JSON) {
		return status === 200 ? Response.json(inner) : Response.json(inner, { status });
	}

	if (kind === CONTENT_RESPONSE) {
		return assertUnread(inner as Response);
	}

	if (kind === CONTENT_STREAM) {
		if (!(inner instanceof Blob)) {
			// Bun names no type for a ReadableStream or an async iterable, so a browser would sniff it
			if (!(inner instanceof FormData)) {
				return new Response(
					untimedBody(inner as AsyncIterable<unknown>, raw, server) as Bun.BodyInit,
					status === 200 ? BINARY_INIT : { headers: BINARY_HEADERS, status },
				);
			}
		} else if (!servesFileItself(raw, server)) {
			const failed = unservableFile(inner);

			if (failed !== undefined) {
				return failed;
			}
		}
	}

	if (
		kind === CONTENT_BYTES &&
		!(inner instanceof URLSearchParams) &&
		needsBinaryType(raw, server)
	) {
		return new Response(
			inner as Bun.BodyInit,
			binaryInit(inner as ArrayBuffer | ArrayBufferView, status),
		);
	}

	return status === 200
		? new Response(inner as Bun.BodyInit)
		: new Response(inner as Bun.BodyInit, { status });
};

const materializeStaged = (
	content: ContextResponse["content"],
	cookies?: Bun.CookieMap,
	headers?: StagedHeadersInstance,
	raw?: Request,
	server?: Bun.Server<unknown>,
	owned?: Response,
): Response => {
	if (!content) {
		return finish(NOT_CONTENT.clone(), cookies, headers);
	}

	if (content instanceof ReadableStream) {
		return finish(new Response(content, STREAM_INIT), cookies, headers);
	}

	const inner = content.content;
	const { status } = content;

	if (inner === null || inner === undefined) {
		return finish(
			status === 204 ? NOT_CONTENT.clone() : new Response(undefined, { status }),
			cookies,
			headers,
		);
	}

	const kind = classifyContent(inner);

	if (kind === CONTENT_JSON) {
		return finish(
			status === 200 ? Response.json(inner) : Response.json(inner, { status }),
			cookies,
			headers,
		);
	}

	if (kind === CONTENT_RESPONSE) {
		return finishOwn(assertUnread(inner as Response), cookies, headers, raw, owned);
	}

	if (kind === CONTENT_STREAM) {
		if (!(inner instanceof Blob)) {
			// Bun names no type for a ReadableStream or an async iterable, so a browser would sniff it
			if (!(inner instanceof FormData)) {
				return finish(
					new Response(
						untimedBody(inner as AsyncIterable<unknown>, raw, server) as Bun.BodyInit,
						status === 200 ? BINARY_INIT : { headers: BINARY_HEADERS, status },
					),
					cookies,
					headers,
				);
			}
		} else if (!servesFileItself(raw, server)) {
			const failed = unservableFile(inner);

			if (failed !== undefined) {
				return failed;
			}
		}
	}

	if (
		kind === CONTENT_BYTES &&
		!(inner instanceof URLSearchParams) &&
		needsBinaryType(raw, server)
	) {
		return finish(
			new Response(
				inner as Bun.BodyInit,
				binaryInit(inner as ArrayBuffer | ArrayBufferView, status),
			),
			cookies,
			headers,
		);
	}

	return finish(
		status === 200
			? new Response(inner as Bun.BodyInit)
			: new Response(inner as Bun.BodyInit, { status }),
		cookies,
		headers,
	);
};

export const response = (
	content: ContextResponse["content"],
	cookies?: Bun.CookieMap,
	headers?: StagedHeadersInstance,
	raw?: Request,
	server?: Bun.Server<unknown>,
	owned?: Response,
): Response =>
	cookies === undefined && (headers === undefined || headers.fieldNames.length === 0)
		? materialize(content, raw, server)
		: materializeStaged(content, cookies, headers, raw, server, owned);
