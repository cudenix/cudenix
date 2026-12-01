const serializeValue = (value: unknown): string => {
	if (typeof value !== "object" || value === null) {
		return encodeURIComponent(String(value));
	}

	if (value instanceof Date) {
		return encodeURIComponent(value.toISOString());
	}

	const json: string | undefined = JSON.stringify(value);

	if (json !== undefined) {
		const first = json.charCodeAt(0);

		if (first === 91 || first === 123) {
			return `${json[0]}${encodeURIComponent(json.slice(1))}`;
		}
	}

	return encodeURIComponent(String(json));
};

export const serializeQuery = (
	query: Readonly<Record<string, unknown>>,
): string => {
	const keys = Object.keys(query);

	let search = "";

	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]!;
		const value = query[key];

		if (value !== undefined && value !== null) {
			search += `${search === "" ? "?" : "&"}${encodeURIComponent(key)}=${serializeValue(value)}`;
		}
	}

	return search;
};
