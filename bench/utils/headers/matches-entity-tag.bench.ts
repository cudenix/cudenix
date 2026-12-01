import {
	patch,
	type Replacement,
	runBench,
	sourceOf,
	sourceVariant,
} from "../../harness";

type Match = (field: string, etag: string, isWeak: boolean) => boolean;

interface Scenario {
	readonly expected: boolean;
	readonly field: string;
	readonly inputs: () => readonly string[];
	readonly name: string;
}

type Subject = (name: string) => Match;

const FILE = "src/utils/headers/matches-entity-tag.ts";
const BATCH = 256;
const TAG = '"1b2c3d4e5f60718293a4b5c6d7e8f901"';

const EXACT_FIRST =
	'  if (field === etag && !isWhitespace(etag.charCodeAt(0)) && !etag.includes(","))\n    return isWeak || !etag.startsWith(WEAK_PREFIX);\n';

const SLICED_MEMBER =
	"  first = skipLeading(field, first, end);\n  let last = skipTrailing(field, first, end);\n  if (last - first > 1 && field.charCodeAt(first) === QUOTE && field.charCodeAt(last - 1) === QUOTE) {\n    first++;\n    last--;\n  }\n  return last - first === opaque.length && field.startsWith(opaque, first);";

const NO_EXACT_FIRST: readonly Replacement[] = [[EXACT_FIRST, ""]];

const PARSED_ONLY: readonly Replacement[] = [
	...NO_EXACT_FIRST,
	[SLICED_MEMBER, "  return opaqueOf(field, first, end) === opaque;"],
];

const scenario = (name: string, field: string, expected: boolean): Scenario => {
	// a header value arrives as a new string, never the instance the tag was built from
	const fields = Array.from({ length: BATCH }, () =>
		field.split("").join(""),
	);

	return { expected, field, inputs: () => fields, name };
};

const SCENARIOS: readonly Scenario[] = [
	scenario("same tag", TAG, true),
	scenario("weak tag", `W/${TAG}`, true),
	scenario("listed tag", `"other", ${TAG}`, true),
	scenario("other tag", '"other"', false),
];

await runBench<Subject, string>({
	check: (output, current) =>
		output === (current as Scenario).expected
			? undefined
			: `matched ${String(output)}`,
	scenarios: SCENARIOS,
	target: (create, current) => {
		const match = create(current.name);

		return (field) => match(field, TAG, true);
	},
	title: "matchesEntityTag (If-None-Match against a static ETag)",
	variants: [
		sourceVariant("current", (root) =>
			sourceOf(root, FILE, "matchesEntityTag"),
		),
		// a member sliced out of the field and no exact-tag shortcut: the form X2-1 landed, 5.3x slower on the tag a client echoes (40 → 7.5 ns)
		sourceVariant(
			"parsed members only",
			(root) =>
				patch(sourceOf(root, FILE, "matchesEntityTag"), PARSED_ONLY),
			{ decided: true },
		),
		sourceVariant(
			"no exact-tag shortcut",
			(root) =>
				patch(sourceOf(root, FILE, "matchesEntityTag"), NO_EXACT_FIRST),
			{ decided: true },
		),
	],
});
