import { readFormData } from "@/utils/bodies/read-form-data";
import {
	JSON_MEDIA_TYPE,
	JSON_SUFFIX_MEDIA_TYPE,
	MULTIPART_MEDIA_TYPE,
	TEXT_MEDIA_TYPE,
	URLENCODED_MEDIA_TYPE,
} from "@/utils/headers/media-types";
import { parseUrlencoded } from "@/utils/urls/parse-urlencoded";

const BINARY_MEDIA_TYPE = /^application\/octet-stream[\t ]*(?:[,;]|$)/i;

const nonEmpty = (buffer: ArrayBuffer): ArrayBuffer | undefined =>
	buffer.byteLength === 0 ? undefined : buffer;

const parseUrlencodedBody = (text: string): Record<string, unknown> =>
	parseUrlencoded(text, 0, text.length, false);

const parseMediaType = (
	request: Request,
	contentType: string,
): Promise<unknown> => {
	const code = contentType.charCodeAt(12);

	// the known media types differ at index 12, so one char picks the only pattern left to test
	switch (code >= 65 && code <= 90 ? code + 32 : code) {
		case 106: {
			if (JSON_MEDIA_TYPE.test(contentType)) {
				return request.json();
			}

			break;
		}
		case 111: {
			if (
				((contentType.length === 24 ||
					contentType.charCodeAt(24) === 59) &&
					contentType.startsWith("application/octet-stream")) ||
				BINARY_MEDIA_TYPE.test(contentType)
			) {
				return request.arrayBuffer();
			}

			break;
		}
		case 114: {
			if (
				(contentType.charCodeAt(19) === 59 &&
					contentType.startsWith("multipart/form-data")) ||
				MULTIPART_MEDIA_TYPE.test(contentType)
			) {
				return request.formData().then(readFormData);
			}

			break;
		}
		case 120: {
			if (
				((contentType.length === 33 ||
					contentType.charCodeAt(33) === 59) &&
					contentType.startsWith(
						"application/x-www-form-urlencoded",
					)) ||
				URLENCODED_MEDIA_TYPE.test(contentType)
			) {
				return request.text().then(parseUrlencodedBody);
			}

			break;
		}
		default:
	}

	return contentType.includes("+") && JSON_SUFFIX_MEDIA_TYPE.test(contentType)
		? request.json()
		: request.arrayBuffer();
};

export const parseBody = (request: Request): Promise<unknown> => {
	const contentType = request.headers.get("content-type");

	if (contentType === null || contentType === "") {
		return request.arrayBuffer().then(nonEmpty);
	}

	const first = contentType.charCodeAt(0);

	if ((first === 116 || first === 84) && TEXT_MEDIA_TYPE.test(contentType)) {
		return request.text();
	}

	if (
		(contentType.length === 16 || contentType.charCodeAt(16) === 59) &&
		contentType.startsWith("application/json")
	) {
		return request.json();
	}

	return parseMediaType(request, contentType);
};
