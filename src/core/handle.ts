import { discardStaged, keepSurviving, type Run } from "@/core/chain";
import { toHead } from "@/core/compile/head";
import type { Endpoint } from "@/core/compile/router";
import {
	type AnyContext,
	Context,
	type OwnedStagedResponse,
} from "@/core/context";
import { internalServerError } from "@/core/guard";
import type { AnyFail, AnyOk } from "@/core/reply";
import { response } from "@/core/response";
import { LISTEN_SERVERS } from "@/core/servers";
import { type SocketRoute, UPGRADE, upgradeSocket } from "@/core/socket";
import { percentDecode } from "@/utils/encodings/percent-decode";
import { stampDate } from "@/utils/headers/stamp-date";
import { PARAM_FLAG_REST } from "@/utils/paths/compile-path-pattern";
import { isAbort } from "@/utils/requests/is-abort";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import { decodeRestParam } from "@/utils/urls/decode-rest-param";
import { isDotSegment } from "@/utils/urls/is-dot-segment";
import { isWebSocketUpgrade } from "@/utils/websockets/is-websocket-upgrade";

export const parseParams = (
	endpoint: Endpoint,
	request: Request,
	match: RegExpExecArray | undefined,
): Record<string, unknown> | undefined => {
	if (match === undefined) {
		return (request as Bun.BunRequest).params;
	}

	const { matchOffset, paramFlags, paramKeys } = endpoint;
	const parsed: Record<string, unknown> = {};

	for (let i = 0; i < paramKeys.length; i++) {
		const value = match[matchOffset + i];

		if (value === undefined) {
			continue;
		}

		if (paramFlags[i]! < PARAM_FLAG_REST) {
			const decoded = percentDecode(value);

			// Bun hands the raw target as the url when Host is missing or invalid, so a param can be a dot segment
			if (isDotSegment(decoded)) {
				return undefined;
			}

			parsed[paramKeys[i]!] = decoded;

			continue;
		}

		const segments = decodeRestParam(value);

		if (segments === undefined) {
			return undefined;
		}

		parsed[paramKeys[i]!] = segments;
	}

	return parsed;
};

const ABORTED_INIT = { status: 500 };

const PAYLOAD_TOO_LARGE_INIT = { status: 413 };

// Bun answers 413 itself and rejects the read with a plain Error, so only its message tells the client's fault apart
const isBodyLimit = (error: unknown): boolean =>
	error instanceof Error &&
	error.message === "Request body exceeded maxRequestBodySize";

const lastResort = (context: AnyContext, error: unknown): Response => {
	if (isAbort(error, context.response.raw)) {
		return new Response(undefined, ABORTED_INIT);
	}

	return isBodyLimit(error)
		? new Response(undefined, PAYLOAD_TOO_LARGE_INIT)
		: internalServerError(error);
};

const failed = (context: AnyContext, error: unknown): Response => {
	discardStaged(context);

	return keepSurviving(lastResort(context, error), context.response);
};

export const respond = (context: AnyContext): Response => {
	const staged = context.response as OwnedStagedResponse;

	return response(
		staged.content,
		staged.stagedCookies,
		staged.stagedHeaders,
		staged.raw,
		context.server,
		staged.owned,
	);
};

const respondHead = (context: AnyContext, served: boolean): Response => {
	const staged = context.response as OwnedStagedResponse;
	// a HEAD reply names the binary type itself: Bun omits the implicit one on HEAD
	const head = toHead(
		response(
			staged.content,
			staged.stagedCookies,
			staged.stagedHeaders,
			undefined,
			undefined,
			staged.owned,
		),
		(staged.content as AnyFail | AnyOk | undefined)?.content,
		served,
	);

	return served ? stampDate(head) : head;
};

export const handle = (
	endpoint: Endpoint,
	run: Run,
	request: Request,
	server: Bun.Server<unknown> | undefined,
	match?: RegExpExecArray,
): MaybePromise<Response> => {
	let params: Record<string, unknown> | undefined;

	if (endpoint.paramKeys.length > 0) {
		params = parseParams(endpoint, request, match);

		if (params === undefined) {
			return endpoint.notFound(request, server);
		}
	}

	const context = new Context(request, params, endpoint.path, server);

	let pending: MaybePromise<void>;

	try {
		pending = run(context);
	} catch (error) {
		return failed(context, error);
	}

	if (!(pending instanceof Promise)) {
		try {
			return respond(context);
		} catch (error) {
			return failed(context, error);
		}
	}

	const fail = (error: unknown): Response => failed(context, error);

	// oxlint-disable-next-line promise/prefer-catch -- a catch would add a promise hop
	return pending.then((): Response => {
		try {
			return respond(context);
		} catch (error) {
			return failed(context, error);
		}
	}, fail);
};

export const handleHead = (
	endpoint: Endpoint,
	run: Run,
	request: Request,
	server: Bun.Server<unknown> | undefined,
	match: RegExpExecArray | undefined,
	served: boolean,
): MaybePromise<Response> => {
	let params: Record<string, unknown> | undefined;

	if (endpoint.paramKeys.length > 0) {
		params = parseParams(endpoint, request, match);

		if (params === undefined) {
			return endpoint.notFound(request, server, served);
		}
	}

	const context = new Context(request, params, endpoint.path, server);

	let pending: MaybePromise<void>;

	try {
		pending = run(context);
	} catch (error) {
		return failed(context, error);
	}

	if (!(pending instanceof Promise)) {
		try {
			return respondHead(context, served);
		} catch (error) {
			return failed(context, error);
		}
	}

	const fail = (error: unknown): Response => failed(context, error);

	// oxlint-disable-next-line promise/prefer-catch -- a catch would add a promise hop
	return pending.then((): Response => {
		try {
			return respondHead(context, served);
		} catch (error) {
			return failed(context, error);
		}
	}, fail);
};

const UPGRADE_REQUIRED_INIT = {
	headers: { connection: "Upgrade", upgrade: "websocket" },
	status: 426,
};

const BAD_UPGRADE_INIT = { status: 400 };

export const upgradeRequired = (): Response =>
	new Response(undefined, UPGRADE_REQUIRED_INIT);

const finishUpgrade = (
	context: AnyContext,
	route: SocketRoute,
	served: boolean,
): Response | undefined => {
	if (context.response.content !== UPGRADE) {
		return respond(context);
	}

	if (!served) {
		const { server } = context;

		return server === undefined || LISTEN_SERVERS.has(server)
			? upgradeRequired()
			: internalServerError(
					new Error(
						`websocket route ${route.subject} needs app.listen(): Bun.serve({ fetch: app.fetch }) cannot upgrade`,
					),
				);
	}

	return upgradeSocket(context, route)
		? undefined
		: new Response(undefined, BAD_UPGRADE_INIT);
};

export const handleUpgrade = (
	endpoint: Endpoint,
	run: Run,
	route: SocketRoute,
	fallback: Endpoint["dispatch"] | undefined,
	served: boolean,
	request: Request,
	server: Bun.Server<unknown> | undefined,
	match?: RegExpExecArray,
): MaybePromise<Response | undefined> => {
	if (!isWebSocketUpgrade(request.headers)) {
		if (fallback !== undefined) {
			return fallback(request, server, match);
		}

		return endpoint.paramKeys.length > 0 &&
			parseParams(endpoint, request, match) === undefined
			? endpoint.notFound(request, server, served)
			: upgradeRequired();
	}

	let params: Record<string, unknown> | undefined;

	if (endpoint.paramKeys.length > 0) {
		params = parseParams(endpoint, request, match);

		if (params === undefined) {
			return endpoint.notFound(request, server, served);
		}
	}

	const context = new Context(request, params, endpoint.path, server);

	let pending: MaybePromise<void>;

	try {
		pending = run(context);
	} catch (error) {
		return failed(context, error);
	}

	if (!(pending instanceof Promise)) {
		try {
			return finishUpgrade(context, route, served);
		} catch (error) {
			return failed(context, error);
		}
	}

	const fail = (error: unknown): Response => failed(context, error);

	// oxlint-disable-next-line promise/prefer-catch -- a catch would add a promise hop
	return pending.then((): Response | undefined => {
		try {
			return finishUpgrade(context, route, served);
		} catch (error) {
			return failed(context, error);
		}
	}, fail);
};
