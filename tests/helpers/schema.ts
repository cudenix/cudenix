import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

export interface SchemaOptions<Input, Output> {
	async?: "resolved" | "suspended" | undefined;
	check?: ((this: void, value: unknown) => boolean) | undefined;
	issues?: readonly StandardSchemaV1.Issue[] | undefined;
	map?: ((this: void, value: Input) => Output) | undefined;
}

export interface TestSchema<Input, Output> extends StandardSchemaV1<
	Input,
	Output
> {
	readonly inputs: unknown[];
}

const INVALID: readonly StandardSchemaV1.Issue[] = [{ message: "invalid" }];

export const schema = <Output, Input = Output>(
	options: SchemaOptions<Input, Output> = {},
): TestSchema<Input, Output> => {
	const { async, check, issues = INVALID, map } = options;
	const inputs: unknown[] = [];

	const run = (value: unknown): StandardSchemaV1.Result<Output> => {
		inputs.push(value);

		if (check !== undefined && !check(value)) {
			return { issues };
		}

		return {
			value: map === undefined ? (value as Output) : map(value as Input),
		};
	};

	let validate: StandardSchemaV1.Props<Input, Output>["validate"] = run;

	if (async === "resolved") {
		validate = async (value) => run(value);
	} else if (async === "suspended") {
		validate = async (value) => {
			await Promise.resolve();

			return run(value);
		};
	}

	return { "~standard": { validate, vendor: "test", version: 1 }, inputs };
};

export const textSchema = (): TestSchema<{ text: string }, { text: string }> =>
	schema<{ text: string }>({
		check: (value) =>
			typeof (value as { text?: unknown } | null)?.text === "string",
	});
