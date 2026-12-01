import type {
	Context,
	OwnedStagedResponse,
	StagedResponse,
} from "@/core/context";
import type { MiddlewareFn } from "@/core/middleware";
import { type AnyFail, type AnyOk, ok } from "@/core/reply";
import {
	classifyContent,
	CONTENT_BYTES,
	CONTENT_JSON,
	CONTENT_RESPONSE,
	CONTENT_STREAM,
	CONTENT_TEXT,
	type ContentKind,
} from "@/core/response";
import { TEXT_PLAIN_TYPE } from "@/utils/headers/media-types";
import { selectEncoding } from "@/utils/headers/select-encoding";
import type { StagedHeadersInstance } from "@/utils/headers/staged-headers";

export interface CompressOptions {
	encodings?: readonly [CompressEncoding, ...CompressEncoding[]] | undefined;
	threshold?: number | undefined;
}

type CompressEncoding = "br" | "gzip" | "zstd";

type InMemoryBody = string | Uint8Array<ArrayBuffer>;

// RFC 9110 keeps "/" out of a type and its subtype, so a type with several can be split only once
const COMPRESSIBLE_REGEXP =
	/^\s*(?:text\/(?!event-stream(?:[;\s]|$))[^;\s]+|application\/(?:json|javascript|xml(?:-dtd)?|ecmascript|dart|vnd\.dart|x-(?:javascript|httpd-php|ns-proxy-autoconfig|sh|www-form-urlencoded|yaml|ndjson)|yaml|toml|jsonl)|x-shader\/x-(?:fragment|vertex)|[^;\s/]+\/[^;\s/]+\+(?:json|text|xml|yaml))(?:[;\s]|$)/i;

const FILE_TYPE_REGEXP =
	/^\s*(?:application\/(?:wasm|msgpack|tar|rtf|postscript|x-(?:msgpack|tar|virtualbox-(?:hdd|ova|ovf|vbox|vdi|vhd|vmdk))|vnd\.(?:msgpack|ms-(?:fontobject|opentype)))|font\/(?:otf|ttf)|image\/(?:bmp|x-(?:icon|ms-bmp)|vnd\.(?:microsoft\.icon|adobe\.photoshop|ms-dds))|message\/rfc822|model\/gltf-binary|[^;\s/]+\/[^;\s/]+\+msgpack)(?:[;\s]|$)/i;

const NO_TRANSFORM_REGEXP = /(?:^|,)\s*no-transform\s*(?:,|$)/i;

const VARY_REGEXP = /(?:^|,)\s*(?:accept-encoding|\*)\s*(?:,|$)/i;

const JSON_TYPE = "application/json;charset=utf-8";

const JSON_HEADERS = new Headers({ "content-type": JSON_TYPE });

const JSON_INIT = { headers: JSON_HEADERS };

const JSON_VARY_HEADERS = new Headers({
	"content-type": JSON_TYPE,
	vary: "Accept-Encoding",
});

const JSON_VARY_INIT = { headers: JSON_VARY_HEADERS };

const FORM_TYPE = "application/x-www-form-urlencoded;charset=UTF-8";

const DEFAULT_ENCODINGS: NonNullable<CompressOptions["encodings"]> = [
	"zstd",
	"br",
	"gzip",
];

type CompressBrotli = (body: InMemoryBody) => Uint8Array<ArrayBuffer>;

// node:zlib would cost every import of the plugin 1.5 ms, so the first brotli body loads it
let compressBrotli: CompressBrotli | undefined;

const ZSTD_OPTIONS = { level: 1 };

const BROTLI_OPTIONS = { level: 2 };

const GZIP_LIBDEFLATE_FROM = 32_768;

const LIBDEFLATE_OPTIONS = { level: 5, library: "libdeflate" } as const;

const loadBrotli = (): CompressBrotli => {
	const { brotliCompressSync, constants } =
		process.getBuiltinModule("node:zlib");
	const options = {
		params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_OPTIONS.level },
	};

	return (body) => brotliCompressSync(body, options);
};

const implicitType = (
	kind: ContentKind,
	inner: unknown,
): string | undefined => {
	if (kind === CONTENT_JSON) {
		return JSON_TYPE;
	}

	if (kind === CONTENT_TEXT) {
		return TEXT_PLAIN_TYPE;
	}

	if (kind === CONTENT_BYTES) {
		return inner instanceof URLSearchParams ? FORM_TYPE : undefined;
	}

	const { type } = inner as Blob;

	return COMPRESSIBLE_REGEXP.test(type) || FILE_TYPE_REGEXP.test(type)
		? type
		: undefined;
};

const serialize = (
	kind: ContentKind,
	inner: unknown,
): InMemoryBody | undefined => {
	if (kind === CONTENT_JSON) {
		try {
			return JSON.stringify(inner);
		} catch {
			// the core serializes again outside the chain, as it does without the plugin
			return undefined;
		}
	}

	if (kind === CONTENT_TEXT) {
		return inner as string;
	}

	return inner instanceof URLSearchParams
		? String(inner)
		: (inner as Uint8Array<ArrayBuffer>);
};

const isBelow = (body: InMemoryBody, threshold: number): boolean => {
	if (typeof body !== "string") {
		return body.byteLength < threshold;
	}

	// a UTF-16 code unit takes one to three UTF-8 bytes
	return (
		body.length * 3 < threshold ||
		(body.length < threshold && Buffer.byteLength(body) < threshold)
	);
};

const compressBytes = (
	encoding: CompressEncoding,
	body: InMemoryBody,
): Uint8Array<ArrayBuffer> => {
	if (encoding === "zstd") {
		return Bun.zstdCompressSync(
			body,
			ZSTD_OPTIONS,
		) as Uint8Array<ArrayBuffer>;
	}

	if (encoding === "gzip") {
		// libdeflate at level 5 beats zlib's default in time and size from about 32 KiB, and loses below
		return body.length < GZIP_LIBDEFLATE_FROM
			? Bun.gzipSync(body)
			: Bun.gzipSync(body, LIBDEFLATE_OPTIONS);
	}

	compressBrotli ??= loadBrotli();

	return compressBrotli(body);
};

const compressStream = (
	encoding: CompressEncoding,
	body: ReadableStream,
): ReadableStream => {
	if (encoding === "zstd") {
		return body.pipeThrough(new CompressionStream("zstd", ZSTD_OPTIONS));
	}

	return body.pipeThrough(
		encoding === "gzip"
			? new CompressionStream("gzip")
			: new CompressionStream("brotli", BROTLI_OPTIONS),
	);
};

const jsonInit = (status: number, vary: boolean): ResponseInit => {
	if (status === 200) {
		return vary ? JSON_VARY_INIT : JSON_INIT;
	}

	return { headers: vary ? JSON_VARY_HEADERS : JSON_HEADERS, status };
};

const addVary = (staged: StagedResponse): void => {
	const vary = staged.stagedHeaders?.get("vary");

	if (typeof vary !== "string" || !VARY_REGEXP.test(vary)) {
		staged.headers.append("vary", "Accept-Encoding");
	}
};

const keepsIdentity = (
	headers: StagedHeadersInstance,
	type: null | string,
	json: boolean,
	threshold: number,
): boolean => {
	const cacheControl = headers.get("cache-control");
	const length = headers.get("content-length");

	return (
		(type !== null &&
			!COMPRESSIBLE_REGEXP.test(type) &&
			(json || !FILE_TYPE_REGEXP.test(type))) ||
		headers.has("content-encoding") ||
		headers.has("content-range") ||
		(cacheControl !== null && NO_TRANSFORM_REGEXP.test(cacheControl)) ||
		(length !== null && Number.parseInt(length, 10) < threshold)
	);
};

const markEncoded = (
	headers: StagedHeadersInstance,
	encoded: boolean,
): void => {
	const vary = headers.get("vary");

	if (vary === null || !VARY_REGEXP.test(vary)) {
		headers.append("vary", "Accept-Encoding");
	}

	if (!encoded) {
		return;
	}

	const etag = headers.get("etag");

	if (etag !== null && etag.charCodeAt(0) === 34) {
		headers.set("etag", `W/${etag}`);
	}
};

const encode = (
	context: Context,
	encoding: CompressEncoding | undefined,
	threshold: number,
): void => {
	const content = context.response.content as
		| AnyFail
		| AnyOk
		| ReadableStream
		| undefined;

	if (content === undefined || content instanceof ReadableStream) {
		return;
	}

	const status = content.status as number;
	const staged = context.response as OwnedStagedResponse;
	const { stagedHeaders } = staged;

	if (status === 304) {
		// a 304 carries the ETag and Vary its 200 would have carried, judged by the staged headers alone
		if (
			stagedHeaders !== undefined &&
			!keepsIdentity(
				stagedHeaders,
				stagedHeaders.get("content-type"),
				false,
				threshold,
			)
		) {
			markEncoded(stagedHeaders, encoding !== undefined);
		}

		return;
	}

	const inner: unknown = content.content;

	if (inner === null || inner === undefined) {
		return;
	}

	const kind = classifyContent(inner);

	// CompressionStream has no flush, so a live body would reach the client only when it ends
	if (
		kind === CONTENT_RESPONSE ||
		(kind === CONTENT_STREAM && !(inner instanceof Blob))
	) {
		return;
	}

	if (status === 204 || status === 205 || status === 206) {
		return;
	}

	let type: null | string | undefined;

	if (stagedHeaders !== undefined) {
		type = stagedHeaders.get("content-type");

		if (
			keepsIdentity(stagedHeaders, type, kind === CONTENT_JSON, threshold)
		) {
			return;
		}
	}

	type ??= implicitType(kind, inner);

	if (type === undefined) {
		return;
	}

	let encoded: ReadableStream | Uint8Array<ArrayBuffer>;

	if (kind === CONTENT_STREAM) {
		const { size } = inner as Blob;

		// a Bun.file whose path is missing reads as empty and throws ENOENT once its body is opened
		if (size === 0 || size < threshold) {
			return;
		}

		// Bun answers Range itself for a file body, which an encoded stream would lose
		if (
			encoding === undefined ||
			context.request.raw.headers.has("range")
		) {
			addVary(staged);

			return;
		}

		// Bun completes a Blob type (charset, text/javascript) only when it wraps the Blob in a Response
		const file = new Response(inner as Blob);

		type = file.headers.get("content-type") ?? type;
		encoded = compressStream(encoding, file.body!);
	} else {
		const body = serialize(kind, inner);

		if (body === undefined) {
			return;
		}

		const below = isBelow(body, threshold);

		if (below || encoding === undefined) {
			const vary = !below;

			if (
				vary &&
				(stagedHeaders !== undefined || kind !== CONTENT_JSON)
			) {
				addVary(staged);
			}

			if (kind === CONTENT_JSON) {
				// hands the core the measured JSON so it is not serialized twice
				staged.owned = new Response(
					body,
					jsonInit(status, vary && stagedHeaders === undefined),
				);
				staged.content = ok(staged.owned);
			}

			return;
		}

		encoded = compressBytes(encoding, body);
	}

	const headers: Record<string, string> = {
		"content-encoding": encoding,
		"content-type": type,
	};

	// outer links keep reading and editing the staged headers, so the Response carries only the coding
	if (stagedHeaders === undefined) {
		headers.vary = "Accept-Encoding";
	} else {
		markEncoded(stagedHeaders, true);
		stagedHeaders.delete("content-length");
	}

	staged.owned = new Response(encoded, { headers, status });
	staged.content = ok(staged.owned);
};

export const compress = ({
	encodings = DEFAULT_ENCODINGS,
	threshold = 1024,
}: CompressOptions = {}): MiddlewareFn => {
	if (encodings.length === 0) {
		throw new TypeError(
			"compress: encodings must name at least one coding",
		);
	}

	let lastHeader: string | undefined;
	let lastEncoding: CompressEncoding | undefined;

	return (context, next) => {
		const header = context.request.raw.headers.get("accept-encoding");

		let encoding: CompressEncoding | undefined;

		if (header !== null) {
			if (header !== lastHeader) {
				lastHeader = header;
				lastEncoding = selectEncoding(header, encodings);
			}

			encoding = lastEncoding;
		}

		const returned = next();

		if (returned instanceof Promise) {
			return returned.then((done) => {
				encode(context, encoding, threshold);

				return done;
			});
		}

		encode(context, encoding, threshold);

		return returned;
	};
};
