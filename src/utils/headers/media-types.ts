export const EVENT_STREAM = /^text\/event-stream[\t ]*(?:[,;]|$)/i;

export const JSON_MEDIA_TYPE = /^application\/json[\t ]*(?:[,;]|$)/i;

export const JSON_SUFFIX_MEDIA_TYPE = /^[^\t ,;]*\+json[\t ]*(?:[,;]|$)/iu;

export const MULTIPART_MEDIA_TYPE = /^multipart\/form-data[\t ]*(?:[,;]|$)/i;

export const TEXT_MEDIA_TYPE = /^text\//i;

export const TEXT_PLAIN_TYPE = "text/plain;charset=utf-8";

export const URLENCODED_MEDIA_TYPE =
	/^application\/x-www-form-urlencoded[\t ]*(?:[,;]|$)/i;
