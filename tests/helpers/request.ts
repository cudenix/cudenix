export const request = (path: string, init?: RequestInit): Request =>
	new Request(`http://localhost${path}`, init);
