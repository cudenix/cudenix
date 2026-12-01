import type { ServedApp } from "./serve-app";

export const fetchText = async (
	server: ServedApp,
	path: `/${string}`,
): Promise<string> => {
	const result = await server.fetch(path);

	return result.text();
};
