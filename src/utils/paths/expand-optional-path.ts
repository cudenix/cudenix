const isTrailingRest = (parts: readonly string[], index: number): boolean =>
	index === parts.length - 1 && parts[index]!.startsWith("...");

export const expandOptionalPath = (path: string): string[] => {
	const parts = path.split("/");

	let variants: string[][] = [[]];

	for (let i = 0; i < parts.length;) {
		const part = parts[i]!;

		if (!part.endsWith("?") || isTrailingRest(parts, i)) {
			for (let j = 0; j < variants.length; j++) {
				variants[j]!.push(part);
			}

			i++;

			continue;
		}

		let end = i;

		while (
			end < parts.length &&
			parts[end]!.endsWith("?") &&
			!isTrailingRest(parts, end)
		) {
			end++;
		}

		// a run of optionals nests, so each one is there only after the ones before it
		const choices: string[][] = [[]];
		const kept: string[] = [];

		for (let j = i; j < end; j++) {
			kept.push(parts[j]!.slice(0, -1));
			choices.push([...kept]);
		}

		const tail = end < parts.length && isTrailingRest(parts, end);
		const expanded: string[][] = [];

		for (let j = 0; j < variants.length; j++) {
			for (let k = 0; k < choices.length; k++) {
				expanded.push(
					tail && k === choices.length - 1
						? [...variants[j]!, ...choices[k]!, parts[end]!]
						: [...variants[j]!, ...choices[k]!],
				);
			}
		}

		variants = expanded;
		i = tail ? end + 1 : end;
	}

	return variants.map((variant) =>
		variant.length === 1 ? "/" : variant.join("/"),
	);
};
