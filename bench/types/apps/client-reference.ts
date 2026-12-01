import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import { client } from "@/ecosystem/client/client";

import { app, extras, probes } from "./reference";

export const api = client(app);
const headers = { authorization: "secret" };

export const calls = async () => ({
	created: await api.users.post({ body: { age: 1, name: "a" }, headers }),
	deleted: await api.users[":id"].delete({ headers, params: { id: "1" } }),
	file: await api.users[":id"].posts.files["...path"].get({
		headers,
		params: { id: "1", path: ["a", "b"] },
	}),
	health: await api.health.get(),
	list: await api.users.get({ headers, query: { limit: "1" } }),
	one: await api.users[":id"].get({ headers, params: { id: "1" } }),
	optional: await api.optional[":a?"].get(),
	patched: await api.users[":id"].patch({
		body: { name: "b" },
		headers,
		params: { id: "1" },
		query: { dry: "true" },
	}),
	post: await api.users[":id"].posts[":postId"].get({
		headers,
		params: { id: "1", postId: "2" },
	}),
	posts: await api.users[":id"].posts.get({ headers, params: { id: "1" } }),
	search: await api.search.query(),
});

const members = new Module().route("GET", "/members", () => ok(["m"]));
const orgsApi = client(
	new Cudenix(
		new Module().use(new Module({ prefix: "/orgs/:org" }).use(members)),
	),
);
const probeApi = client(new Cudenix(probes));
const extrasApi = client<Cudenix<typeof extras>>("http://localhost");
const extraHeaders = { "x-tenant": "t" };
const sameSlotHeaders = { "x-tenant": "t", "x-trace": "t" };

export const extraCalls = async () => ({
	cookie: await extrasApi.extras.cookie.get({
		cookies: { session: "s" },
		headers: extraHeaders,
	}),
	orgs: await orgsApi.orgs[":org"].members.get({ params: { org: "acme" } }),
	probe: await probeApi.probe[":id"][":slot?"]["...rest"].post({
		body: { a: 1, c: undefined },
		headers,
		params: { id: "1", rest: ["a"] },
		query: { page: "1" },
	}),
	sameSlot: await extrasApi.extras["same-slot"].get({
		headers: sameSlotHeaders,
	}),
	static: await extrasApi.extras.static.get({ headers: extraHeaders }),
	upload: await extrasApi.extras.upload.post({
		body: { file: new File([], "a") },
		headers: extraHeaders,
	}),
});

export const reads = async () => {
	const result = await calls();
	const extra = await extraCalls();

	return [
		result.created.success
			? result.created.content.age
			: result.created.status,
		result.file.success ? result.file.content[0] : result.file.content,
		result.list.success
			? result.list.content[0]?.name
			: result.list.content,
		result.one.success ? result.one.content.id : result.one.content,
		result.patched.success
			? result.patched.content.name
			: result.patched.content,
		result.post.success ? result.post.content.post : result.post.content,
		extra.cookie.success
			? extra.cookie.content.session
			: extra.cookie.content,
		extra.probe.success
			? extra.probe.content.store.user.flags[0]
			: extra.probe.content,
		extra.sameSlot.success
			? extra.sameSlot.content.headers["x-trace"]
			: extra.sameSlot.status,
		extra.static.success
			? extra.static.content.value[2]
			: extra.static.content,
		extra.upload.success ? extra.upload.content.size : extra.upload.content,
	] as const;
};

export interface Usages {
	api: typeof api;
	calls: Awaited<ReturnType<typeof calls>>;
	extraCalls: Awaited<ReturnType<typeof extraCalls>>;
	extrasApi: typeof extrasApi;
	orgsApi: typeof orgsApi;
	probeApi: typeof probeApi;
	reads: Awaited<ReturnType<typeof reads>>;
}
