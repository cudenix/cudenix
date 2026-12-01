export const createBuffer = (): ArrayBuffer => {
	const buffer = new ArrayBuffer(8);

	new Uint8Array(buffer).set([0, 1, 2, 3, 4, 5, 6, 7]);

	return buffer;
};
