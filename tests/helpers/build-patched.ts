import { expect } from "bun:test";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { $ } from "bun";

const ROOT = path.resolve(import.meta.dir, "../..");

export const stageBuild = async (): Promise<string> => {
	const directory = await mkdtemp(path.join(tmpdir(), "cudenix-build-"));

	await $`cp -R ${`${ROOT}/src`} ${`${ROOT}/scripts`} ${`${ROOT}/package.json`} ${`${ROOT}/tsconfig.json`} ${`${ROOT}/tsconfig.build.json`} ${directory}`.quiet();
	await symlink(`${ROOT}/node_modules`, path.join(directory, "node_modules"));

	return directory;
};

export const buildPatched = async (
	file: string,
	from: string,
	to: string,
): Promise<[errors: string, code: number]> => {
	const directory = await stageBuild();

	try {
		const patched = Bun.file(path.join(directory, file));
		const source = await patched.text();

		expect(source).toContain(from);

		await Bun.write(patched, source.replace(from, to));

		const build = Bun.spawn([process.execPath, "scripts/build.ts"], {
			cwd: directory,
			stderr: "pipe",
			stdout: "ignore",
		});

		return await Promise.all([
			new Response(build.stderr).text(),
			build.exited,
		]);
	} finally {
		await rm(directory, { force: true, recursive: true });
	}
};
