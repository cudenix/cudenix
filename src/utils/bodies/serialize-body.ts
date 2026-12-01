import { TEXT_PLAIN_TYPE } from "@/utils/headers/media-types";

const isBlobField = (value: unknown): boolean => {
	if (value instanceof Blob) {
		return true;
	}

	if (!Array.isArray(value)) {
		return false;
	}

	for (let i = 0; i < value.length; i++) {
		if (value[i] instanceof Blob) {
			return true;
		}
	}

	return false;
};

const appendField = (form: FormData, name: string, value: unknown): void => {
	if (typeof value !== "string" && !(value instanceof Blob)) {
		throw new TypeError(
			`multipart field "${name}" must be a string, a Blob or an array of them`,
		);
	}

	form.append(name, value);
};

const toFormData = (
	body: Readonly<Record<string, unknown>>,
	keys: readonly string[],
): FormData => {
	const form = new FormData();

	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]!;
		const value = body[key];

		if (key.endsWith("[]")) {
			throw new TypeError(
				`multipart field "${key}" cannot end with "[]"; it marks an array`,
			);
		}

		if (!Array.isArray(value)) {
			if (value !== undefined) {
				appendField(form, key, value);
			}

			continue;
		}

		if (value.length === 0) {
			throw new TypeError(
				`multipart field "${key}" cannot be an empty array; leave it undefined`,
			);
		}

		const name = `${key}[]`;

		for (let j = 0; j < value.length; j++) {
			appendField(form, name, value[j]);
		}
	}

	return form;
};

export const serializeBody = (
	body: unknown,
	headers: Headers,
): Bun.BodyInit | undefined => {
	if (body === undefined) {
		return undefined;
	}

	if (typeof body === "string") {
		if (!headers.has("content-type")) {
			headers.set("content-type", TEXT_PLAIN_TYPE);
		}

		return body;
	}

	if (body instanceof FormData) {
		headers.delete("content-type");

		return body;
	}

	if (
		body instanceof Blob ||
		body instanceof URLSearchParams ||
		body instanceof ArrayBuffer ||
		ArrayBuffer.isView(body) ||
		body instanceof ReadableStream
	) {
		return body as Bun.BodyInit;
	}

	if (typeof body === "object" && body !== null && !Array.isArray(body)) {
		const keys = Object.keys(body);

		for (let i = 0; i < keys.length; i++) {
			if (isBlobField((body as Record<string, unknown>)[keys[i]!])) {
				headers.delete("content-type");

				return toFormData(body as Record<string, unknown>, keys);
			}
		}
	}

	if (!headers.has("content-type")) {
		headers.set("content-type", "application/json");
	}

	return JSON.stringify(body);
};
