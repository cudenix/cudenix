import {
	type BenchScenario,
	type BenchVariant,
	instancesOf,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

type Parser = (url: string) => Record<string, unknown>;

type Subject = (name: string) => Parser;

const FILES = [
	"src/utils/encodings/hex-values.ts",
	"src/utils/urls/parse-urlencoded.ts",
	"src/utils/urls/parse-query.ts",
];

const CURRENT_HEAD = "let jsonKeys, i = start;";

const CURRENT_REGISTRY = `      if (current === void 0) {
        params[key] = parsed;
        if (parsed !== value) {
          jsonKeys ??= new Set;
          jsonKeys.add(key);
        }
      } else if (typeof current === "string" || jsonKeys?.delete(key) === !0)
        params[key] = [current, parsed];
      else
        current.push(parsed);`;

const ARRAY_INCLUDES: readonly Replacement[] = [
	[CURRENT_HEAD, "let repeatedKeys, i = start;"],
	[
		CURRENT_REGISTRY,
		`      if (current === void 0)
        params[key] = parsed;
      else if (repeatedKeys?.includes(key) === !0)
        current.push(parsed);
      else {
        repeatedKeys ??= [];
        repeatedKeys.push(key);
        params[key] = [current, parsed];
      }`,
	],
];

const SET_ALWAYS: readonly Replacement[] = [
	[CURRENT_HEAD, "let repeatedKeys, i = start;"],
	[
		CURRENT_REGISTRY,
		`      if (current === void 0)
        params[key] = parsed;
      else if (isQuery ? repeatedKeys?.has(key) === !0 : typeof current !== "string")
        current.push(parsed);
      else {
        if (isQuery) {
          repeatedKeys ??= new Set;
          repeatedKeys.add(key);
        }
        params[key] = [current, parsed];
      }`,
	],
];

const arrayToSetAt = (threshold: number): readonly Replacement[] => [
	[CURRENT_HEAD, "let repeatedList, repeatedSet, i = start;"],
	[
		CURRENT_REGISTRY,
		`      if (current === void 0)
        params[key] = parsed;
      else if (isQuery ? (repeatedSet !== void 0 ? repeatedSet.has(key) : repeatedList?.includes(key) === !0) : typeof current !== "string")
        current.push(parsed);
      else {
        if (isQuery)
          if (repeatedSet !== void 0)
            repeatedSet.add(key);
          else {
            repeatedList ??= [];
            repeatedList.push(key);
            if (repeatedList.length === ${threshold})
              repeatedSet = new Set(repeatedList);
          }
        params[key] = [current, parsed];
      }`,
	],
];

const parser = (
	name: string,
	replacements: readonly Replacement[],
): BenchVariant<Subject> => ({
	decided: replacements.length > 0,
	load: (root, copy) => {
		const source = patch(sourceOf(root, FILES, "parseQuery"), replacements);

		return instancesOf(source, copy);
	},
	name,
});

const urls = (
	make: (i: number) => string,
	count = 64,
): BenchScenario<string>["inputs"] => {
	const list = Array.from({ length: count }, (_, i) => make(i));

	return () => list;
};

const repeated = (keys: number, times: number, i: number): string => {
	const pairs: string[] = [];

	for (let time = 0; time < times; time++) {
		for (let key = 0; key < keys; key++) {
			pairs.push(`field${key}=${i + time}`);
		}
	}

	return `http://localhost:3000/report?${pairs.join("&")}`;
};

await runBench<Subject, string>({
	scenarios: [
		{
			inputs: urls((i) => `http://localhost:3000/products/${i}`, 512),
			name: "no query",
		},
		{
			inputs: urls(
				(i) =>
					`http://localhost:3000/search?q=bun+framework&page=${i}&sort=desc`,
			),
			name: "3 params",
		},
		{
			inputs: urls(
				(i) =>
					`http://localhost:3000/products?category=shoes&brand=acme&size=4${i % 10}&color=red&color=blue&min=10&max=200&page=${i}&filter={%22stock%22%3Atrue%7D`,
			),
			name: "9 params, repeat, json",
		},
		{ inputs: urls((i) => repeated(40, 2, i)), name: "40 keys × 2" },
		{ inputs: urls((i) => repeated(4, 10, i)), name: "4 keys × 10" },
	],
	target: (create, scenario) => create(scenario.name),
	title: "parseQuery",
	variants: [
		parser("current", []),
		parser("array includes", ARRAY_INCLUDES),
		parser("Set always", SET_ALWAYS),
		parser("array → Set at 4", arrayToSetAt(4)),
		parser("array → Set at 16", arrayToSetAt(16)),
	],
});
