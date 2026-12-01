import {
	type BenchScenario,
	instancesOf,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

type Consume = (input: Input) => Promise<Output>;

interface Frame {
	readonly data: string;
	readonly event: string;
	readonly id: string;
}

interface Input {
	readonly body: ReadableStream<Uint8Array>;
	readonly state: State;
}

interface Output {
	readonly frames: Frame[];
	readonly state: State;
}

interface State {
	lastEventId: string;
	retry: number;
}

type Subject = (name: string) => Consume;

const FILE = "src/utils/sse/parse-event-stream.ts";
const BATCH = 16;
const LONG_BATCH = 1;
const LONG_SIZE = 262_144;

const READER_SETUP = `const reader = body.getReader(), decoder = new TextDecoder, abort = () => {
    reader.cancel(signal?.reason).catch(ignore);
  };`;
const DECODE = "buffer += decoder.decode(chunk, STREAM);";
const SIGNAL_SETUP = `  if (signal !== void 0)
    if (signal.aborted)
      abort();
    else
      signal.addEventListener("abort", abort, { once: !0 });`;
const READ = `while (!0) {
      const { done, value: chunk } = await reader.read();
      if (done) {
        signal?.throwIfAborted();
        return;
      }`;
const RELEASE = `signal?.removeEventListener("abort", abort);
    reader.cancel().catch(ignore);
    reader.releaseLock();`;
const LINE_END_SEARCH = `let lf = buffer.indexOf(\`
\`, scanStart), cr = buffer.indexOf("\\r", scanStart);
      while (lf !== -1 || cr !== -1) {
        let end, next;
        if (cr === -1 || lf !== -1 && lf < cr) {
          end = lf;
          next = lf + 1;
          lf = buffer.indexOf(\`
\`, next);
        } else {
          end = cr;
          next = cr + 1;
          if (next === buffer.length)
            skipLF = !0;
          else if (buffer.charCodeAt(next) === 10) {
            next++;
            lf = buffer.indexOf(\`
\`, next);
          }
          cr = buffer.indexOf("\\r", next);
        }`;
const FIELDS_START = `        } else
          switch (buffer.charCodeAt(lineStart)) {`;
const FIELDS_END = "        lineStart = next;";
const UNBOUNDED_COLON_FIELDS = `        } else if (buffer.charCodeAt(lineStart) !== 58) {
          let colon = buffer.indexOf(":", lineStart);
          if (colon === -1 || colon > end)
            colon = end;
          let valueStart = colon + 1;
          if (valueStart < end && buffer.charCodeAt(valueStart) === 32)
            valueStart++;
          switch (colon - lineStart) {
            case 2: {
              if (buffer.startsWith("id", lineStart)) {
                const value = buffer.slice(valueStart, end);
                if (!value.includes("\\x00"))
                  id = value;
              }
              break;
            }
            case 4: {
              if (buffer.startsWith("data", lineStart)) {
                const value = valueStart < end ? buffer.slice(valueStart, end) : "";
                data = data === void 0 ? value : \`\${data}
\${value}\`;
              }
              break;
            }
            case 5: {
              if (buffer.startsWith("event", lineStart))
                event = valueStart < end ? buffer.slice(valueStart, end) : DEFAULT_EVENT;
              else if (valueStart < end && buffer.startsWith("retry", lineStart)) {
                let retry = 0, i = valueStart;
                while (i < end) {
                  const code = buffer.charCodeAt(i);
                  if (code < 48 || code > 57)
                    break;
                  retry = retry * 10 + code - 48;
                  i++;
                }
                if (i === end)
                  state.retry = retry;
              }
              break;
            }
            default:
          }
        }
`;
const UNBOUNDED_COLON = `let colon = buffer.indexOf(":", lineStart);
          if (colon === -1 || colon > end)
            colon = end;`;
const DATA_JOIN = `data = data === void 0 ? value : \`\${data}
\${value}\`;`;

const DECODER_STREAM: readonly Replacement[] = [
	[
		READER_SETUP,
		`const reader = body.pipeThrough(new TextDecoderStream).getReader(), abort = () => {
    reader.cancel(signal?.reason).catch(ignore);
  };`,
	],
	[DECODE, "buffer += chunk;"],
];

const FOR_AWAIT_DECODER_STREAM: readonly Replacement[] = [
	[
		READER_SETUP,
		"const readable = body.pipeThrough(new TextDecoderStream, { signal });",
	],
	[SIGNAL_SETUP, ""],
	[READ, "for await (const chunk of readable) {"],
	[DECODE, "buffer += chunk;"],
	[RELEASE, ""],
];

const CHAR_CODE_SCAN: readonly Replacement[] = [
	[
		LINE_END_SEARCH,
		`let scan = scanStart;
      while (!0) {
        let end = scan, next, code = 0;
        while (end < buffer.length) {
          code = buffer.charCodeAt(end);
          if (code === 10 || code === 13)
            break;
          end++;
        }
        if (end === buffer.length)
          break;
        next = end + 1;
        if (code === 13)
          if (next === buffer.length)
            skipLF = !0;
          else if (buffer.charCodeAt(next) === 10)
            next++;
        scan = next;`,
	],
];

const TRAILING_LF_DATA: readonly Replacement[] = [
	[
		DATA_JOIN,
		`data = data === void 0 ? \`\${value}
\` : \`\${data}\${value}
\`;`,
	],
	[
		"const frame = { data, event, id };",
		"const frame = { data: data.slice(0, -1), event, id };",
	],
];

const BOUNDED_COLON = `let colon = lineStart;
          while (colon < end && buffer.charCodeAt(colon) !== 58)
            colon++;`;

const PROTOTYPE = String.raw`const parseEventStream = async function* (body, state, signal) {
	const reader = body.pipeThrough(new TextDecoderStream()).getReader();
	const abort = () => {
		reader.cancel(signal.reason).catch(() => {});
	};
	signal?.addEventListener("abort", abort, { once: true });
	let buffer = "";
	let data = "";
	let event = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				signal?.throwIfAborted();
				return;
			}
			buffer += value;
			let start = 0;
			while (true) {
				let end = start;
				while (end < buffer.length) {
					const code = buffer.charCodeAt(end);
					if (code === 10 || code === 13) {
						break;
					}
					end++;
				}
				if (end === buffer.length) {
					break;
				}
				if (buffer.charCodeAt(end) === 13 && end + 1 === buffer.length) {
					break;
				}
				const line = buffer.slice(start, end);
				start = buffer.charCodeAt(end) === 13 && buffer.charCodeAt(end + 1) === 10 ? end + 2 : end + 1;
				if (line.length === 0) {
					if (data.length > 0) {
						yield { data: data.slice(0, -1), event: event || "message", id: state.lastEventId };
					}
					data = "";
					event = "";
					continue;
				}
				if (line.charCodeAt(0) === 58) {
					continue;
				}
				const colon = line.indexOf(":");
				const field = colon === -1 ? line : line.slice(0, colon);
				const raw = colon === -1 ? "" : line.slice(colon + 1);
				const fieldValue = raw.charCodeAt(0) === 32 ? raw.slice(1) : raw;
				if (field === "data") {
					data += fieldValue + "\n";
				} else if (field === "event") {
					event = fieldValue;
				} else if (field === "id") {
					if (!fieldValue.includes("\0")) {
						state.lastEventId = fieldValue;
					}
				} else if (field === "retry" && /^\d+$/.test(fieldValue)) {
					state.retry = Number(fieldValue);
				}
			}
			buffer = buffer.slice(start);
		}
	} finally {
		signal?.removeEventListener("abort", abort);
		await reader.cancel().catch(() => {});
	}
};
return parseEventStream;`;

const encoder = new TextEncoder();

const payload = (size: number, seed: number): string => {
	const words = [
		"order",
		"Montevideo",
		"portería",
		"shipped",
		"después",
		"warehouse",
		"Lucía",
		"confirmed",
	];
	let text = `{"seq":${seed},"text":"`;

	for (let i = 0; text.length < size - 2; i++) {
		text += `${words[(seed + i) % words.length]} `;
	}

	return `${text.slice(0, size - 2)}"}`;
};

const asciiPayload = (size: number, seed: number): string => {
	const text = `{"seq":${seed},"status":"shipped","sku":"T-938","note":"`;

	return `${text}${"x".repeat(Math.max(0, size - text.length - 2))}"}`;
};

const frames = (
	count: number,
	build: (i: number) => string,
	newline = "\n",
): string => {
	let text = "";

	for (let i = 0; i < count; i++) {
		text += build(i).replaceAll("\n", newline) + newline;
	}

	return text;
};

const chunked = (text: string, size: number): Uint8Array[] => {
	const bytes = encoder.encode(text);
	const chunks: Uint8Array[] = [];

	for (let i = 0; i < bytes.length; i += size) {
		chunks.push(bytes.slice(i, i + size));
	}

	return chunks;
};

const SMALL = frames(
	64,
	(i) => `id: ${i}\nevent: tick\ndata: ${asciiPayload(100, i)}\n`,
);
const LARGE = frames(8, (i) => `id: ${i}\ndata: ${payload(10_240, i)}\n`);
const CRLF = frames(
	64,
	(i) => `id: ${i}\nevent: tick\ndata: ${asciiPayload(100, i)}\n`,
	"\r\n",
);
const MULTILINE = frames(
	64,
	(i) =>
		`id: ${i}\n${Array.from({ length: 4 }, (_, line) => `data: ${asciiPayload(32, i * 4 + line)}`).join("\n")}\n`,
);

const COLON_LESS = `${"a\n".repeat(LONG_SIZE / 2)}data: end\n\n`;
const DATA_WITHOUT_COLON = `${"data\n".repeat(LONG_SIZE / 5)}\n`;

const streamOf = (chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> =>
	new ReadableStream<Uint8Array>({
		start(controller): void {
			for (const chunk of chunks) {
				controller.enqueue(chunk);
			}

			controller.close();
		},
	});

const scenario = (
	name: string,
	text: string,
	size = Number.POSITIVE_INFINITY,
	batch = BATCH,
): BenchScenario<Input> => {
	const chunks =
		size === Number.POSITIVE_INFINITY
			? [encoder.encode(text)]
			: chunked(text, size);

	return {
		inputs: (): Input[] =>
			Array.from({ length: batch }, () => ({
				body: streamOf(chunks),
				state: { lastEventId: "", retry: 3000 },
			})),
		name,
	};
};

const CONSUME = `return async (input) => {
	const frames = [];
	for await (const frame of parse(input.body, input.state)) {
		frames.push(frame);
	}
	return { frames, state: input.state };
};`;

const instances = (source: string, copy: string): Subject => {
	const consume = `const parse = (() => {\n${source}\n})();\n${CONSUME}`;

	return instancesOf(consume, copy);
};

const loadFields =
	(fields: string) =>
	(root: string, copy: string): Subject => {
		const source = sourceOf(root, FILE, "parseEventStream");
		const start = source.indexOf(FIELDS_START);
		const end = source.indexOf(FIELDS_END, start);

		if (start === -1 || end === -1) {
			throw new Error("field parsing block not found");
		}

		return instances(
			`${source.slice(0, start)}${fields}${source.slice(end)}`,
			copy,
		);
	};

const loadPatched =
	(replacements: readonly Replacement[]) =>
	(root: string, copy: string): Subject =>
		instances(
			patch(sourceOf(root, FILE, "parseEventStream"), replacements),
			copy,
		);

await runBench<Subject, Input>({
	async: true,
	check: (output) =>
		(output as Output).frames.length > 0 ? undefined : "no frames parsed",
	scenarios: [
		scenario("100 B × 64 frames, 1 chunk", SMALL),
		scenario("100 B × 64 frames, 17 B chunks", SMALL, 17),
		scenario("10 KB × 8 frames, 1 chunk", LARGE),
		scenario("10 KB × 8 frames, 4 KB chunks", LARGE, 4096),
		scenario("CRLF 100 B × 64", CRLF),
		scenario("multiline data × 64", MULTILINE),
		scenario(
			"colon-less lines, 256 KB, 1 chunk",
			COLON_LESS,
			Number.POSITIVE_INFINITY,
			LONG_BATCH,
		),
		scenario(
			"data lines without colon, 256 KB, 1 chunk",
			DATA_WITHOUT_COLON,
			Number.POSITIVE_INFINITY,
			LONG_BATCH,
		),
	],
	target: (create, current) => create(current.name),
	title: "parseEventStream",
	variants: [
		{ load: loadPatched([]), name: "current" },
		{
			decided: true,
			load: loadPatched(DECODER_STREAM),
			name: "TextDecoderStream reader",
		},
		{
			decided: true,
			load: loadPatched(FOR_AWAIT_DECODER_STREAM),
			name: "for await TextDecoderStream",
		},
		{
			decided: true,
			load: loadPatched(CHAR_CODE_SCAN),
			name: "charCodeAt line scan",
		},
		{
			decided: true,
			load: loadPatched(TRAILING_LF_DATA),
			name: "data with trailing LF",
		},
		{
			decided: true,
			load: loadFields(UNBOUNDED_COLON_FIELDS),
			name: "unbounded colon indexOf",
		},
		{
			decided: true,
			load: loadFields(
				patch(UNBOUNDED_COLON_FIELDS, [
					[UNBOUNDED_COLON, BOUNDED_COLON],
				]),
			),
			name: "bounded colon scan",
		},
		{
			decided: true,
			load: (_root, copy): Subject => instances(PROTOTYPE, copy),
			name: "prototype (line slices)",
		},
	],
});
