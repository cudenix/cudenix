export const collectFrames = async (stream: unknown): Promise<unknown[]> => {
	const frames: unknown[] = [];

	for await (const frame of stream as AsyncIterable<unknown>) {
		frames.push(frame);
	}

	return frames;
};
