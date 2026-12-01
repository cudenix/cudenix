import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import { client } from "@/ecosystem/client/client";

const module = new Module({ prefix: "/api" })
	.store(() => ({ s0: 0 }))
	.store(() => ({ s1: 1 }))
	.store(() => ({ s2: 2 }))
	.store(() => ({ s3: 3 }))
	.store(() => ({ s4: 4 }))
	.store(() => ({ s5: 5 }))
	.store(() => ({ s6: 6 }))
	.store(() => ({ s7: 7 }))
	.store(() => ({ s8: 8 }))
	.store(() => ({ s9: 9 }))
	.store(() => ({ s10: 10 }))
	.store(() => ({ s11: 11 }))
	.store(() => ({ s12: 12 }))
	.store(() => ({ s13: 13 }))
	.store(() => ({ s14: 14 }))
	.store(() => ({ s15: 15 }))
	.store(() => ({ s16: 16 }))
	.store(() => ({ s17: 17 }))
	.store(() => ({ s18: 18 }))
	.store(() => ({ s19: 19 }))
	.store(() => ({ s20: 20 }))
	.store(() => ({ s21: 21 }))
	.store(() => ({ s22: 22 }))
	.store(() => ({ s23: 23 }))
	.store(() => ({ s24: 24 }))
	.store(() => ({ s25: 25 }))
	.store(() => ({ s26: 26 }))
	.store(() => ({ s27: 27 }))
	.store(() => ({ s28: 28 }))
	.store(() => ({ s29: 29 }))
	.store(() => ({ s30: 30 }))
	.store(() => ({ s31: 31 }))
	.store(() => ({ s32: 32 }))
	.store(() => ({ s33: 33 }))
	.store(() => ({ s34: 34 }))
	.store(() => ({ s35: 35 }))
	.store(() => ({ s36: 36 }))
	.store(() => ({ s37: 37 }))
	.store(() => ({ s38: 38 }))
	.store(() => ({ s39: 39 }))
	.route("GET", "/all", ({ store }) => ok(store.s0 + store.s39));

const api = client(new Cudenix(module));

const calls = async () => api.api.all.get();

export interface Usages {
	calls: Awaited<ReturnType<typeof calls>>;
}
