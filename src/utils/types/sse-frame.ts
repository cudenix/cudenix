export type AnySSEFrame = SSEFrame<unknown, string>;

export type SSEEventName<Frame> = Frame extends unknown
	? "event" extends keyof Frame
		? Exclude<Frame["event" & keyof Frame], undefined>
		: never
	: never;

export interface SSEFrame<Data = unknown, Event extends string = "message"> {
	data: Data;
	event?: Event | undefined;
	id?: string | undefined;
	retry?: number | undefined;
}
