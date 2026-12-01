import { describe, expect, it } from "bun:test";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../..");

describe("ecosystem/client/index", () => {
	it("should export exactly its runtime surface", async () => {
		const entry = await import("@/ecosystem/client/index");

		expect(Object.keys(entry).toSorted()).toEqual(["client", "routeUrl"]);
	});

	it("should import as one file, leaving only the event stream reader, the redirect follower and the ws+unix link to lazy chunks", async () => {
		const build = await Bun.build({
			entrypoints: [path.join(ROOT, "src/ecosystem/client/index.ts")],
			minify: true,
			splitting: true,
			target: "bun",
		});
		const entry = build.outputs.find(
			(output) => output.kind === "entry-point",
		)!;
		const source = await entry.text();
		const lazy = build.outputs.filter((output) => output !== entry);
		const imports = new Bun.Transpiler({ loader: "js" }).scanImports(
			source,
		);

		expect(imports.map(({ kind }) => kind)).toEqual([
			"dynamic-import",
			"dynamic-import",
			"dynamic-import",
		]);
		expect(lazy.length).toBe(3);
		expect(source).not.toContain("node:fs");
		expect(source).not.toContain(
			"the event stream ended without a return frame",
		);
		expect(source).not.toContain("TooManyRedirects");
	});
});
