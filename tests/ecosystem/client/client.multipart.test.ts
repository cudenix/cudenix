import { describe, expect, it } from "bun:test";

import { Module } from "@/core/module";
import { ok } from "@/core/reply";

import { rejection } from "../../helpers/rejection";
import { schema } from "../../helpers/schema";
import { type ClientMode, serveClient } from "../../helpers/serve-client";

interface Upload {
	files?: File[];
	name: string;
	tags: string[];
}

const isUpload = (value: unknown): boolean => {
	const { files, name, tags } = value as Record<string, unknown>;

	return (
		(files === undefined ||
			(Array.isArray(files) &&
				files.every((file) => file instanceof File))) &&
		typeof name === "string" &&
		Array.isArray(tags) &&
		tags.every((tag) => typeof tag === "string")
	);
};

const uploads = schema<Upload>({ check: isUpload });

const upload = new Module().route(
	"POST",
	"/upload",
	async ({ request }) => {
		const { files = [], name, tags } = request.body;

		return ok({
			files: await Promise.all(
				files.map(async (file) => `${file.name}:${await file.text()}`),
			),
			name,
			prototype: Object.getPrototypeOf(request.body) === null,
			tags,
		});
	},
	{ validator: { request: { body: uploads } } },
);

const filesOf = (count: number): File[] =>
	Array.from({ length: count }, (_, i) => new File([`f${i}`], `f${i}.txt`));

describe.each<ClientMode>(["app", "url"])("client multipart (%s)", (mode) => {
	it.each([0, 1, 2])(
		"should deliver %p files beside string fields in the shape the schema validates",
		async (count) => {
			await using served = serveClient(mode, upload);
			const reply = await served.api.upload.post({
				body: { files: filesOf(count), name: "n", tags: ["t"] },
			});

			expect([reply.status, reply.content]).toEqual([
				200,
				{
					files: filesOf(count).map((_, i) => `f${i}.txt:f${i}`),
					name: "n",
					prototype: count > 0,
					tags: ["t"],
				},
			]);
		},
	);

	it("should drop a global content-type so that the form keeps its boundary", async () => {
		await using served = serveClient(mode, upload, {
			headers: { "content-type": "application/json" },
		});
		const reply = await served.api.upload.post({
			body: { files: filesOf(1), name: "n", tags: ["t"] },
		});

		expect(reply.status).toBe(200);
	});

	it.each<[string, Record<string, unknown>]>([
		["an object", { meta: { a: 1 } }],
		["a number", { meta: 1 }],
		["an empty array", { tags: [] }],
	])(
		"should reject %s beside a file in the call, before any request",
		async (_, fields) => {
			await using served = serveClient(mode, upload);
			const post = served.api.upload.post as (options: {
				body: unknown;
			}) => Promise<unknown>;

			uploads.inputs.length = 0;

			expect(
				await rejection(async () =>
					post({
						body: {
							files: filesOf(1),
							name: "n",
							tags: ["t"],
							...fields,
						},
					}),
				),
			).toBeInstanceOf(TypeError);
			expect(uploads.inputs).toEqual([]);
		},
	);
});
