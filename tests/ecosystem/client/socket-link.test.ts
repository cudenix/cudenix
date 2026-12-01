import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { connectLinked } from "@/ecosystem/client/socket-link";

const UNSAFE = /[^\w./-]/u;
const TRAILING_SLASHES = /\/+$/u;
const TARGET = "/no/such dir ñ/s.sock";
const LINK = /^(?<directory>.+)\/cudenix-[\da-f]{8}-[\da-f]{4}\.sock$/u;
const PREVIOUS = process.env.TMPDIR;

const exists = async (path: string): Promise<boolean> => {
	try {
		await readlink(path);

		return true;
	} catch {
		return false;
	}
};

const setTmpdir = (tmp: string | undefined): void => {
	if (tmp === undefined) {
		delete process.env.TMPDIR;
	} else {
		process.env.TMPDIR = tmp;
	}
};

const linkFrom = (tmp: string | undefined): string => {
	setTmpdir(tmp);

	let seen = "";

	connectLinked(
		TARGET,
		(path) => {
			seen = path;

			return undefined;
		},
		UNSAFE,
		TRAILING_SLASHES,
	);

	return LINK.exec(seen)!.groups!.directory!;
};

afterEach(() => {
	setTmpdir(PREVIOUS);
});

describe("ecosystem/client/socket-link", () => {
	it("should connect through a link to the socket path and remove it once the socket opens, fails or closes", async () => {
		for (const settle of ["open", "error", "close"]) {
			const raw = new EventTarget();

			let link = "";

			connectLinked(
				TARGET,
				(path) => {
					link = path;

					return raw as WebSocket;
				},
				UNSAFE,
				TRAILING_SLASHES,
			);

			expect(await readlink(link)).toBe(TARGET);

			raw.dispatchEvent(new Event(settle));

			expect(await exists(link)).toBe(false);

			raw.dispatchEvent(new Event("close"));
		}
	});

	it("should remove the link at once when nothing connected or the connection threw", async () => {
		const links: string[] = [];

		connectLinked(
			TARGET,
			(path) => {
				links.push(path);

				return undefined;
			},
			UNSAFE,
			TRAILING_SLASHES,
		);

		const thrown = new TypeError("refused");

		expect(() => {
			connectLinked(
				TARGET,
				(path) => {
					links.push(path);

					throw thrown;
				},
				UNSAFE,
				TRAILING_SLASHES,
			);
		}).toThrow(thrown);
		expect(links.length).toBe(2);

		for (const link of links) {
			expect(await exists(link)).toBe(false);
		}
	});

	it("should link in TMPDIR without its trailing slashes, or in /tmp when TMPDIR is unset, empty or unsafe", async () => {
		const directory = await mkdtemp(`${tmpdir()}/cudenix-link-`);

		try {
			expect(linkFrom(`${directory}//`)).toBe(directory);
			expect(linkFrom(undefined)).toBe("/tmp");
			expect(linkFrom("")).toBe("/tmp");
			expect(linkFrom(`${directory}/ñ`)).toBe("/tmp");
		} finally {
			await rm(directory, { force: true, recursive: true });
		}
	});
});
