const BLOB_PROTOTYPE = Blob.prototype;

// Bun.file(path) is the only Blob with a name and Blob's own prototype that is not a File: an S3File has its own prototype, a descriptor file has no name
export const isPathFile = (content: unknown): content is Bun.BunFile =>
	content instanceof Blob &&
	typeof (content as Bun.BunFile).name === "string" &&
	Object.getPrototypeOf(content) === BLOB_PROTOTYPE &&
	!(content instanceof File);
