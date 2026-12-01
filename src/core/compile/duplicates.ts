import type { CompiledRoute } from "@/core/compile/compile";
import { createPathCover } from "@/utils/paths/create-path-cover";
import { expandOptionalPath } from "@/utils/paths/expand-optional-path";
import { isStaticSegment } from "@/utils/paths/segment-kind";

export const compareRoutes = (a: CompiledRoute, b: CompiledRoute): number => {
	if (a.synthetic !== b.synthetic) {
		return a.synthetic ? 1 : -1;
	}

	const length = Math.min(a.ranks.length, b.ranks.length);

	for (let i = 0; i < length; i++) {
		const difference = a.ranks[i]! - b.ranks[i]!;

		if (difference !== 0) {
			return difference;
		}
	}

	// sort is stable, so equally specific routes keep their declaration order
	return a.ranks.length - b.ranks.length;
};

const duplicateRoute = (
	method: string,
	path: string,
	others: readonly string[],
): Error => {
	const names = others.map((other) => `"${method} ${other}"`);
	const last = names.pop()!;

	return new Error(
		names.length === 0
			? `duplicate route "${method} ${path}": ${last} already matches it`
			: `duplicate route "${method} ${path}": ${names.join(", ")} and ${last} already match it`,
	);
};

const isVariablePattern = (pattern: string): boolean =>
	pattern.includes(")?") || pattern.includes(")*");

// only a static that starts with one of the literals of a route that starts with a param, or with "", can meet it
const addLiteralKeys = (path: string, keys: Set<string>): void => {
	const parts = path.split("/");

	keys.add("");

	for (let i = 1; i < parts.length; i++) {
		const part = parts[i]!;

		if (isStaticSegment(part)) {
			keys.add(part);
		}
	}
};

const groupByFirstKey = (
	compiled: readonly CompiledRoute[],
	keys: ReadonlySet<string>,
	literals: ReadonlySet<string>,
): Map<string, number[]> => {
	const members = new Map<string, number[]>();

	for (let i = 0; i < compiled.length; i++) {
		const key = compiled[i]!.first;

		if (keys.has(key) || literals.has(key)) {
			const group = members.get(key);

			if (group === undefined) {
				members.set(key, [i]);
			} else {
				group.push(i);
			}
		}
	}

	return members;
};

const SHORT = "/";

// the second segment is a fixed place only after a required first one
const secondStatic = (path: string): string | undefined => {
	const start = path.indexOf("/", 1) + 1;

	if (start === 0) {
		return SHORT;
	}

	if (path.charCodeAt(start - 2) === 63 || path.startsWith("...", 1)) {
		return undefined;
	}

	const end = path.indexOf("/", start);
	const second = path.slice(start, end === -1 ? undefined : end);

	return isStaticSegment(second) ? second : undefined;
};

const hiddenVariant = (
	method: string,
	path: string,
	shape: string,
	others: readonly string[],
): Error => {
	const names = others.map((other) => `"${method} ${other}"`);
	const last = names.pop()!;

	return new Error(
		names.length === 0
			? `route "${method} ${path}" cannot be reached as "${shape}": ${last} matches it first`
			: `route "${method} ${path}" cannot be reached as "${shape}": ${names.join(", ")} and ${last} match it first`,
	);
};

const rejectCoveredIn = (
	method: string,
	compiled: readonly CompiledRoute[],
	group: number[],
	checked: ReadonlySet<number> | undefined,
): void => {
	const cover = createPathCover();

	// compile() sorts with the same stable comparison, so earlier here is earlier in the router
	group.sort((a, b) => compareRoutes(compiled[a]!, compiled[b]!) || a - b);

	for (let i = 0; i < group.length; i++) {
		const { path, pattern } = compiled[group[i]!]!;

		if (
			i > 0 &&
			checked?.has(group[i]!) !== false &&
			isVariablePattern(pattern)
		) {
			// a route with optionals is one route per optional run, each of them must answer some url, and all of them hidden hide the route
			const shapes = path.includes("?")
				? expandOptionalPath(path)
				: [path];

			for (let j = 0; j < shapes.length; j++) {
				const hiding = cover.cover(shapes[j]!);

				if (hiding !== undefined) {
					const covering =
						shapes.length === 1 ? hiding : cover.cover(path);

					throw covering === undefined
						? hiddenVariant(method, path, shapes[j]!, hiding)
						: duplicateRoute(method, path, covering);
				}
			}
		}

		cover.add(path);
	}
};

const rejectCovered = (
	method: string,
	compiled: readonly CompiledRoute[],
	keys: ReadonlySet<string>,
): void => {
	const literals = new Set<string>();

	for (let i = 0; i < compiled.length; i++) {
		const route = compiled[i]!;

		if (route.first === ":" && isVariablePattern(route.pattern)) {
			addLiteralKeys(route.path, literals);
		}
	}

	const members = groupByFirstKey(compiled, keys, literals);
	const paramFirst = members.get(":");

	if (paramFirst !== undefined) {
		for (const literal of literals) {
			paramFirst.push(...(members.get(literal) ?? []));
		}
	}

	for (const [key, group] of members) {
		if (group.length < 2 || !keys.has(key)) {
			continue;
		}

		const seconds = new Map<string, number[]>();
		const wild: number[] = [];
		// a route with no fixed second segment may meet any other one of its group
		const anywhere = new Set<number>();

		for (let i = 0; i < group.length; i++) {
			const index = group[i]!;
			const { path, pattern } = compiled[index]!;
			const second = secondStatic(path);

			if (second === undefined) {
				wild.push(index);
			}

			if (second === undefined || second === SHORT) {
				if (isVariablePattern(pattern)) {
					anywhere.add(index);
				}
			} else {
				const same = seconds.get(second);

				if (same === undefined) {
					seconds.set(second, [index]);
				} else {
					same.push(index);
				}
			}
		}

		if (anywhere.size > 0) {
			rejectCoveredIn(method, compiled, group, anywhere);
		}

		// a route whose second segment is a static only meets the ones with the same static there or with a param, an optional or a rest
		for (const same of seconds.values()) {
			if (same.length + wild.length > 1) {
				rejectCoveredIn(
					method,
					compiled,
					[...same, ...wild],
					new Set(same),
				);
			}
		}
	}
};

export const rejectDuplicates = (
	method: string,
	compiled: CompiledRoute[],
): void => {
	const patterns = new Map<string, number>();
	const fixedKeys: string[] = [];
	const variableKeys = new Set<string>();

	let isShared = false;

	for (let i = 0; i < compiled.length; i++) {
		const { first, path, pattern } = compiled[i]!;

		// only a fixed route, made of statics and required params, can repeat a pattern; any other one may hide behind the union of earlier ones
		if (isVariablePattern(pattern)) {
			const { size } = variableKeys;

			variableKeys.add(first);
			isShared ||= first === ":" || variableKeys.size === size;

			continue;
		}

		const other = patterns.get(pattern);

		if (other !== undefined) {
			throw duplicateRoute(method, path, [compiled[other]!.path]);
		}

		patterns.set(pattern, i);
		fixedKeys.push(first);
	}

	for (
		let i = 0;
		!isShared && variableKeys.size > 0 && i < fixedKeys.length;
		i++
	) {
		isShared = variableKeys.has(fixedKeys[i]!);
	}

	if (isShared) {
		rejectCovered(method, compiled, variableKeys);
	}
};
