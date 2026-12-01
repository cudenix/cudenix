const REPEATED_SLASHES = /\/{2,}/gu;

export const joinPath = (prefix: string, path: string): string => {
	let base = prefix.replaceAll(REPEATED_SLASHES, "/");

	if (base.endsWith("/")) {
		base = base.slice(0, -1);
	}

	const tail = path.replaceAll(REPEATED_SLASHES, "/");

	if (tail === "/" || tail === "") {
		return base === "" ? "/" : base;
	}

	return `${base}${tail}`;
};
