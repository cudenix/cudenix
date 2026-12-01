export interface RegExpSite {
	readonly flags: string | undefined;
	readonly key: string;
	readonly source: string | undefined;
}

const DECLARATION =
	/^(?:export\s+)?(?:const|let|function)\s+(?<name>[\w$]+)/gmu;
const CONSTRUCTED = /\bRegExp\(/gu;
const FLAGS = /^[dgimsuyv]*/u;
const KEYWORD_BEFORE = /\b(?:case|return|typeof)$/u;
const REGEXP_BEFORE = new Set("=(,:!&|?{};[+-*%<>~^".split(""));

// a "/" opens a RegExp only where a value can start, and strings, templates, and comments hide what looks like one
const scan = (
	source: string,
): { constructed: number[]; literals: [number, string, string][] } => {
	const literals: [number, string, string][] = [];
	const code: string[] = [];

	let i = 0;
	let last = "";

	const skipQuoted = (quote: string): void => {
		for (i++; i < source.length && source[i] !== quote; i++) {
			if (source[i] === "\\") {
				i++;
			}
		}

		i++;
	};

	const skipTemplate = (): void => {
		let depth = 0;

		for (i++; i < source.length; i++) {
			const character = source[i]!;

			if (character === "\\") {
				i++;
			} else if (depth === 0 && character === "`") {
				break;
			} else if (character === "$" && source[i + 1] === "{") {
				depth++;
				i++;
			} else if (depth > 0 && character === "}") {
				depth--;
			} else if (depth > 0 && character === "`") {
				skipTemplate();
				i--;
			}
		}

		i++;
	};

	while (i < source.length) {
		const character = source[i]!;
		const next = source[i + 1];

		if (character === "/" && next === "/") {
			i = source.indexOf("\n", i);
			i = i === -1 ? source.length : i;
		} else if (character === "/" && next === "*") {
			i = source.indexOf("*/", i + 2) + 2;
		} else if (character === '"' || character === "'") {
			skipQuoted(character);
			last = character;
		} else if (character === "`") {
			skipTemplate();
			last = character;
		} else if (
			character === "/" &&
			(last === "" ||
				REGEXP_BEFORE.has(last) ||
				KEYWORD_BEFORE.test(code.join("").trimEnd()))
		) {
			const start = i;

			let inClass = false;

			for (i++; i < source.length; i++) {
				const inner = source[i]!;

				if (inner === "\\") {
					i++;
				} else if (inner === "[") {
					inClass = true;
				} else if (inner === "]") {
					inClass = false;
				} else if (inner === "/" && !inClass) {
					break;
				}
			}

			const flags = FLAGS.exec(source.slice(i + 1))![0];

			literals.push([start, source.slice(start + 1, i), flags]);
			i += 1 + flags.length;
			last = "/";
		} else {
			if (character.trim() !== "") {
				last = character;
			}

			code.push(character);
			code.splice(0, Math.max(0, code.length - 8));
			i++;
		}
	}

	return {
		constructed: [...source.matchAll(CONSTRUCTED)]
			.map((match) => match.index)
			.filter(
				(index) =>
					!literals.some(
						([start, body]) =>
							index > start && index < start + body.length,
					),
			),
		literals,
	};
};

export const regExpSites = (file: string, source: string): RegExpSite[] => {
	const declarations = [...source.matchAll(DECLARATION)];
	const ownerOf = (index: number): string =>
		`${file}#${declarations.findLast((match) => match.index <= index)?.groups!.name ?? ""}`;
	const { constructed, literals } = scan(source);

	return [
		...literals.map(([index, body, flags]) => ({
			flags,
			key: ownerOf(index),
			source: body,
		})),
		...constructed.map((index) => ({
			flags: undefined,
			key: ownerOf(index),
			source: undefined,
		})),
	];
};
