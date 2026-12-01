import type { ServedApp } from "./serve-app";

export interface ParityResult {
	direct: RouterSide;
	native: RouterSide;
	serverFallbackCalls: number;
}

interface RouterSide {
	body: string;
	marker?: string;
	status: number;
}

const sideOf = async (response: Response): Promise<RouterSide> => {
	const marker = response.headers.get("x-route") ?? undefined;

	return {
		body: await response.text(),
		...(marker ? { marker } : {}),
		status: response.status,
	};
};

export const compareRouters = async (
	server: ServedApp,
	path: `/${string}`,
	init?: RequestInit,
): Promise<ParityResult> => {
	const callsBefore = server.fallbackCalls();
	const nativeResponse = await server.fetch(path, init);
	const serverFallbackCalls = server.fallbackCalls() - callsBefore;
	const directResponse = await server.app.fetch(
		new Request(server.url(path), init),
	);

	return {
		direct: await sideOf(directResponse),
		native: await sideOf(nativeResponse),
		serverFallbackCalls,
	};
};
