import { defineConfig, type DummyRuleMap, type OxlintOverride } from "oxlint";

const TESTS = ["**/*.test.ts", "**/*.spec.ts", "tests/**", "test/**"];
const TOOLING = ["bench/**", "scripts/**"];

// Baseline for any TypeScript backend: `categories` turns on every rule outside restriction and nursery, so this holds only the opt-ins from those two, the options and the rules left off.
const backend: DummyRuleMap = {
	"eslint/capitalized-comments": "off",
	"eslint/class-methods-use-this": [
		"error",
		{ ignoreClassesWithImplements: "all", ignoreOverrideMethods: true },
	],
	"eslint/complexity": "warn",
	"eslint/func-names": "off",
	"eslint/func-style": ["error", "expression"],
	"eslint/id-length": "off",
	"eslint/id-match": [
		"error",
		"^(?:[$_]|_?(?:[a-z][a-zA-Z0-9]*|[A-Z][a-zA-Z0-9]*|[a-z][a-z0-9]*(?:_[a-z0-9]+)*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)_?)$",
	],
	"eslint/init-declarations": "off",
	"eslint/max-depth": "warn",
	"eslint/max-lines": ["warn", { max: 500, skipBlankLines: true, skipComments: true }],
	"eslint/max-lines-per-function": [
		"warn",
		{ max: 80, skipBlankLines: true, skipComments: true },
	],
	"eslint/max-nested-callbacks": ["error", 4],
	"eslint/max-params": ["warn", 4],
	"eslint/max-statements": "off",
	"eslint/no-alert": "error",
	"eslint/no-bitwise": "error",
	"eslint/no-console": "error",
	"eslint/no-continue": "off",
	"eslint/no-div-regex": "error",
	"eslint/no-empty": "error",
	"eslint/no-empty-function": "error",
	"eslint/no-implicit-globals": "error",
	"eslint/no-implied-eval": "off",
	"eslint/no-magic-numbers": [
		"error",
		{
			enforceConst: true,
			ignore: [-1, 0, 1, 2],
			ignoreArrayIndexes: true,
			ignoreClassFieldInitialValues: true,
			ignoreDefaultValues: true,
			ignoreEnums: true,
			ignoreNumericLiteralTypes: true,
			ignoreReadonlyClassProperties: true,
			ignoreTypeIndexes: true,
		},
	],
	"eslint/no-negated-condition": "off",
	"eslint/no-nested-ternary": "warn",
	"eslint/no-param-reassign": "error",
	"eslint/no-proto": "error",
	"eslint/no-redeclare": "off",
	"eslint/no-regex-spaces": "error",
	"eslint/no-sequences": "error",
	"eslint/no-ternary": "off",
	"eslint/no-throw-literal": "off",
	"eslint/no-unreachable-loop": "error",
	"eslint/no-use-before-define": ["error", { variables: false }],
	"eslint/no-useless-assignment": "error",
	"eslint/no-var": "error",
	"eslint/no-void": ["error", { allowAsStatement: true }],
	"eslint/no-warning-comments": "warn",
	"eslint/one-var": ["error", "never"],
	"eslint/prefer-destructuring": [
		"error",
		{
			AssignmentExpression: { array: false, object: false },
			VariableDeclarator: { array: true, object: true },
		},
	],
	"eslint/prefer-promise-reject-errors": "off",
	"eslint/require-await": "off",
	"eslint/sort-imports": "off",
	"eslint/sort-keys": "off",
	"eslint/unicode-bom": "error",
	"import/consistent-type-specifier-style": ["error", "prefer-top-level-if-only-type-imports"],
	"import/exports-last": "off",
	"import/group-exports": "off",
	"import/max-dependencies": "off",
	"import/no-amd": "error",
	"import/no-commonjs": "error",
	"import/no-cycle": "error",
	"import/no-default-export": "error",
	"import/no-dynamic-require": "error",
	"import/no-named-export": "off",
	"import/no-nodejs-modules": "off",
	"import/no-webpack-loader-syntax": "error",
	"import/prefer-default-export": "off",
	"import/unambiguous": "error",
	"node/callback-return": "off",
	"node/handle-callback-err": "error",
	"node/no-new-require": "error",
	"node/no-path-concat": "error",
	"node/no-process-env": "error",
	"node/no-sync": ["error", { allowAtRootLevel: true }],
	"oxc/bad-bitwise-operator": "error",
	"oxc/no-barrel-file": "error",
	"oxc/no-const-enum": "error",
	"perfectionist/sort-array-includes": "error",
	"perfectionist/sort-classes": "error",
	"perfectionist/sort-decorators": "error",
	"perfectionist/sort-enums": "error",
	"perfectionist/sort-export-attributes": "error",
	"perfectionist/sort-exports": "error",
	"perfectionist/sort-heritage-clauses": "error",
	"perfectionist/sort-import-attributes": "error",
	"perfectionist/sort-interfaces": "error",
	"perfectionist/sort-intersection-types": "error",
	"perfectionist/sort-maps": "error",
	"perfectionist/sort-modules": "error",
	"perfectionist/sort-named-exports": "error",
	"perfectionist/sort-named-imports": "error",
	"perfectionist/sort-object-types": "error",
	"perfectionist/sort-objects": "error",
	"perfectionist/sort-sets": "error",
	"perfectionist/sort-switch-case": "error",
	"perfectionist/sort-union-types": "error",
	"perfectionist/sort-variable-declarations": "error",
	"promise/always-return": ["error", { ignoreLastCallback: true }],
	"promise/catch-or-return": "error",
	"promise/no-callback-in-promise": ["error", { exceptions: ["next"] }],
	"promise/no-return-in-finally": "error",
	"promise/spec-only": "error",
	"typescript/ban-types": "off",
	"typescript/consistent-return": "off",
	"typescript/consistent-type-imports": ["error", { disallowTypeAnnotations: false }],
	"typescript/explicit-function-return-type": "error",
	"typescript/explicit-member-accessibility": ["error", { accessibility: "no-public" }],
	"typescript/explicit-module-boundary-types": "error",
	"typescript/method-signature-style": ["error", "property"],
	"typescript/no-dynamic-delete": "error",
	"typescript/no-empty-interface": "off",
	"typescript/no-empty-object-type": "error",
	"typescript/no-explicit-any": "error",
	"typescript/no-extraneous-class": ["error", { allowWithDecorator: true }],
	"typescript/no-import-type-side-effects": "error",
	"typescript/no-namespace": ["error", { allowDeclarations: true }],
	"typescript/no-non-null-assertion": "error",
	"typescript/no-require-imports": "error",
	"typescript/no-unnecessary-condition": "error",
	"typescript/prefer-literal-enum-member": "error",
	"typescript/prefer-optional-chain": "error",
	"typescript/prefer-readonly-parameter-types": "off",
	"typescript/promise-function-async": "error",
	"typescript/switch-exhaustiveness-check": ["error", { requireDefaultForNonUnion: true }],
	"typescript/use-unknown-in-catch-callback-variable": "error",
	"unicorn/empty-brace-spaces": "off",
	"unicorn/filename-case": ["error", { case: "kebabCase" }],
	"unicorn/import-style": "error",
	"unicorn/no-abusive-eslint-disable": "error",
	"unicorn/no-anonymous-default-export": "error",
	"unicorn/no-array-for-each": "error",
	"unicorn/no-array-reduce": "error",
	"unicorn/no-length-as-slice-end": "error",
	"unicorn/no-magic-array-flat-depth": "error",
	"unicorn/no-nested-ternary": "off",
	"unicorn/no-process-exit": "error",
	"unicorn/no-useless-iterator-to-array": "error",
	"unicorn/no-useless-undefined": "off",
	"unicorn/number-literal-case": "off",
	"unicorn/prefer-modern-math-apis": "error",
	"unicorn/prefer-module": "error",
	"unicorn/prefer-node-protocol": "error",
	"unicorn/prefer-number-properties": "error",
};

const backendOverrides: OxlintOverride[] = [
	{
		files: TESTS,
		rules: {
			"eslint/class-methods-use-this": "off",
			"eslint/max-classes-per-file": "off",
			"eslint/max-lines": "off",
			"eslint/max-lines-per-function": "off",
			"eslint/max-nested-callbacks": "off",
			"eslint/max-params": "off",
			"eslint/no-await-in-loop": "off",
			"eslint/no-magic-numbers": "off",
			"import/no-namespace": "off",
			"node/no-process-env": "off",
			"node/no-sync": "off",
			"typescript/explicit-function-return-type": "off",
			"typescript/explicit-module-boundary-types": "off",
			"typescript/no-non-null-assertion": "off",
			"typescript/no-unsafe-type-assertion": "off",
			"typescript/promise-function-async": "off",
			"typescript/require-await": "off",
			"unicorn/max-nested-calls": "off",
			"unicorn/no-null": "off",
		},
	},
	{
		files: TOOLING,
		rules: {
			"eslint/max-lines": "off",
			"eslint/max-lines-per-function": "off",
			"eslint/max-params": "off",
			"eslint/no-await-in-loop": "off",
			"eslint/no-console": "off",
			"eslint/no-magic-numbers": "off",
			"node/no-process-env": "off",
			"node/no-sync": "off",
			"unicorn/no-process-exit": "off",
		},
	},
	{
		files: ["*.config.ts"],
		rules: { "eslint/no-magic-numbers": "off", "import/no-default-export": "off" },
	},
	{ files: ["**/*.d.ts"], rules: { "import/unambiguous": "off" } },
];

// Exceptions of this framework, where speed outranks the baseline; "measured" names its case in bench/patterns/lint-patterns.bench.ts. Another backend deletes this block and `cudenixOverrides`.
const cudenix: DummyRuleMap = {
	// backend: on. Off for speed, not measured: hot paths are inlined by hand, and a split costs a call.
	"eslint/max-lines": "off",
	// backend: on. Off for speed, not measured: hot paths are inlined by hand, and a split costs a call.
	"eslint/max-lines-per-function": "off",
	// backend: on. Off for speed, not measured: positional parameters spare the options object a call would allocate.
	"eslint/max-params": "off",
	// backend: on. Off for speed, measured without a verdict (magic-numbers): a module constant against the inline literal.
	"eslint/no-magic-numbers": "off",
	// backend: arrays too. Objects only for speed, measured (destructure-array).
	"eslint/prefer-destructuring": [
		"error",
		{
			AssignmentExpression: { array: false, object: false },
			VariableDeclarator: { array: false, object: true },
		},
	],
	// backend: on. Off for speed, not measured here: the sync zlib and zstd engines of compress, and one-shot fs calls on cold paths.
	"node/no-sync": "off",
	// backend: default options. Bun parses `formData()` natively; the notice in undici-types is about Node servers.
	"typescript/no-deprecated": [
		"error",
		{ allow: [{ from: "package", name: "formData", package: "undici-types" }] },
	],
	// backend: on. The type machinery needs `any` in generic constraints; the no-unsafe-* rules still guard its use.
	"typescript/no-explicit-any": "off",
	// backend: on. The type machinery resolves to `{}` on purpose.
	"typescript/no-generated-empty-object-type": "off",
	// backend: on. Off for speed, not measured: `list[index]!` in an indexed loop spares the branch a guard would add.
	"typescript/no-non-null-assertion": "off",
	// backend: on. Off for speed, not measured: a cast is free and a runtime guard is not.
	"typescript/no-unsafe-type-assertion": "off",
	// backend: off, it contradicts no-non-null-assertion. On here because `!` is allowed.
	"typescript/non-nullable-type-assertion-style": "error",
	// backend: on. Off for speed, measured (for-of-*): an indexed `for` beats `for…of`.
	"typescript/prefer-for-of": "off",
	// backend: on. Off for speed, measured (promise-function-async): a sync MaybePromise return beats `async`.
	"typescript/promise-function-async": "off",
	// backend: default options. Nullable strings allowed for speed, measured (nullable-string).
	"typescript/strict-boolean-expressions": ["error", { allowNullableString: true }],
	// backend: on. Off for speed, measured (new-array).
	"unicorn/no-new-array": "off",
	// backend: on. The client socket has `on*` properties as its API and wires the raw socket the same way.
	"unicorn/prefer-add-event-listener": "off",
	// backend: on. Off for speed, measured (code-point): `codePointAt` runs at 0.70× of `charCodeAt`.
	"unicorn/prefer-code-point": "off",
	// backend: on. Off for speed, measured (number-coercion): `Number.parseInt(text, 10)` beats `Number(text)`.
	"unicorn/prefer-number-coercion": "off",
};

const cudenixOverrides: OxlintOverride[] = [
	{
		files: ["src/**"],
		rules: {
			"eslint/no-restricted-globals": [
				"error",
				{
					message: "Bun has no EventSource: read event streams with parseEventStream.",
					name: "EventSource",
				},
			],
			"eslint/no-restricted-imports": [
				"error",
				{
					patterns: [
						{
							group: ["*", "!bun", "!node:*", "!@/**"],
							message:
								"src imports only bun, node: built-ins and @/ modules: no relative paths and no runtime dependencies.",
						},
					],
				},
			],
			// backend: on. Off with prefer-await-to-then: a `then` kept for speed often ends without a value.
			"promise/always-return": "off",
			// backend: on. Off for speed, measured (await-to-then-*).
			"promise/prefer-await-to-then": "off",
		},
	},
	{
		files: [
			"src/ecosystem/plugins/compress/compress.ts",
			"src/utils/bodies/parse-body.ts",
			"src/utils/bodies/parse-content.ts",
			"src/utils/headers/media-types.ts",
		],
		// backend: on. Off for speed, measured (unicode-regexp-*): the `u` flag loses on the media type patterns.
		rules: { "eslint/require-unicode-regexp": "off" },
	},
	{
		files: ["src/utils/cookies/parse-cookies.ts"],
		rules: { "eslint/no-bitwise": "off", "unicorn/prefer-math-trunc": "off" },
	},
	{
		files: ["src/utils/types/standard-schema.ts"],
		// The file mirrors the Standard Schema specification, qualifiers included.
		rules: { "typescript/no-unnecessary-qualifier": "off" },
	},
	{
		files: TESTS,
		rules: {
			// A bare @ts-expect-error is the assertion of a type test.
			"typescript/ban-ts-comment": ["error", { "ts-expect-error": false }],
		},
	},
	{
		files: ["tests/**/*.types.test.ts"],
		// String.raw widens a path literal to string.
		rules: { "unicorn/prefer-string-raw": "off" },
	},
	{
		files: ["bench/**"],
		rules: {
			"eslint/no-bitwise": "off",
			"eslint/no-new-func": "off",
			"typescript/explicit-function-return-type": "off",
			"typescript/explicit-module-boundary-types": "off",
			"typescript/no-implied-eval": "off",
			"typescript/require-await": "off",
			"unicorn/max-nested-calls": "off",
		},
	},
];

export default defineConfig({
	categories: {
		correctness: "error",
		pedantic: "error",
		perf: "error",
		style: "error",
		suspicious: "error",
	},
	ignorePatterns: ["**/.agents/**", "**/.claude/**"],
	jsPlugins: ["eslint-plugin-perfectionist"],
	options: { denyWarnings: true, reportUnusedDisableDirectives: "error", typeAware: true },
	overrides: [...backendOverrides, ...cudenixOverrides],
	plugins: ["import", "node", "oxc", "promise", "typescript", "unicorn"],
	rules: { ...backend, ...cudenix },
});
