export interface RawResponse {
	body: Uint8Array<ArrayBuffer>;
	headers: Headers;
	status: number;
}

export const HANDSHAKE: Readonly<Record<string, string>> = {
	connection: "Upgrade",
	"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
	"sec-websocket-version": "13",
	upgrade: "websocket",
};

const parseRaw = (chunk: Buffer): RawResponse => {
	const end = chunk.indexOf("\r\n\r\n");
	const [statusLine = "", ...lines] = chunk
		.subarray(0, end)
		.toString()
		.split("\r\n");
	const headers = new Headers();

	for (const line of lines) {
		const colon = line.indexOf(":");

		headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
	}

	// "HTTP/1.1 " is 9 characters
	const status = Number(statusLine.slice(9, 12));
	const length =
		status === 101 ? 0 : Number(headers.get("content-length") ?? 0);
	const body = chunk.subarray(end + 4, end + 4 + length);

	return { body: new Uint8Array(body), headers, status };
};

export const rawExchange = async (
	port: number,
	request: string,
): Promise<RawResponse> => {
	const { promise, reject, resolve } = Promise.withResolvers<RawResponse>();

	await Bun.connect({
		hostname: "127.0.0.1",
		port,
		socket: {
			close() {
				reject(new Error("connection closed before the response"));
			},
			data(socket, chunk) {
				resolve(parseRaw(chunk));
				socket.end();
			},
			open(socket) {
				socket.write(request);
			},
		},
	});

	return promise;
};

export const rawRequest = (
	port: number,
	path: `/${string}`,
	headers: Record<string, string> = HANDSHAKE,
	method = "GET",
): Promise<RawResponse> => {
	const fields = Object.entries(headers)
		.map(([name, value]) => `${name}: ${value}\r\n`)
		.join("");

	return rawExchange(
		port,
		`${method} ${path} HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\n${fields}\r\n`,
	);
};
