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

	return (
		kind === CONTENT_JSON || kind === CONTENT_TEXT || kind === CONTENT_BYTES
	);
};

export const deriveHeadRoutes = (
	compiled: Partial<Record<HttpMethod, CompiledRoute[]>>,
): void => {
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

export const toHead = (
	response: Response,
	content: unknown,
	served: boolean,
): Response => {
	if (isPathFile(content)) {
		const failed = unservableFile(content);

		if (failed !== undefined) {
			return failed;
		}
	}

	const { headers } = response;

	// Bun drops the implicit content-type of a HEAD reply; reading headers before body keeps the ones it already knows
	if (typeof content === "string" && !headers.has("content-type")) {
		headers.set("content-type", TEXT_PLAIN_TYPE);
	}

	if (served) {
		// the Date of each HEAD goes on a copy of a Response a route may return again
		return content === response ? copyResponse(response) : response;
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
