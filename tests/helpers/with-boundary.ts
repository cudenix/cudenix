import type { AnyModule } from "@/core/module";
import { fail } from "@/core/reply";

export const withBoundary = (
	module: AnyModule,
	caught: unknown[] = [],
): AnyModule =>
	module.middleware(async (_, next) => {
		try {
			return await next();
		} catch (error) {
			caught.push(error);

			return fail("boom", { status: 500 });
		}
	});
