import { describe, expect, it } from 'vitest';

import { senderOptions, simItems, type ApiDevice } from '../nodes/Simline/helpers/devices';
import { simlineErrorDetails } from '../nodes/Simline/helpers/errors';
import {
	buildCreateWebhookBody,
	buildFrom,
	buildMessageListQuery,
	buildSendMessageRequest,
	contactPath,
	messagePath,
	normalizeBaseUrl,
	pageSize,
} from '../nodes/Simline/helpers/request';

describe('request building', () => {
	it('builds a minimal send: E.164 to, body, no from/channel/headers', () => {
		expect(buildSendMessageRequest({ to: '+1 (415) 555-0123', body: 'Hi', from: 'auto' })).toEqual({
			body: { to: '+14155550123', body: 'Hi' },
			headers: {},
		});
	});

	it('passes from, channel and the idempotency key header', () => {
		expect(
			buildSendMessageRequest({
				to: '0033600000042',
				body: 'Votre commande est prête.',
				from: 'sim_ZpQ6n8L6vLf52821DadJoQ',
				channel: 'sms_or_imessage',
				idempotencyKey: ' order-42 ',
			}),
		).toEqual({
			body: {
				to: '+33600000042',
				body: 'Votre commande est prête.',
				from: 'sim_ZpQ6n8L6vLf52821DadJoQ',
				channel: 'sms_or_imessage',
			},
			headers: { 'Idempotency-Key': 'order-42' },
		});
	});

	it('omits channel when it is the default sms', () => {
		expect(
			buildSendMessageRequest({ to: '+14155550123', body: 'x', channel: 'sms' }).body,
		).not.toHaveProperty('channel');
	});

	it('refuses numbers that are not E.164 and empty bodies', () => {
		expect(() => buildSendMessageRequest({ to: '415-555-0123', body: 'x' })).toThrow(
			/international format/,
		);
		expect(() => buildSendMessageRequest({ to: '+14155550123', body: '' })).toThrow(/empty/);
		expect(() =>
			buildSendMessageRequest({ to: '+14155550123', body: 'x', idempotencyKey: 'k'.repeat(256) }),
		).toThrow(/255/);
	});

	it('turns from + SIM slot into the API from value', () => {
		expect(buildFrom(undefined)).toBeUndefined();
		expect(buildFrom('auto')).toBeUndefined();
		expect(buildFrom('  dev_local ')).toBe('dev_local');
		expect(buildFrom('+33 6 00 00 00 01')).toBe('+33 6 00 00 00 01');
		expect(buildFrom('dev_local', 1)).toEqual({ deviceId: 'dev_local', simSlot: 1 });
		expect(() => buildFrom('auto', 1)).toThrow(/device/);
		expect(() => buildFrom('sim_abc', 0)).toThrow(/device ID/);
	});

	it('builds list queries and paths', () => {
		expect(buildMessageListQuery({})).toEqual({});
		expect(
			buildMessageListQuery({
				contact: '+1 415 555 0123',
				direction: 'inbound',
				status: '',
				deviceId: 'dev_x',
			}),
		).toEqual({ contact: '+14155550123', direction: 'inbound', deviceId: 'dev_x' });
		expect(contactPath('+1 415 555 0123')).toBe('/v1/conversations/%2B14155550123');
		expect(contactPath('+14155550123', '/read')).toBe('/v1/conversations/%2B14155550123/read');
		expect(contactPath('MyBank')).toBe('/v1/conversations/MyBank');
		expect(messagePath(' msg_01 ')).toBe('/v1/messages/msg_01');
		expect(() => contactPath(' ')).toThrow();
	});

	it('normalises the base URL and page sizes', () => {
		expect(normalizeBaseUrl(undefined)).toBe('https://api.simline.dev');
		expect(normalizeBaseUrl('')).toBe('https://api.simline.dev');
		expect(normalizeBaseUrl('http://localhost:8787//')).toBe('http://localhost:8787');
		expect(pageSize(undefined)).toBe(100);
		expect(pageSize(30)).toBe(30);
		expect(pageSize(500)).toBe(100);
		expect(pageSize(0)).toBe(1);
	});

	it('builds the webhook body: known events only, deduped device filter', () => {
		expect(
			buildCreateWebhookBody({
				url: 'https://n8n.example.com/webhook/abc/webhook',
				events: ['message.received', 'message.received', 'message.delivered', 'nope'],
				deviceIds: ['dev_a', ' dev_a', ''],
				description: 'n8n: Orders',
			}),
		).toEqual({
			url: 'https://n8n.example.com/webhook/abc/webhook',
			events: ['message.received', 'message.delivered'],
			deviceIds: ['dev_a'],
			description: 'n8n: Orders',
		});
		expect(() => buildCreateWebhookBody({ url: 'https://x.example.com', events: [] })).toThrow(
			/at least one/,
		);
	});
});

describe('error mapping', () => {
	it('keeps the API message and adds a hint and the code', () => {
		const details = simlineErrorDetails(409, {
			error: 'no_device',
			message: 'no paired device can send',
		});
		expect(details.message).toBe('no paired device can send');
		expect(details.httpCode).toBe('409');
		expect(details.code).toBe('no_device');
		expect(details.description).toMatch(/Open the Simline app/);
		expect(details.description).toMatch(/no_device/);
	});

	it('handles 401 without a body, string bodies, extras and 5xx', () => {
		expect(simlineErrorDetails(401, undefined)).toMatchObject({
			code: 'unauthorized',
			message: 'Simline API error (HTTP 401)',
		});
		expect(simlineErrorDetails(401, undefined).description).toMatch(/API key/);
		expect(
			simlineErrorDetails(
				429,
				JSON.stringify({
					error: 'ramp_limit',
					message: 'Daily ramp',
					liftsAt: '2026-12-04T00:00:00Z',
				}),
			).description,
		).toMatch(/lifts at 2026-12-04T00:00:00Z/);
		expect(
			simlineErrorDetails(403, {
				error: 'workspace_suspended',
				message: 'Suspended',
				supportEmail: 'support@simline.dev',
			}).description,
		).toMatch(/support@simline\.dev/);
		const fiveHundred = simlineErrorDetails(502, '<html>bad gateway</html>');
		expect(fiveHundred).toMatchObject({
			message: 'The Simline API had a problem',
			code: null,
			httpCode: '502',
		});
		expect(fiveHundred.description).toMatch(/Try again/);
		expect(simlineErrorDetails(418, { error: 'teapot', message: 'short and stout' })).toMatchObject(
			{
				message: 'short and stout',
				description: '(Simline error code: teapot)',
			},
		);
	});
});

describe('devices', () => {
	const devices: ApiDevice[] = [
		{
			id: 'dev_local',
			name: 'Pixel 8',
			platform: 'android',
			presence: 'connected',
			sims: [
				{
					id: 'sim_a',
					deviceId: 'dev_local',
					slot: 0,
					carrier: 'Verizon',
					label: 'Personal',
					phoneNumber: '+33600000001',
					isDefaultSender: false,
					sendingEnabled: false,
					present: true,
				},
				{
					id: 'sim_b',
					deviceId: 'dev_local',
					slot: 1,
					carrier: 'T-Mobile',
					label: null,
					phoneNumber: null,
					isDefaultSender: true,
					sendingEnabled: true,
					present: true,
				},
			],
		},
	];

	it('lists automatic, each device and each SIM as senders', () => {
		expect(senderOptions(devices).map((o) => [o.name, o.value])).toEqual([
			['Automatic', 'auto'],
			['Pixel 8 (default SIM)', 'dev_local'],
			['Pixel 8: Personal · +33600000001 (sending off)', 'sim_a'],
			['Pixel 8: T-Mobile (slot 2) (default)', 'sim_b'],
		]);
		expect(senderOptions([])).toHaveLength(1);
	});

	it('flattens to one item per SIM', () => {
		expect(simItems(devices).map((s) => [s.id, s.deviceName, s.devicePresence])).toEqual([
			['sim_a', 'Pixel 8', 'connected'],
			['sim_b', 'Pixel 8', 'connected'],
		]);
	});
});
