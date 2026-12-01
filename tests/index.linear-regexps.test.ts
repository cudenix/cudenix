import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import {
	CLIENT_REGEXPS,
	type ClientRegExp,
	DEVELOPER_REGEXPS,
	literalTarget,
	type Target,
} from "./helpers/linear-regexps";
import { regExpSites } from "./helpers/regexp-sites";

// 16x more input costs a linear shape 16x and a quadratic one 256x, so a 64x bound stays far from both even on a loaded machine
const PUMPS = 1024;
const GROWTH = 16;
const MAX_RATIO = 64;
// below this a run is too short for its ratio to mean anything, and far too short to be quadratic at this size
const FLOOR_MS = 1;
const REPEATS = 3;
// a suspect is measured again after a full collection, and only one that grows too fast every time is reported
const RECHECKS = 3;
const RECHECK_REPEATS = 7;

const GENERIC_PUMPS = [
	" ",
	"\t",
	"a",
	"/",
	",",
	";",
	".",
	"%",
	"+",
	"-",
	"=",
	"0",
	"\\",
	":",
	"*",
	"é",
	"a/",
	"a+",
	"a,",
	", ",
	"a;",
	"a ",
	" a",
	"\t,",
];

const PREFIXES = ["", "a"];

const SUFFIXES = ["", "\0", "\n"];

const fastest = (target: Target, input: string, repeats: number): number => {
	let best = Number.POSITIVE_INFINITY;

	for (let i = 0; i < repeats; i++) {
		const started = Bun.nanoseconds();

		target(input);

		best = Math.min(best, (Bun.nanoseconds() - started) / 1e6);
	}

	return best;
};

const measure = (
	target: Target,
	small: string,
	large: string,
	repeats: number,
): [smallMs: number, largeMs: number] => {
	target(small);
	target(large);

	return [fastest(target, small, repeats), fastest(target, large, repeats)];
};

const isTooFast = ([smallMs, largeMs]: [number, number]): boolean =>
	largeMs > MAX_RATIO * smallMs + FLOOR_MS;

const growsTooFast = (
	target: Target,
	small: string,
	large: string,
): [number, number] | undefined => {
	let times = measure(target, small, large, REPEATS);

	for (let i = 0; i < RECHECKS && isTooFast(times); i++) {
		Bun.gc(true);

		times = measure(target, small, large, RECHECK_REPEATS);
	}

	return isTooFast(times) ? times : undefined;
};

// the first shape that grows too fast is enough, so a quadratic RegExp fails in seconds rather than minutes
const firstOffender = (
	targets: readonly Target[],
	prefixes: Iterable<string>,
	pumps: readonly string[],
): string | undefined => {
	for (const target of targets) {
		for (const prefix of prefixes) {
			for (const pump of pumps) {
				for (const suffix of SUFFIXES) {
					const times = growsTooFast(
						target,
						`${prefix}${pump.repeat(PUMPS)}${suffix}`,
						`${prefix}${pump.repeat(PUMPS * GROWTH)}${suffix}`,
					);

					if (times !== undefined) {
						return `${JSON.stringify(prefix)} + ${JSON.stringify(pump)} x n + ${JSON.stringify(suffix)}: ${times[0].toFixed(3)} ms -> ${times[1].toFixed(3)} ms`;
					}
				}
			}
		}
	}

	return undefined;
};

// a developer RegExp written as a literal is checked too, so none turns quadratic before it starts to see client data
const developerLiterals = Object.keys(DEVELOPER_REGEXPS).filter((key) => {
	const file = key.slice(0, key.indexOf("#"));

	return regExpSites(
		file,
		readFileSync(`${import.meta.dir}/../${file}`, "utf8"),
	).some((site) => site.key === key && site.source !== undefined);
});

const checked: [string, ClientRegExp][] = [
	...Object.entries(CLIENT_REGEXPS),
	...developerLiterals.map((key): [string, ClientRegExp] => [key, {}]),
];

describe("linear RegExps", () => {
	for (const [key, entry] of checked) {
		it(`should keep ${key} linear on runs of each char its quantifiers repeat`, async () => {
			const targets = entry.targets?.() ?? [await literalTarget(key)];
			const pumps = [...GENERIC_PUMPS, ...(entry.pumps ?? [])];
			const prefixes = new Set([...PREFIXES, ...(entry.prefixes ?? [])]);

			expect(firstOffender(targets, prefixes, pumps)).toBeUndefined();
		});
	}
});
