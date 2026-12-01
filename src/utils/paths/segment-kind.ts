export const PLAIN_SEGMENT = /^[\w.~-]+$/u;

export const isStaticSegment = (segment: string): boolean =>
	!segment.startsWith(":") && !segment.startsWith("...");

export const isKeyableSegment = (segment: string | undefined): boolean =>
	segment === undefined ||
	(isStaticSegment(segment) && PLAIN_SEGMENT.test(segment));
