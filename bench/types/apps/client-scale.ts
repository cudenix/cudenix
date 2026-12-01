import { Cudenix } from "@/core/cudenix";
import { client } from "@/ecosystem/client/client";

import { root } from "./scale";

const api = client(new Cudenix(root));

export const calls = async () => ({
	g0: await api.r0.a0[":id"].get({ params: { id: "1" } }),
	g1: await api.r1.a0[":id"].get({ params: { id: "1" } }),
	g2: await api.r2.a0[":id"].get({ params: { id: "1" } }),
	g3: await api.r3.a0[":id"].get({ params: { id: "1" } }),
	g4: await api.r4.a0[":id"].get({ params: { id: "1" } }),
	g5: await api.r5.a0[":id"].get({ params: { id: "1" } }),
	g6: await api.r6.a0[":id"].get({ params: { id: "1" } }),
	g7: await api.r7.a0[":id"].get({ params: { id: "1" } }),
	p0: await api.r0.a1.post({ body: { n1: 1 } }),
	p1: await api.r1.a1.post({ body: { n1: 1 } }),
	p2: await api.r2.a1.post({ body: { n1: 1 } }),
	p3: await api.r3.a1.post({ body: { n1: 1 } }),
	p4: await api.r4.a1.post({ body: { n1: 1 } }),
	p5: await api.r5.a1.post({ body: { n1: 1 } }),
	p6: await api.r6.a1.post({ body: { n1: 1 } }),
	p7: await api.r7.a1.post({ body: { n1: 1 } }),
});

export interface Usages {
	calls: Awaited<ReturnType<typeof calls>>;
}
