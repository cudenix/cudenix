import type { AnyFail, AnyOk } from "@/core/reply";
import type { SSEStream } from "@/core/route";
import type {
	ClientSSEStream,
	readEventStream as ReadEventStream,
	StreamOwner,
} from "@/ecosystem/client/sse";
import type { Transport } from "@/ecosystem/client/transport";
import { parseContent } from "@/utils/bodies/parse-content";
import { EVENT_STREAM } from "@/utils/headers/media-types";
import type { Jsonify } from "@/utils/types/jsonify";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { SSEFrame } from "@/utils/types/sse-frame";

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS2883)
export type AnyClientReply = {
	readonly content: unknown;
	readonly raw: Response;
	readonly status: number;
	readonly success: boolean;
};

export type ClientReply<Response, Method> = 0 extends 1 & Response
	? AnyClientReply
	: EachReply<Response, Method, Response> | LimitReply | UnhandledErrorReply;

export type Rebuild = () => MaybePromise<BunFetchRequestInit>;

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS2883)
type AnyStreamReply = {
	readonly content: SSEStream<
		SSEFrame<unknown, string>,
		AnyFail | AnyOk | undefined
	>;
	readonly success: true;
};

type ClientContent<Content> = Content extends null | undefined | void
	? undefined
	: Content extends string
		? string extends Content
			? Content | undefined
			: Content extends ""
				? undefined
				: Content
		: Content extends ArrayBuffer | ArrayBufferView
			? Blob
			: Content extends FormData
				? FormData
				: Content extends URLSearchParams
					? URLSearchParams
					: Content extends
								| AsyncIterable<unknown>
								| Blob
								| ReadableStream
								| Response
						? unknown
						: Jsonify<Content>;

type EachReply<Response, Method, All> = Response extends AnyStreamReply
	? 0 extends 1 & Response["content"]
		? PlainReply<Response, Method>
		: StreamReply<
				Response,
				| LimitReply
				| PlainReply<Exclude<All, AnyStreamReply>, Method>
				| UnhandledErrorReply
			>
	: PlainReply<Response, Method>;

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS2883)
type LimitReply = {
	readonly content: undefined;
	readonly raw: globalThis.Response;
	readonly status: 413 | 431;
	readonly success: false;
};

type PlainReply<Response, Method> = Response extends AnyFail | AnyOk
	? Response["content"] extends globalThis.Response
		? unknown extends Response["content"]
			? TypedReply<Response, Method>
			: AnyClientReply
		: | (Response["status"] extends RedirectStatus ? AnyClientReply : never)
			| TypedReply<Response, Method>
	: never;

type RedirectStatus = 301 | 302 | 303 | 307 | 308;

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS2883)
type StreamReply<Response, Rejected> = {
	readonly content: Response extends {
		readonly content: SSEStream<infer Frame, infer Result>;
	}
		? ClientSSEStream<Frame, Result, Rejected>
		: never;
	readonly raw: globalThis.Response;
	readonly status: Response extends { readonly status: infer Status }
		? Status
		: never;
	readonly success: true;
};

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS2883)
type TypedReply<Response extends AnyFail | AnyOk, Method> = {
	readonly content: unknown extends Response["content"]
		? unknown
		: Method extends "HEAD"
			? undefined
			: ClientContent<Response["content"]>;
	readonly raw: globalThis.Response;
	readonly status: Response["status"];
	readonly success: Response["success"];
};

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS2883)
type UnhandledErrorReply = {
	readonly content: undefined;
	readonly raw: globalThis.Response;
	readonly status: 500;
	readonly success: false;
};

const IDEMPOTENT = new Set([
	"DELETE",
	"GET",
	"HEAD",
	"OPTIONS",
	"PUT",
	"QUERY",
	"TRACE",
]);

export const isEventStream = (response: Response): boolean => {
	if (response.status !== 200) {
		return false;
	}

	// Bun drops the implicit content-type of a FormData, Blob or URLSearchParams body once body is read first
	const contentType = response.headers.get("content-type");

	return (
		contentType !== null &&
		EVENT_STREAM.test(contentType) &&
		response.body !== null
	);
};

let readStream: typeof ReadEventStream | undefined;

const reply = (
	content: unknown,
	raw: Response,
	status: number,
): AnyClientReply => ({ content, raw, status, success: status < 400 });

export const readReply = (
	response: Response,
	url: string,
	init: BunFetchRequestInit,
	transport: Transport,
	owner?: StreamOwner,
	rebuild?: Rebuild,
): MaybePromise<AnyClientReply> => {
	const { status } = response;
	const method = init.method!;

	if (method === "HEAD") {
		return reply(undefined, response, status);
	}

	if (isEventStream(response)) {
		const stream = (read: typeof ReadEventStream): AnyClientReply =>
			reply(
				read(
					response,
					init.signal ?? undefined,
					IDEMPOTENT.has(method) &&
						!(init.body instanceof ReadableStream)
						? {
								init,
								isEventStream,
								parseContent,
								rebuild,
								transport,
								url,
							}
						: undefined,
					owner,
				),
				response,
				status,
			);

		return readStream === undefined
			? import("@/ecosystem/client/sse").then((loaded) => {
					readStream = loaded.readEventStream;

					return stream(readStream);
				})
			: stream(readStream);
	}

	const content = parseContent(response);

	return content instanceof Promise
		? content.then((parsed) => reply(parsed, response, status))
		: reply(content, response, status);
};
