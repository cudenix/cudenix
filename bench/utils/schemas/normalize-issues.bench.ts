import {
	type BenchScenario,
	instancesOf,
	runBench,
	sourceOf,
} from "../../harness";

interface Issue {
	readonly message: string;
	readonly path?: readonly ({ readonly key: PropertyKey } | PropertyKey)[];
}

type Normalize = (issues: readonly Issue[]) => unknown[];

type Subject = (name: string) => Normalize;

const FILE = "src/utils/schemas/normalize-issues.ts";

const SEGMENT = `const normalizeSegment = (segment) => {
  const key = typeof segment === "object" ? segment.key : segment;
  return typeof key === "symbol" ? String(key) : key;
};`;

const CAPPED = `${SEGMENT}
const MAX_ISSUES = 64;
const normalizeIssues = (issues) => {
  const normalized = [], count = issues.length < MAX_ISSUES ? issues.length : MAX_ISSUES;
  for (let i = 0;i < count; i++) {
    const { message, path } = issues[i], segments = [];
    if (path !== void 0)
      for (let j = 0;j < path.length; j++)
        segments.push(normalizeSegment(path[j]));
    normalized.push({ message, path: segments });
  }
  return normalized;
};
return normalizeIssues;`;

const BUDGET = `${SEGMENT}
const MAX_ISSUES = 64;
const MAX_LENGTH = 65536;
const normalizeIssues = (issues) => {
  const normalized = [], count = issues.length < MAX_ISSUES ? issues.length : MAX_ISSUES;
  let length = 0;
  for (let i = 0;i < count && length < MAX_LENGTH; i++) {
    const { message, path } = issues[i], segments = [];
    length += message.length;
    if (path !== void 0)
      for (let j = 0;j < path.length; j++) {
        const segment = normalizeSegment(path[j]);
        length += typeof segment === "string" ? segment.length : 8;
        segments.push(segment);
      }
    normalized.push({ message, path: segments });
  }
  return normalized;
};
return normalizeIssues;`;

const BUDGET_TAIL = `${SEGMENT}
const MAX_ISSUES = 64;
const MAX_LENGTH = 65536;
const sizeOf = (issue) => {
  let length = issue.message.length;
  for (let j = 0;j < issue.path.length; j++) {
    const segment = issue.path[j];
    length += typeof segment === "string" ? segment.length : 8;
  }
  return length;
};
const normalizeIssues = (issues) => {
  const normalized = [], count = issues.length < MAX_ISSUES ? issues.length : MAX_ISSUES;
  for (let i = 0;i < count; i++) {
    const { message, path } = issues[i], segments = [];
    if (path !== void 0)
      for (let j = 0;j < path.length; j++)
        segments.push(normalizeSegment(path[j]));
    normalized.push({ message, path: segments });
  }
  if (count < 2)
    return normalized;
  let length = 0;
  for (let i = 0;i < normalized.length; i++) {
    length += sizeOf(normalized[i]);
    if (length >= MAX_LENGTH) {
      normalized.length = i + 1;
      break;
    }
  }
  return normalized;
};
return normalizeIssues;`;

const instances =
	(source: (root: string) => string) =>
	(root: string, copy: string): Subject => {
		const code = source(root);

		return instancesOf(code, copy);
	};

const lists = (
	count: number,
	size: number,
): BenchScenario<readonly Issue[]>["inputs"] => {
	const list = Array.from({ length: size }, (_list, i) =>
		Array.from({ length: count }, (_issue, j) => ({
			message: `Invalid input: expected string, received number ${i}`,
			path: [{ key: "items" }, j, "name"],
		})),
	);

	return () => list;
};

await runBench<Subject, readonly Issue[]>({
	check: (output, scenario) => {
		const { length } = output as unknown[];
		const total = scenario.inputs("hot")[0]!.length;

		return length === total || (length === 64 && total > 64)
			? undefined
			: `returned ${String(length)} of ${String(total)} issues`;
	},
	normalize: (output) => (output as unknown[]).slice(0, 64),
	scenarios: [
		{ inputs: lists(1, 64), name: "1 issue" },
		{ inputs: lists(3, 64), name: "3 issues" },
		{ inputs: lists(20, 32), name: "20 issues" },
		{ inputs: lists(64, 8), name: "64 issues" },
		{ inputs: lists(65_536, 1), name: "65536 issues (attack)" },
	],
	target: (create, scenario) => create(scenario.name),
	title: "normalizeIssues",
	variants: [
		{
			load: instances((root) => sourceOf(root, FILE, "normalizeIssues")),
			name: "current",
		},
		{ decided: true, load: instances(() => CAPPED), name: "capped at 64" },
		{
			decided: true,
			load: instances(() => BUDGET),
			name: "capped at 64 + 64 KiB budget",
		},
		{
			decided: true,
			load: instances(() => BUDGET_TAIL),
			name: "budget after",
		},
	],
});
