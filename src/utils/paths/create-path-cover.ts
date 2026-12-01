interface CoverEntry {
	automaton: PathAutomaton | undefined;
	readonly isOpen: boolean;
	readonly path: string;
	readonly prefix: Run;
	readonly suffix: Run;
}

interface PathAutomaton {
	readonly kinds: readonly number[];
	readonly literals: readonly string[];
	readonly skips: readonly number[];
	readonly slash: boolean;
}

interface PathCover {
	add: (this: void, path: string) => void;
	cover: (this: void, path: string) => string[] | undefined;
}

type Run = readonly (string | undefined)[];

type States = readonly number[];

const STATIC = 0;
const PARAM = 1;
const REST = 2;
const ROOT_TAIL = 3;
const INNER_TAIL = 4;

const BEFORE = 0;
const INSIDE = 1;
const AFTER_EMPTY = 2;
const PHASES = 3;

const SLASH_PENDING = -1;
const SLASH_DONE = -2;

const EMPTY = "";
// a segment never holds a slash, so it stands for every segment that no route names
const OTHER = "/";

const parsePath = (path: string): PathAutomaton => {
	const parts = path.split("/");
	const count = parts.length - 1;
	const kinds: number[] = [];
	const literals: string[] = [];
	const skips: number[] = [];

	let runStart = -1;

	for (let i = 0; i < count; i++) {
		const part = parts[i + 1]!;
		const isOptional = part.endsWith("?");

		if (part.startsWith("...")) {
			kinds.push(
				!isOptional || i !== count - 1
					? REST
					: i === 0
						? ROOT_TAIL
						: INNER_TAIL,
			);
		} else {
			kinds.push(part.startsWith(":") ? PARAM : STATIC);
		}

		literals.push(part);
		skips.push(-1);

		if (isOptional) {
			runStart = runStart === -1 ? i : runStart;
		} else {
			for (let j = runStart; j !== -1 && j < i; j++) {
				skips[j] = i;
			}

			runStart = -1;
		}
	}

	for (let j = runStart; j !== -1 && j < count; j++) {
		skips[j] = count;
	}

	return { kinds, literals, skips, slash: runStart === 0 };
};

const isFixedSegment = (part: string): boolean =>
	!part.endsWith("?") && !part.startsWith("...");

const runLiteral = (part: string): string | undefined =>
	part.charCodeAt(0) === 58 ? undefined : part;

// the required statics and params at either end take one segment each, so every url has them at the same place
const entryOf = (path: string): CoverEntry => {
	const parts = path.split("/");
	const prefix: (string | undefined)[] = [];
	const suffix: (string | undefined)[] = [];

	let start = 1;
	let end = parts.length - 1;

	while (start < parts.length && isFixedSegment(parts[start]!)) {
		prefix.push(runLiteral(parts[start++]!));
	}

	while (end >= start && isFixedSegment(parts[end]!)) {
		suffix.push(runLiteral(parts[end--]!));
	}

	return {
		automaton: undefined,
		isOpen: start < parts.length,
		path,
		prefix,
		suffix: start < parts.length ? suffix : prefix.toReversed(),
	};
};

const automatonOf = (entry: CoverEntry): PathAutomaton =>
	(entry.automaton ??= parsePath(entry.path));

const isRunCompatible = (a: Run, b: Run): boolean => {
	const length = Math.min(a.length, b.length);

	for (let i = 0; i < length; i++) {
		if (a[i] !== undefined && b[i] !== undefined && a[i] !== b[i]) {
			return false;
		}
	}

	return true;
};

const close = (automaton: PathAutomaton, states: number[]): number[] => {
	const { kinds, skips } = automaton;
	const closed = new Set(states);

	for (let k = 0; k < states.length; k++) {
		const state = states[k]!;

		if (state < 0) {
			continue;
		}

		const index = Math.floor(state / PHASES);
		const phase = state % PHASES;

		let next = -1;

		if (phase === BEFORE && index < kinds.length && skips[index] !== -1) {
			next = skips[index]! * PHASES;
		} else if (phase === INSIDE) {
			next = (index + 1) * PHASES;
		}

		if (next !== -1 && !closed.has(next)) {
			closed.add(next);
			states.push(next);
		}
	}

	return [...closed].toSorted((a, b) => a - b);
};

const start = (automaton: PathAutomaton): number[] =>
	close(automaton, automaton.slash ? [SLASH_PENDING, 0] : [0]);

const step = (
	automaton: PathAutomaton,
	states: States,
	symbol: string,
): number[] => {
	const { kinds, literals } = automaton;
	const isEmpty = symbol === EMPTY;
	const next: number[] = [];

	for (let k = 0; k < states.length; k++) {
		const state = states[k]!;

		if (state < 0) {
			if (state === SLASH_PENDING && isEmpty) {
				next.push(SLASH_DONE);
			}

			continue;
		}

		const index = Math.floor(state / PHASES);
		const phase = state % PHASES;
		const kind = kinds[index];

		if (phase === AFTER_EMPTY || (phase === INSIDE && kind !== REST)) {
			next.push(index * PHASES + INSIDE);
		} else if (phase === INSIDE) {
			if (!isEmpty) {
				next.push(state);
			}
		} else if (kind === STATIC) {
			if (symbol === literals[index]) {
				next.push((index + 1) * PHASES);
			}
		} else if (kind === PARAM) {
			if (!isEmpty) {
				next.push((index + 1) * PHASES);
			}
		} else if (kind === INNER_TAIL || (kind !== undefined && !isEmpty)) {
			next.push(index * PHASES + INSIDE);
		} else if (kind === ROOT_TAIL) {
			next.push(index * PHASES + AFTER_EMPTY);
		}
	}

	return next.length === 0 ? next : close(automaton, next);
};

const accepts = (automaton: PathAutomaton, states: States): boolean =>
	states.includes(automaton.kinds.length * PHASES) ||
	states.includes(SLASH_DONE);

const alphabetOf = (automata: readonly PathAutomaton[]): string[] => {
	const symbols = new Set([EMPTY, OTHER]);

	for (let i = 0; i < automata.length; i++) {
		const { kinds, literals } = automata[i]!;

		for (let j = 0; j < kinds.length; j++) {
			if (kinds[j] === STATIC) {
				symbols.add(literals[j]!);
			}
		}
	}

	return [...symbols];
};

// a breadth-first walk over the words of path that stops at the first one whose acceptance by others is wanted
const hasWord = (
	path: PathAutomaton,
	others: readonly PathAutomaton[],
	isAcceptedByOthers: boolean,
): boolean => {
	const alphabet = alphabetOf([path, ...others]);
	const first = [start(path), ...others.map((other) => start(other))];
	const queue: States[][] = [first];
	const visited = new Set([first.join("|")]);

	for (let q = 0; q < queue.length; q++) {
		const current = queue[q]!;

		for (let s = 0; s < alphabet.length; s++) {
			const symbol = alphabet[s]!;
			const pathStates = step(path, current[0]!, symbol);

			if (pathStates.length === 0) {
				continue;
			}

			const next = [pathStates];

			let isAccepted = false;

			for (let o = 0; o < others.length; o++) {
				const states = step(others[o]!, current[o + 1]!, symbol);

				isAccepted ||= accepts(others[o]!, states);
				next.push(states);
			}

			if (
				accepts(path, pathStates) &&
				isAccepted === isAcceptedByOthers
			) {
				return true;
			}

			const key = next.join("|");

			if (!visited.has(key)) {
				visited.add(key);
				queue.push(next);
			}
		}
	}

	return false;
};

interface RunIndex {
	readonly open: number[][];
	readonly params: number[][];
	readonly statics: Map<string, number[]>;
}

const createRunIndex = (): RunIndex => ({
	open: [],
	params: [],
	statics: new Map(),
});

const indexRun = (
	index: RunIndex,
	run: Run,
	isOpen: boolean,
	id: number,
): void => {
	for (let k = 0; k < run.length; k++) {
		if (run[k] === undefined) {
			(index.params[k] ??= []).push(id);
		} else {
			const key = `${k}/${run[k]!}`;
			const same = index.statics.get(key);

			if (same === undefined) {
				index.statics.set(key, [id]);
			} else {
				same.push(id);
			}
		}
	}

	if (isOpen) {
		(index.open[run.length] ??= []).push(id);
	}
};

interface Pick {
	count: number;
	index: RunIndex | undefined;
	key: string;
	position: number;
}

// a route meets the static at k of a run only with the same static, a param, or an optional or rest before it
const pickInRun = (index: RunIndex, run: Run, pick: Pick): void => {
	let open = 0;

	for (
		let k = 0;
		k < run.length && (pick.index === undefined || pick.count > 0);
		k++
	) {
		open += index.open[k]?.length ?? 0;

		if (run[k] === undefined) {
			continue;
		}

		const key = `${k}/${run[k]!}`;
		const count =
			(index.statics.get(key)?.length ?? 0) +
			(index.params[k]?.length ?? 0) +
			open;

		if (pick.index === undefined || count < pick.count) {
			pick.count = count;
			pick.index = index;
			pick.key = key;
			pick.position = k;
		}
	}
};

const candidatesOf = ({ index, key, position }: Pick): number[] => {
	const candidates = [
		...(index!.statics.get(key) ?? []),
		...(index!.params[position] ?? []),
	];

	for (let length = 0; length <= position; length++) {
		candidates.push(...(index!.open[length] ?? []));
	}

	return candidates.toSorted((a, b) => a - b);
};

const acceptsWord = (
	automaton: PathAutomaton,
	word: readonly string[],
): boolean => {
	let states: States = start(automaton);

	for (let i = 0; i < word.length && states.length > 0; i++) {
		states = step(automaton, states, word[i]!);
	}

	return accepts(automaton, states);
};

const witnessOf = (path: string, isFull: boolean): string[] => {
	const parts = path.split("/");
	const word: string[] = [];

	for (let i = 1; i < parts.length; i++) {
		const part = parts[i]!;
		const isOptional = part.endsWith("?");

		if (isOptional && !isFull) {
			continue;
		}

		word.push(
			isOptional || part.charCodeAt(0) === 58 || part.startsWith("...")
				? OTHER
				: part,
		);
	}

	return word;
};

const escapes = (
	entry: CoverEntry,
	others: readonly CoverEntry[],
	witness: readonly string[],
): boolean => {
	if (witness.length === 0 || !acceptsWord(automatonOf(entry), witness)) {
		return false;
	}

	for (let i = 0; i < others.length; i++) {
		if (acceptsWord(automatonOf(others[i]!), witness)) {
			return false;
		}
	}

	return true;
};

export const createPathCover = (): PathCover => {
	const entries: CoverEntry[] = [];
	const prefixes = createRunIndex();
	const suffixes = createRunIndex();

	return {
		add: (path) => {
			const entry = entryOf(path);
			const id = entries.push(entry) - 1;

			indexRun(prefixes, entry.prefix, entry.isOpen, id);
			indexRun(suffixes, entry.suffix, entry.isOpen, id);
		},
		cover: (path) => {
			const entry = entryOf(path);
			const pick: Pick = {
				count: 0,
				index: undefined,
				key: "",
				position: 0,
			};

			pickInRun(prefixes, entry.prefix, pick);
			pickInRun(suffixes, entry.suffix, pick);

			// a static that no added route can meet leaves no candidate
			if (pick.index !== undefined && pick.count === 0) {
				return undefined;
			}

			const candidates =
				pick.index === undefined
					? entries.map((_, id) => id)
					: candidatesOf(pick);
			const compatible: CoverEntry[] = [];

			for (let i = 0; i < candidates.length; i++) {
				const other = entries[candidates[i]!]!;

				if (
					isRunCompatible(entry.prefix, other.prefix) &&
					isRunCompatible(entry.suffix, other.suffix)
				) {
					compatible.push(other);
				}
			}

			// no route can meet it, so neither a witness nor an automaton is built
			if (
				compatible.length === 0 ||
				escapes(entry, compatible, witnessOf(path, false)) ||
				(path.includes("?") &&
					escapes(entry, compatible, witnessOf(path, true)))
			) {
				return undefined;
			}

			const covering: CoverEntry[] = [];

			for (let i = 0; i < compatible.length; i++) {
				const other = compatible[i]!;

				if (hasWord(automatonOf(entry), [automatonOf(other)], true)) {
					covering.push(other);
				}
			}

			const automaton = automatonOf(entry);
			const automata = covering.map((other) => automatonOf(other));

			if (automata.length === 0 || hasWord(automaton, automata, false)) {
				return undefined;
			}

			for (
				let i = automata.length - 1;
				i >= 0 && automata.length > 1;
				i--
			) {
				if (!hasWord(automaton, automata.toSpliced(i, 1), false)) {
					automata.splice(i, 1);
					covering.splice(i, 1);
				}
			}

			return covering.map((other) => other.path);
		},
	};
};
