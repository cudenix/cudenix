import { tmpdir } from "node:os";

export const socketPath = (): string =>
	`${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;
