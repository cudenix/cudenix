interface SocketLink {
	readonly path: string;
	release: () => void;
}

const linkDirectory = (unsafe: RegExp, trailingSlashes: RegExp): string => {
	// oxlint-disable-next-line node/no-process-env -- the socket directory follows the platform TMPDIR, the one setting the client reads from the environment
	const directory = process.env.TMPDIR?.replace(trailingSlashes, "");

	return directory === undefined || directory === "" || unsafe.test(directory)
		? "/tmp"
		: directory;
};

// Bun's ws+unix:// percent-encodes the socket path and never decodes it, so an unsafe path connects through an ASCII symlink
const linkSocket = (path: string, directory: string): SocketLink => {
	const fs = process.getBuiltinModule("node:fs");
	const link = `${directory}/cudenix-${crypto.randomUUID().slice(0, 13)}.sock`;

	let linked = true;

	fs.symlinkSync(path, link);

	return {
		path: link,
		release: (): void => {
			if (linked) {
				linked = false;
				fs.rmSync(link, { force: true });
			}
		},
	};
};

const releaseOnSettle = (
	raw: undefined | WebSocket,
	release: () => void,
): void => {
	if (raw === undefined) {
		release();

		return;
	}

	raw.addEventListener("open", release, { once: true });
	raw.addEventListener("error", release, { once: true });
	raw.addEventListener("close", release, { once: true });
};

export const connectLinked = (
	unix: string,
	connect: (path: string) => undefined | WebSocket,
	unsafe: RegExp,
	trailingSlashes: RegExp,
): void => {
	const link = linkSocket(unix, linkDirectory(unsafe, trailingSlashes));

	let raw: undefined | WebSocket;

	try {
		raw = connect(link.path);
	} finally {
		releaseOnSettle(raw, link.release);
	}
};
