import { describe, expectTypeOf, it } from "bun:test";

import type {
	ErrorStatus,
	NullBodyStatus,
	SuccessStatus,
} from "@/utils/types/http-status";

describe("ErrorStatus", () => {
	it("should be exactly the registered 4xx and 5xx codes", () => {
		expectTypeOf<ErrorStatus>().toEqualTypeOf<
			| 400
			| 401
			| 402
			| 403
			| 404
			| 405
			| 406
			| 407
			| 408
			| 409
			| 410
			| 411
			| 412
			| 413
			| 414
			| 415
			| 416
			| 417
			| 418
			| 421
			| 422
			| 423
			| 424
			| 425
			| 426
			| 428
			| 429
			| 431
			| 451
			| 500
			| 501
			| 502
			| 503
			| 504
			| 505
			| 506
			| 507
			| 508
			| 510
			| 511
		>();
	});

	it("should reject unregistered codes and plain numbers", () => {
		expectTypeOf<419>().not.toExtend<ErrorStatus>();
		expectTypeOf<599>().not.toExtend<ErrorStatus>();
		expectTypeOf<number>().not.toExtend<ErrorStatus>();
	});
});

describe("SuccessStatus", () => {
	it("should be exactly the registered 2xx and 3xx codes", () => {
		expectTypeOf<SuccessStatus>().toEqualTypeOf<
			| 200
			| 201
			| 202
			| 203
			| 204
			| 205
			| 206
			| 207
			| 208
			| 226
			| 300
			| 301
			| 302
			| 303
			| 304
			| 305
			| 307
			| 308
		>();
	});

	it("should leave out every 1xx code", () => {
		expectTypeOf<100>().not.toExtend<SuccessStatus>();
		expectTypeOf<101>().not.toExtend<SuccessStatus>();
		expectTypeOf<103>().not.toExtend<SuccessStatus>();
		expectTypeOf<100 | 101 | 102 | 103>().not.toExtend<
			ErrorStatus | SuccessStatus
		>();
	});

	it("should not overlap with ErrorStatus", () => {
		expectTypeOf<Extract<SuccessStatus, ErrorStatus>>().toBeNever();
	});
});

describe("NullBodyStatus", () => {
	it("should be the success codes that carry no content", () => {
		expectTypeOf<NullBodyStatus>().toEqualTypeOf<204 | 205 | 304>();
		expectTypeOf<NullBodyStatus>().toExtend<SuccessStatus>();
	});
});
