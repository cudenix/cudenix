import type { Cudenix } from "@/core/cudenix";
import type { AnyModule } from "@/core/module";
import type { follow as Follow, FollowTools } from "@/ecosystem/client/follow";
import { IN_MEMORY_REQUESTS } from "@/utils/requests/in-memory-requests";
import type { MaybePromise } from "@/utils/types/maybe-promise";

export type AnyCudenix = Cudenix<AnyModule>;

export type Transport = (
	request: Request,
	init: BunFetchRequestInit,
) => MaybePromise<Response>;

export const APP_ORIGIN = "http://localhost";

const BUN_FETCH_OPTIONS = [
	"protocol",
	"proxy",
	"session",
	"tls",
	"unix",
	"verbose",
] as const;

export class OwnedRequest extends Request {
	declare origin: Request | undefined;
	declare private controller: AbortController | undefined;
	declare private linked: AbortSignal | undefined;

	abort(): void {
		this.controller?.abort();
	}

	link(): AbortSignal {
		if (this.linked === undefined) {
			const { origin } = this;
			const own =
				origin === undefined
					? (this.controller = new AbortController()).signal
					: origin.signal;

			this.linked = AbortSignal.any([
				Reflect.get(Request.prototype, "signal", this),
				own,
			]);
		}

		return this.linked;
	}
}

Object.defineProperty(OwnedRequest.prototype, "signal", {
	get(this: OwnedRequest): AbortSignal {
		return this.link();
	},
});

const isRedirect = (status: number): boolean =>
	status === 301 ||
	status === 302 ||
	status === 303 ||
	status === 307 ||
	status === 308;

const ignore = (): void => {
	// a cancel that rejects leaves nothing to release
};

const bunOptionsOf = (
	init: BunFetchRequestInit,
): BunFetchRequestInit | undefined => {
	let options: Record<string, unknown> | undefined;

	for (let i = 0; i < BUN_FETCH_OPTIONS.length; i++) {
		const name = BUN_FETCH_OPTIONS[i]!;
		const value = init[name];

		if (value !== undefined) {
			options ??= {};
			options[name] = value;
		}
	}

	return options;
};

const REDIRECTED = { value: true };

const decompressionFormat = (
	coding: string,
): Bun.CompressionFormat | undefined => {
	switch (coding) {
		case "br": {
			return "brotli";
		}
		case "deflate":
		case "zstd": {
			return coding;
		}
		case "gzip":
		case "x-gzip": {
			return "gzip";
		}
		default: {
			return undefined;
		}
	}
};

const markRedirected = (response: Response, url: string): void => {
	Object.defineProperty(response, "redirected", REDIRECTED);
	Object.defineProperty(response, "url", { value: url });
};

// like Bun's fetch, decode one known coding and keep content-encoding and content-length
const decode = (response: Response): Response => {
	const encoding = response.headers.get("content-encoding");

	if (encoding === null) {
		return response;
	}

	const format = decompressionFormat(encoding.trim().toLowerCase());

	if (format === undefined) {
		return response;
	}

	const { body } = response;

	if (body === null) {
		return response;
	}

	return new Response(body.pipeThrough(new DecompressionStream(format)), {
		headers: response.headers,
		status: response.status,
		statusText: response.statusText,
	});
};

const fetchInMemory = (
	app: AnyCudenix,
	request: Request,
): MaybePromise<Response> => {
	IN_MEMORY_REQUESTS.add(request);

	return app.fetch(request);
};

const FOLLOW_TOOLS: FollowTools = {
	appOrigin: APP_ORIGIN,
	bunOptionsOf,
	decode,
	fetchInMemory,
	isRedirect,
	markRedirected,
	OwnedRequest,
};

let loadedFollow: typeof Follow | undefined;

// only a redirect needs the code that follows it, so it loads with the first one
const follow = (
	app: AnyCudenix | undefined,
	request: Request,
	init: BunFetchRequestInit,
	response: Response,
): Promise<Response> =>
	loadedFollow === undefined
		? import("@/ecosystem/client/follow").then((loaded) => {
				loadedFollow = loaded.follow;

				return loadedFollow(app, request, init, response, FOLLOW_TOOLS);
			})
		: loadedFollow(app, request, init, response, FOLLOW_TOOLS);

const followIfRedirect = async (
	app: AnyCudenix,
	request: Request,
	init: BunFetchRequestInit,
	response: Response,
): Promise<Response> =>
	isRedirect(response.status)
		? follow(app, request, init, response)
		: response;

const guardBody = (response: Response, signal: AbortSignal): Response => {
	// Bun drops the implicit content-type of a FormData, Blob or URLSearchParams body once body is read first
	const { headers, redirected, status, statusText, url } = response;
	const { body } = response;

	if (body === null) {
		return response;
	}

	const guarded = new Response(
		body.pipeThrough(new TransformStream(), { signal }),
		{ headers, status, statusText },
	);

	if (redirected) {
		markRedirected(guarded, url);
	}

	return guarded;
};

const abortable = (
	pending: Promise<Response>,
	signal: AbortSignal,
): Promise<Response> => {
	const { promise, reject } = Promise.withResolvers<never>();
	const abort = (): void => {
		reject(signal.reason as Error);
	};
	const settled = pending
		.then((response) =>
			signal.aborted ? response : guardBody(response, signal),
		)
		.finally(() => {
			signal.removeEventListener("abort", abort);
		});

	signal.addEventListener("abort", abort, { once: true });
	settled
		.then((response) => {
			if (signal.aborted) {
				response.body?.cancel(signal.reason).catch(ignore);
			}
		})
		.catch(ignore);

	return Promise.race([settled, promise]);
};

export const urlTransport: Transport = (request, init) => {
	const options = bunOptionsOf(init);

	if (options?.unix === undefined || request.redirect !== "follow") {
		return fetch(request, options);
	}

	// Bun's fetch follows a redirect over TCP and forgets the unix socket
	options.redirect = "manual";

	return fetch(request, options).then(async (response) =>
		isRedirect(response.status)
			? follow(undefined, request, init, response)
			: response,
	);
};

export const appTransport =
	(app: AnyCudenix): Transport =>
	(request, init) => {
		const signal = init.signal ?? undefined;

		signal?.throwIfAborted();

		const { headers } = init;

		// the request copied these headers, and reading the copy costs more than asking the source
		if (
			headers !== undefined &&
			(!(headers instanceof Headers) || headers.has("accept-encoding"))
		) {
			request.headers.delete("accept-encoding");
		}

		const returned = fetchInMemory(app, request);

		if (signal === undefined) {
			if (returned instanceof Promise) {
				return returned.then(async (response) =>
					followIfRedirect(app, request, init, decode(response)),
				);
			}

			const response = decode(returned);

			return isRedirect(response.status)
				? follow(app, request, init, response)
				: response;
		}

		return abortable(
			returned instanceof Promise
				? returned.then(async (response) =>
						followIfRedirect(app, request, init, decode(response)),
					)
				: followIfRedirect(app, request, init, decode(returned)),
			signal,
		);
	};
