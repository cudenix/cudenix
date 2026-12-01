import { rawExchange } from "./raw-request";
import type { ServedApp } from "./serve-app";

export interface RawResult {
	body: string;
	serverFallbackCalls: number;
	status: number;
}

const decoder = new TextDecoder();

export const rawRouters = async (
	server: ServedApp,
	request: string,
): Promise<RawResult> => {
	const callsBefore = server.fallbackCalls();
	const { body, status } = await rawExchange(server.port, request);

	return {
		body: decoder.decode(body),
		serverFallbackCalls: server.fallbackCalls() - callsBefore,
		status,
	};
};
