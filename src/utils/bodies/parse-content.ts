import {
	JSON_MEDIA_TYPE,
	JSON_SUFFIX_MEDIA_TYPE,
	MULTIPART_MEDIA_TYPE,
	TEXT_MEDIA_TYPE,
	URLENCODED_MEDIA_TYPE,
} from "@/utils/headers/media-types";
import type { MaybePromise } from "@/utils/types/maybe-promise";

const TEXTUAL_MEDIA_TYPE =
	/^application\/(?:xml|javascript|ecmascript)[\t ]*(?:[,;]|$)/i;
const XML_SUFFIX_MEDIA_TYPE = /^[^\t ,;]*\+xml[\t ]*(?:[,;]|$)/iu;

let UTF8: TextDecoder | undefined;

const emptyToUndefined = (text: string): string | undefined =>
	text === "" ? undefined : text;

const toSearchParams = (text: string): URLSearchParams =>
	new URLSearchParams(text);

// an untyped body in memory may be bytes: text() would replace what is not UTF-8, so only a lossless decode is text
const untyped = (bytes: Uint8Array): unknown => {
	UTF8 ??= new TextDecoder("utf-8", { fatal: true });

	let text: string;

	try {
		text = UTF8.decode(bytes);
	} catch {
		return new Blob([bytes]);
	}

	return emptyToUndefined(text);
};

export const parseContent = (response: Response): MaybePromise<unknown> => {
	const { status } = response;

	if (status === 204 || status === 205 || status === 304) {
		return undefined;
	}

	// Bun drops the implicit content-type of a FormData, Blob or URLSearchParams body once body is read first
	const contentType = response.headers.get("content-type");

	if (contentType === null || contentType === "") {
		return response.bytes().then(untyped);
	}

	if (
		JSON_MEDIA_TYPE.test(contentType) ||
		(contentType.includes("+") && JSON_SUFFIX_MEDIA_TYPE.test(contentType))
	) {
		return response.json();
	}

	if (TEXT_MEDIA_TYPE.test(contentType)) {
		return response.text().then(emptyToUndefined);
	}

	if (MULTIPART_MEDIA_TYPE.test(contentType)) {
		return response.formData();
	}

	if (URLENCODED_MEDIA_TYPE.test(contentType)) {
		return response.text().then(toSearchParams);
	}

	const code = contentType.length > 13 ? contentType.charCodeAt(13) : 0;
	const lower = code >= 65 && code <= 90 ? code + 32 : code;

	// the textual regexp can only match with "m", "a" or "c" at index 13, so other binary types skip it
	return ((lower === 97 || lower === 99 || lower === 109) &&
		TEXTUAL_MEDIA_TYPE.test(contentType)) ||
		(contentType.includes("+") && XML_SUFFIX_MEDIA_TYPE.test(contentType))
		? response.text().then(emptyToUndefined)
		: response.blob();
};
