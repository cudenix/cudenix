import type { AnyCudenix, OwnedRequest } from "@/ecosystem/client/transport";
import type { MaybePromise } from "@/utils/types/maybe-promise";

export interface FollowTools {
	readonly appOrigin: string;
	readonly bunOptionsOf: (init: BunFetchRequestInit) => BunFetchRequestInit | undefined;
	readonly decode: (response: Response) => Response;
	readonly fetchInMemory: (app: AnyCudenix, request: Request) => MaybePromise<Response>;
	readonly isRedirect: (status: number) => boolean;
	readonly markRedirected: (response: Response, url: string) => void;
	readonly OwnedRequest: typeof OwnedRequest;
}

const BODY_HEADERS = ["content-encoding", "content-language", "content-location", "content-type"];
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
const FETCH_HINT = ". For more information, pass `verbose: true` in the second argument to fetch()";
const MAX_REDIRECTS = 126;

const deleteHeaders = (headers: Headers, names: readonly string[]): void => {
	for (let i = 0; i < names.length; i++) {
		headers.delete(names[i]!);
	}
};

// the same error Bun's fetch rejects with, so every mode of the client fails alike
const fetchError = (code: string, path: string, reason?: string): TypeError =>
	Object.assign(
		new TypeError(
			reason === undefined ? `${code} fetching "${path}"${FETCH_HINT}` : `${code}: ${reason}`,
		),
		{ code, errno: 0, path },
	);

const withoutFragment = (url: string): string => {
	const end = url.indexOf("#");

	return end === -1 ? url : url.slice(0, end);
};

const settle = (response: Response, url: string, hops: number, tools: FollowTools): Response => {
	if (hops > 0) {
		tools.markRedirected(response, withoutFragment(url));
	} else if (response.url === "") {
		Object.defineProperty(response, "url", { value: url });
	}

	return response;
};

const hop = async (
	app: AnyCudenix,
	request: Request,
	init: BunFetchRequestInit,
	response: Response,
	hops: number,
	path: string,
	tools: FollowTools,
): Promise<Response> => {
	const { redirect } = request;

	if (redirect === "manual") {
		return settle(response, request.url, hops, tools);
	}

	if (redirect === "error") {
		await response.body?.cancel();

		throw fetchError("UnexpectedRedirect", path);
	}

	const location = response.headers.get("location");

	if (location === null || location === "") {
		return settle(response, request.url, hops, tools);
	}

	await response.body?.cancel();

	if (hops === MAX_REDIRECTS) {
		throw fetchError(
			"TooManyRedirects",
			path,
			`The response redirected too many times${FETCH_HINT}`,
		);
	}

	const url = URL.parse(location, request.url);

	if (url === null) {
		throw fetchError("RedirectURLInvalid", path, "Redirect URL in Location header is invalid.");
	}

	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw fetchError("UnsupportedRedirectProtocol", path);
	}

	const { status } = response;
	const { method } = request;
	const headers = new Headers(request.headers);
	const toGet =
		((status === 301 || status === 302) && method === "POST") ||
		(status === 303 && method !== "GET" && method !== "HEAD");

	if (toGet) {
		deleteHeaders(headers, BODY_HEADERS);
	} else if (init.body instanceof ReadableStream) {
		throw new TypeError(
			"Request body is a ReadableStream and cannot be replayed for this redirect",
		);
	} else if (init.body instanceof FormData) {
		// the next request serializes the form again with a new boundary
		headers.delete("content-type");
	}

	if (url.origin !== new URL(request.url).origin) {
		deleteHeaders(headers, CREDENTIAL_HEADERS);
	}

	const options = tools.bunOptionsOf(init);
	// bun-types leaves undefined out of the RequestInit fields, though fetch reads an undefined field as left out
	const nextInit = {
		...options,
		body: toGet ? undefined : init.body,
		headers,
		method: toGet ? "GET" : method,
		redirect,
		signal: init.signal,
	} as BunFetchRequestInit;

	let next: Request;
	let returned: Response;

	if (url.origin === tools.appOrigin) {
		const owned = new tools.OwnedRequest(url.href, nextInit);

		owned.origin = request;
		next = owned;
		returned = tools.decode(await tools.fetchInMemory(app, owned));
	} else {
		// like Bun's fetch, a hop to another origin leaves the unix socket for the rest of the chain
		delete nextInit.unix;
		next = new Request(url.href, nextInit);
		// each hop comes back here, so one count and one error hold for the whole chain
		returned = await fetch(next, { ...tools.bunOptionsOf(nextInit), redirect: "manual" });
	}

	if (tools.isRedirect(returned.status)) {
		return hop(app, next, nextInit, returned, hops + 1, path, tools);
	}

	if (!returned.redirected) {
		tools.markRedirected(returned, withoutFragment(next.url));
	}

	return returned;
};

export const follow = (
	app: AnyCudenix,
	request: Request,
	init: BunFetchRequestInit,
	response: Response,
	tools: FollowTools,
): Promise<Response> => hop(app, request, init, response, 0, request.url, tools);
