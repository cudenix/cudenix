import type { CompiledRoute } from "@/core/compile/compile";
import {
	classifyContent,
	CONTENT_BYTES,
	CONTENT_JSON,
	CONTENT_TEXT,
	copyResponse,
	unservableFile,
} from "@/core/response";
import { isPathFile } from "@/utils/files/is-path-file";
import { TEXT_PLAIN_TYPE } from "@/utils/headers/media-types";
import type { HttpMethod } from "@/utils/types/http-method";

const ignore = (): void => undefined;

export const isInMemory = (content: unknown): boolean => {
	if (content === undefined || content === null) {
		return false;
	}

	const kind = classifyContent(content);

	return kind === CONTENT_JSON || kind === CONTENT_TEXT || kind === CONTENT_BYTES;
};

export const deriveHeadRoutes = (compiled: Partial<Record<HttpMethod, CompiledRoute[]>>): void => {
	const getRoutes = compiled.GET;

	if (getRoutes === undefined) {
		return;
	}

	const headRoutes = compiled.HEAD ?? [];
	const declared = new Set<string>();

	for (let i = 0; i < headRoutes.length; i++) {
		declared.add(headRoutes[i]!.pattern);
	}

	for (let i = 0; i < getRoutes.length; i++) {
		const route = getRoutes[i]!;

		if (!declared.has(route.pattern)) {
			headRoutes.push({ ...route, synthetic: true });
		}
	}

	compiled.HEAD = headRoutes;
};

export const toHead = (response: Response, content: unknown, served: boolean): Response => {
	if (!served && isPathFile(content)) {
		const failed = unservableFile(content);

		if (failed !== undefined) {
			return failed;
		}
	}

	if (served) {
		// Bun consumes a non-empty text, bytes or stream body of a HEAD it serves, unlike a Blob or Bun.file, so a Response a route may return again goes on a copy
		return content === response ? copyResponse(response) : response;
	}

	const { headers } = response;

	// a Response built in memory names no type for a string, which Bun names once it serves it unless it is empty
	if (typeof content === "string" && content !== "" && !headers.has("content-type")) {
		headers.set("content-type", TEXT_PLAIN_TYPE);
	}

	const head = new Response(undefined, {
		headers,
		status: response.status,
		statusText: response.statusText,
	});

	// a Blob body holds nothing to release, and building the stream of a Bun.file only to cancel it costs more than the rest of the HEAD
	if (!isInMemory(content) && !(content instanceof Blob)) {
		response.body?.cancel().catch(ignore);
	}

	return head;
};
