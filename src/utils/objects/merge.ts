export const merge = (
	target: Record<string, unknown>,
	source: Record<string, unknown>,
): void => {
	const keys = Object.keys(source);

	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]!;

		target[key] = source[key];
	}
};
