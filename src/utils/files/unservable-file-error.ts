import { isPathFile } from "@/utils/files/is-path-file";

const READABLE_BY_ALL = 0o444;

// node:fs would cost every import of the root up to 0.7 ms, so the first path file loads it
let fs: typeof import("node:fs") | undefined;

export const unservableFileError = (content: unknown): Error | undefined => {
	if (!isPathFile(content)) {
		return undefined;
	}

	fs ??= process.getBuiltinModule("node:fs");

	const path = content.name!;

	try {
		const stats = fs.statSync(path);

		if (stats.isDirectory()) {
			return Object.assign(
				new Error(
					`EISDIR: illegal operation on a directory, read '${path}'`,
				),
				{ code: "EISDIR" },
			);
		}

		// access() costs about 6 µs, so only a file that some users cannot read asks it
		// oxlint-disable-next-line eslint/no-bitwise -- the permission bits of a mode
		if ((stats.mode & READABLE_BY_ALL) !== READABLE_BY_ALL) {
			fs.accessSync(path, fs.constants.R_OK);
		}
	} catch (error) {
		return error as Error;
	}

	return undefined;
};
