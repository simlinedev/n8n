/**
 * Pure request builders for the Simline REST API v1 (https://simline.dev/docs/reference/).
 * Kept free of n8n runtime calls so they can be unit-tested.
 */
import type { IDataObject } from 'n8n-workflow';

export const DEFAULT_BASE_URL = 'https://api.simline.dev';

/** API page size limits (`limit` 1-100 on every list endpoint). */
export const MAX_PAGE_SIZE = 100;

export type Channel = 'sms' | 'imessage' | 'sms_or_imessage';

/** What `POST /v1/messages` takes as `from`. */
export type FromValue = string | { deviceId: string; simSlot: number };

/** The credential's base URL without a trailing slash; the default when empty. */
export function normalizeBaseUrl(raw: unknown): string {
	const value = typeof raw === 'string' ? raw.trim() : '';
	return (value === '' ? DEFAULT_BASE_URL : value).replace(/\/+$/, '');
}

/**
 * The node's "From" value (and optional SIM slot) as the API's `from`:
 * - empty or `auto` → omitted (the API picks a phone),
 * - `dev_…` with a SIM slot → `{ deviceId, simSlot }` (reply on the SIM a text arrived on),
 * - anything else (`sim_…`, `dev_…`, a SIM's phone number) → passed through.
 */
export function buildFrom(
	from: string | undefined,
	simSlot?: number | null,
): FromValue | undefined {
	const value = (from ?? '').trim();
	const hasSlot = typeof simSlot === 'number' && Number.isInteger(simSlot) && simSlot >= 0;
	if (value === '' || value === 'auto') {
		if (hasSlot) throw new Error('"SIM Slot" needs "From" set to a device (dev_…)');
		return undefined;
	}
	if (hasSlot) {
		if (!value.startsWith('dev_'))
			throw new Error('"SIM Slot" can only be combined with a device ID (dev_…) in "From"');
		return { deviceId: value, simSlot: simSlot as number };
	}
	return value;
}

/** E.164 with the formatting people type (spaces, dashes, dots, brackets) removed. */
export function normalizePhoneNumber(raw: string): string {
	const trimmed = raw.trim();
	const cleaned = trimmed.replace(/[\s().-]/g, '');
	return cleaned.startsWith('00') ? `+${cleaned.slice(2)}` : cleaned;
}

export interface SendMessageInput {
	readonly to: string;
	readonly body: string;
	readonly from?: string;
	readonly simSlot?: number | null;
	readonly channel?: Channel;
	readonly idempotencyKey?: string;
}

export interface SendMessageRequest {
	readonly body: IDataObject;
	readonly headers: Record<string, string>;
}

/** `POST /v1/messages` body and headers. */
export function buildSendMessageRequest(input: SendMessageInput): SendMessageRequest {
	const to = normalizePhoneNumber(input.to);
	if (!/^\+[1-9]\d{6,14}$/.test(to)) {
		throw new Error(
			`"To" must be a phone number in international format, like +14155550123 (got "${input.to}")`,
		);
	}
	if (input.body === '') throw new Error('"Message" is empty');

	const body: IDataObject = { to, body: input.body };
	const from = buildFrom(input.from, input.simSlot);
	if (from !== undefined) body.from = from as IDataObject | string;
	if (input.channel !== undefined && input.channel !== 'sms') body.channel = input.channel;

	const headers: Record<string, string> = {};
	const key = (input.idempotencyKey ?? '').trim();
	if (key !== '') {
		if (key.length > 255) throw new Error('"Idempotency Key" can be at most 255 characters');
		// The API accepts it as a header or a body field; the header is what the docs show.
		headers['Idempotency-Key'] = key;
	}
	return { body, headers };
}

export interface MessageFilters {
	readonly contact?: string;
	readonly status?: string;
	readonly direction?: string;
	readonly deviceId?: string;
}

/** Query string for `GET /v1/messages` (empty filters dropped). */
export function buildMessageListQuery(filters: MessageFilters): IDataObject {
	const qs: IDataObject = {};
	if (filters.contact) qs.contact = normalizePhoneNumber(filters.contact);
	if (filters.status) qs.status = filters.status;
	if (filters.direction) qs.direction = filters.direction;
	if (filters.deviceId) qs.deviceId = filters.deviceId.trim();
	return qs;
}

/**
 * `/v1/conversations/{contact}` path segment. Phone numbers are normalised; alphanumeric
 * senders (inbound only) are kept. `+` must be encoded (`%2B`).
 */
export function contactPath(contact: string, suffix = ''): string {
	const trimmed = contact.trim();
	if (trimmed === '') throw new Error('"Contact" is empty');
	const value = /^[+\d\s().-]+$/.test(trimmed) ? normalizePhoneNumber(trimmed) : trimmed;
	return `/v1/conversations/${encodeURIComponent(value)}${suffix}`;
}

export function messagePath(id: string): string {
	const trimmed = id.trim();
	if (trimmed === '') throw new Error('"Message ID" is empty');
	return `/v1/messages/${encodeURIComponent(trimmed)}`;
}

/** Page size for one request: what is still needed, capped at the API maximum. */
export function pageSize(remaining: number | undefined): number {
	if (remaining === undefined) return MAX_PAGE_SIZE;
	return Math.max(1, Math.min(MAX_PAGE_SIZE, remaining));
}

/** Webhook event types an endpoint can subscribe to (`POST /v1/webhooks`). */
export const WEBHOOK_EVENTS = [
	'message.received',
	'message.sent',
	'message.delivered',
	'message.failed',
	'device.online',
	'device.offline',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** `POST /v1/webhooks` body for the trigger. */
export function buildCreateWebhookBody(input: {
	readonly url: string;
	readonly events: readonly string[];
	readonly deviceIds?: readonly string[];
	readonly description?: string;
}): IDataObject {
	const events = [...new Set(input.events)].filter((e): e is WebhookEvent =>
		(WEBHOOK_EVENTS as readonly string[]).includes(e),
	);
	if (events.length === 0) throw new Error('Choose at least one event');
	const body: IDataObject = { url: input.url, events };
	const deviceIds = [
		...new Set((input.deviceIds ?? []).map((d) => d.trim()).filter((d) => d !== '')),
	];
	if (deviceIds.length > 0) body.deviceIds = deviceIds;
	if (input.description) body.description = input.description.slice(0, 200);
	return body;
}
