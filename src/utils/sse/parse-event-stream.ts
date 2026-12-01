export interface EventStreamFrame {
	readonly data: string;
	readonly event: string;
	readonly id: string;
}

export interface EventStreamState {
	lastEventId: string;
	retry: number;
}

const DEFAULT_EVENT = "message";
const STREAM = { stream: true };

const fieldValueStart = (
	buffer: string,
	nameEnd: number,
	end: number,
): number => {
	if (nameEnd === end) {
		return end;
	}

	if (buffer.charCodeAt(nameEnd) !== 58) {
		return -1;
	}

	return buffer.charCodeAt(nameEnd + 1) === 32 ? nameEnd + 2 : nameEnd + 1;
};

const ignore = (): void => {
	// a cancel that rejects leaves nothing to release
};

export const parseEventStream = async function* (
	body: ReadableStream<Uint8Array>,
	state: EventStreamState,
	signal?: AbortSignal,
): AsyncGenerator<EventStreamFrame, void, undefined> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	const abort = (): void => {
		reader.cancel(signal?.reason).catch(ignore);
	};
	let buffer = "";
	let data: string | undefined;
	let event = DEFAULT_EVENT;
	let id = state.lastEventId;
	let skipLF = false;

	if (signal !== undefined) {
		if (signal.aborted) {
			abort();
		} else {
			signal.addEventListener("abort", abort, { once: true });
		}
	}

	try {
		while (true) {
			// oxlint-disable-next-line eslint/no-await-in-loop -- reads are sequential; for await over a TextDecoderStream measured 0.34–0.86×
			const { done, value: chunk } = await reader.read();

			if (done) {
				signal?.throwIfAborted();

				return;
			}

			let scanStart = buffer.length;
			let lineStart = 0;

			buffer += decoder.decode(chunk, STREAM);

			if (skipLF && buffer.length > 0) {
				skipLF = false;

				if (buffer.charCodeAt(0) === 10) {
					scanStart = 1;
					lineStart = 1;
				}
			}

			let lf = buffer.indexOf("\n", scanStart);
			let cr = buffer.indexOf("\r", scanStart);

			while (lf !== -1 || cr !== -1) {
				let end: number;
				let next: number;

				if (cr === -1 || (lf !== -1 && lf < cr)) {
					end = lf;
					next = lf + 1;
					lf = buffer.indexOf("\n", next);
				} else {
					end = cr;
					next = cr + 1;

					if (next === buffer.length) {
						// a CR that ends the chunk may be the first half of a CRLF
						skipLF = true;
					} else if (buffer.charCodeAt(next) === 10) {
						next++;
						lf = buffer.indexOf("\n", next);
					}

					cr = buffer.indexOf("\r", next);
				}

				if (lineStart === end) {
					state.lastEventId = id;

					if (data === undefined) {
						event = DEFAULT_EVENT;
					} else {
						const frame = { data, event, id };

						data = undefined;
						event = DEFAULT_EVENT;

						yield frame;

						signal?.throwIfAborted();
					}
				} else {
					switch (buffer.charCodeAt(lineStart)) {
						case 100: {
							if (buffer.startsWith("data", lineStart)) {
								const valueStart = fieldValueStart(
									buffer,
									lineStart + 4,
									end,
								);

								if (valueStart !== -1) {
									const value = buffer.slice(valueStart, end);

									data =
										data === undefined
											? value
											: `${data}\n${value}`;
								}
							}

							break;
						}
						case 101: {
							if (buffer.startsWith("event", lineStart)) {
								const valueStart = fieldValueStart(
									buffer,
									lineStart + 5,
									end,
								);

								if (valueStart !== -1) {
									event =
										valueStart < end
											? buffer.slice(valueStart, end)
											: DEFAULT_EVENT;
								}
							}

							break;
						}
						case 105: {
							if (buffer.startsWith("id", lineStart)) {
								const valueStart = fieldValueStart(
									buffer,
									lineStart + 2,
									end,
								);

								if (valueStart !== -1) {
									const value = buffer.slice(valueStart, end);

									if (!value.includes("\0")) {
										id = value;
									}
								}
							}

							break;
						}
						case 114: {
							if (buffer.startsWith("retry", lineStart)) {
								const valueStart = fieldValueStart(
									buffer,
									lineStart + 5,
									end,
								);

								if (valueStart !== -1 && valueStart < end) {
									let retry = 0;
									let i = valueStart;

									while (i < end) {
										const code = buffer.charCodeAt(i);

										if (code < 48 || code > 57) {
											break;
										}

										retry = retry * 10 + code - 48;
										i++;
									}

									if (i === end) {
										state.retry = retry;
									}
								}
							}

							break;
						}
						default:
					}
				}

				lineStart = next;
			}

			buffer = lineStart === 0 ? buffer : buffer.slice(lineStart);
		}
	} finally {
		signal?.removeEventListener("abort", abort);
		reader.cancel().catch(ignore);
		reader.releaseLock();
	}
};
