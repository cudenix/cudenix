const isList = (name: string): boolean => {
	const last = name.length - 1;

	return (
		last > 1 &&
		name.charCodeAt(last) === 93 &&
		name.charCodeAt(last - 1) === 91
	);
};

const toList = (value: unknown): unknown[] =>
	Array.isArray(value) ? value : [value];

const foldLists = (
	json: Readonly<Record<string, unknown>>,
	names: readonly string[],
): Record<string, unknown> => {
	const fields = Object.create(null) as Record<string, unknown>;

	for (let i = 0; i < names.length; i++) {
		const name = names[i]!;
		const list = isList(name);
		const key = list ? name.slice(0, -2) : name;
		const value = list ? toList(json[name]) : json[name];
		const current = fields[key];

		fields[key] =
			current === undefined
				? value
				: [...toList(current), ...toList(value)];
	}

	return fields;
};

export const readFormData = (form: object): Record<string, unknown> => {
	const json = (form as { toJSON: () => Record<string, unknown> }).toJSON();
	const names = Object.keys(json);

	for (let i = 0; i < names.length; i++) {
		if (isList(names[i]!)) {
			return foldLists(json, names);
		}
	}

	// oxlint-disable-next-line unicorn/no-null -- a null prototype keeps field names such as constructor from resolving to Object.prototype
	return Object.setPrototypeOf(json, null) as Record<string, unknown>;
};
