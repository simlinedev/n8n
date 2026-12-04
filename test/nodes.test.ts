import { NodeApiError, NodeOperationError, type IDataObject } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { Simline } from '../nodes/Simline/Simline.node';
import { computeSignature } from '../nodes/Simline/helpers/signature';
import { SimlineTrigger } from '../nodes/SimlineTrigger/SimlineTrigger.node';
import { executeContext, hookContext, webhookContext, type Reply } from './fakes';

const message = (id: string, extra: IDataObject = {}) => ({
	id,
	direction: 'outbound',
	status: 'dispatched',
	contact: '+14155550123',
	body: 'Hi',
	...extra,
});

const run = (
	params: Record<string, unknown>[],
	handler: (url: string, req: IDataObject) => Reply,
	opts = {},
) => {
	const { context, calls } = executeContext(
		params,
		(req) => handler(req.url, req as unknown as IDataObject),
		opts,
	);
	return { promise: new Simline().execute.call(context), calls };
};

describe('Simline node', () => {
	it('sends a message: URL, method, body and idempotency header', async () => {
		const { promise, calls } = run(
			[
				{
					resource: 'message',
					operation: 'send',
					to: '+1 415 555 0123',
					body: 'Your order shipped',
					from: 'dev_local',
					additionalFields: { simSlot: 1, channel: 'sms', idempotencyKey: 'order-42' },
				},
			],
			() => ({ status: 202, body: message('msg_1') }),
		);
		const [items] = await promise;
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			method: 'POST',
			url: 'http://localhost:8787/v1/messages',
			json: true,
			body: {
				to: '+14155550123',
				body: 'Your order shipped',
				from: { deviceId: 'dev_local', simSlot: 1 },
			},
			headers: { Accept: 'application/json', 'Idempotency-Key': 'order-42' },
		});
		expect(items).toEqual([
			{ json: { ...message('msg_1'), idempotentReplayed: false }, pairedItem: { item: 0 } },
		]);
	});

	it('flags an idempotent replay (200)', async () => {
		const { promise } = run(
			[
				{
					resource: 'message',
					operation: 'send',
					to: '+14155550123',
					body: 'x',
					additionalFields: {},
				},
			],
			() => ({ status: 200, body: message('msg_1') }),
		);
		const [items] = await promise;
		expect(items[0]?.json.idempotentReplayed).toBe(true);
	});

	it('maps API errors to NodeApiError with the message, hint and HTTP code', async () => {
		const { promise } = run(
			[
				{
					resource: 'message',
					operation: 'send',
					to: '+14155550123',
					body: 'x',
					additionalFields: {},
				},
			],
			() => ({
				status: 409,
				body: { error: 'no_device', message: 'no paired device is connected' },
			}),
		);
		const error = await promise.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NodeApiError);
		expect((error as NodeApiError).message).toBe('no paired device is connected');
		expect((error as NodeApiError).description).toMatch(/Open the Simline app/);
		expect((error as NodeApiError).httpCode).toBe('409');
	});

	it('reports bad input as NodeOperationError without calling the API', async () => {
		const { promise, calls } = run(
			[{ resource: 'message', operation: 'send', to: '555-0123', body: 'x', additionalFields: {} }],
			() => ({ status: 500 }),
		);
		await expect(promise).rejects.toBeInstanceOf(NodeOperationError);
		expect(calls).toHaveLength(0);
	});

	it('continues on fail with the error per item', async () => {
		const { promise } = run(
			[
				{ resource: 'message', operation: 'get', messageId: 'msg_missing' },
				{ resource: 'message', operation: 'get', messageId: 'msg_ok' },
			],
			(url) =>
				url.endsWith('msg_missing')
					? { status: 404, body: { error: 'not_found', message: 'message not found' } }
					: { status: 200, body: message('msg_ok', { events: [] }) },
			{ continueOnFail: true },
		);
		const [items] = await promise;
		expect(items.map((i) => i.json)).toEqual([
			{ error: 'message not found' },
			message('msg_ok', { events: [] }),
		]);
		expect(items.map((i) => i.pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
	});

	it('pages through messages with the cursor until the limit', async () => {
		const pages: Record<string, { messages: IDataObject[]; nextCursor: string | null }> = {
			first: { messages: [message('msg_1'), message('msg_2')], nextCursor: 'c2' },
			c2: { messages: [message('msg_3'), message('msg_4')], nextCursor: 'c3' },
		};
		const { promise, calls } = run(
			[
				{
					resource: 'message',
					operation: 'getAll',
					returnAll: false,
					limit: 3,
					filters: { direction: 'inbound' },
				},
			],
			(_url, req) => ({
				status: 200,
				body: pages[((req.qs as IDataObject).cursor as string) ?? 'first'],
			}),
		);
		const [items] = await promise;
		expect(items.map((i) => i.json.id)).toEqual(['msg_1', 'msg_2', 'msg_3']);
		expect(calls.map((c) => c.qs)).toEqual([
			{ direction: 'inbound', limit: 3 },
			{ direction: 'inbound', limit: 1, cursor: 'c2' },
		]);
	});

	it('lists devices, or one item per SIM', async () => {
		const devices = {
			devices: [
				{
					id: 'dev_local',
					name: 'Pixel',
					presence: 'connected',
					sims: [{ id: 'sim_a', slot: 0, deviceId: 'dev_local' }],
				},
			],
		};
		const asDevices = run([{ resource: 'device', operation: 'getAll', output: 'devices' }], () => ({
			status: 200,
			body: devices,
		}));
		expect((await asDevices.promise)[0].map((i) => i.json.id)).toEqual(['dev_local']);
		expect(asDevices.calls[0]?.url).toBe('http://localhost:8787/v1/devices');
		const asSims = run([{ resource: 'device', operation: 'getAll', output: 'sims' }], () => ({
			status: 200,
			body: devices,
		}));
		expect((await asSims.promise)[0].map((i) => [i.json.id, i.json.deviceName])).toEqual([
			['sim_a', 'Pixel'],
		]);
	});

	it('gets a conversation (encoded contact) with its messages, and marks it read', async () => {
		const { promise, calls } = run(
			[
				{ resource: 'conversation', operation: 'get', contact: '+14155550123', returnAll: true },
				{ resource: 'conversation', operation: 'markRead', contact: '+14155550123' },
			],
			(url) =>
				url.endsWith('/read')
					? { status: 204 }
					: {
							status: 200,
							body: {
								conversation: { contact: '+14155550123', unreadCount: 1 },
								messages: [message('msg_1')],
								nextCursor: null,
							},
						},
		);
		const [items] = await promise;
		expect(calls.map((c) => [c.method, c.url])).toEqual([
			['GET', 'http://localhost:8787/v1/conversations/%2B14155550123'],
			['POST', 'http://localhost:8787/v1/conversations/%2B14155550123/read'],
		]);
		expect(items.map((i) => i.json)).toEqual([
			{ contact: '+14155550123', unreadCount: 1, messages: [message('msg_1')] },
			{ contact: '+14155550123', markedRead: true },
		]);
	});

	it('loads senders from /v1/devices', async () => {
		const { context } = executeContext([{}], () => ({
			status: 200,
			body: { devices: [{ id: 'dev_local', name: 'Pixel', sims: [] }] },
		}));
		const options = await new Simline().methods.loadOptions.getSenders.call(context as never);
		expect(options.map((o) => o.value)).toEqual(['auto', 'dev_local']);
	});
});

describe('Simline Trigger', () => {
	const trigger = new SimlineTrigger();
	const hooks = trigger.webhookMethods.default;
	const URL = 'https://n8n.example.com/webhook/abc/webhook';

	it('registers the endpoint (removing stale ones for the URL) and stores id + secret', async () => {
		const staticData: IDataObject = {};
		const { context, calls } = hookContext(
			{ events: ['message.received', 'message.failed'], options: { deviceIds: ['dev_local'] } },
			(req) => {
				if (req.method === 'GET')
					return {
						status: 200,
						body: {
							webhooks: [
								{ id: 'whk_old', url: URL },
								{ id: 'whk_other', url: 'https://x.example.com' },
							],
						},
					};
				if (req.method === 'DELETE') return { status: 204 };
				return {
					status: 201,
					body: { id: 'whk_new', url: URL, enabled: true, secret: 'whsec_abc' },
				};
			},
			staticData,
		);
		expect(await hooks.create.call(context)).toBe(true);
		expect(calls.map((c) => [c.method, c.url])).toEqual([
			['GET', 'http://localhost:8787/v1/webhooks'],
			['DELETE', 'http://localhost:8787/v1/webhooks/whk_old'],
			['POST', 'http://localhost:8787/v1/webhooks'],
		]);
		expect(calls[2]?.body).toEqual({
			url: URL,
			events: ['message.received', 'message.failed'],
			deviceIds: ['dev_local'],
			description: 'n8n: Orders',
		});
		expect(staticData).toEqual({ webhookId: 'whk_new', webhookSecret: 'whsec_abc' });
	});

	it('checks existence by id and forgets a deleted endpoint', async () => {
		const staticData: IDataObject = { webhookId: 'whk_new', webhookSecret: 'whsec_abc' };
		const live = hookContext(
			{},
			() => ({ status: 200, body: { id: 'whk_new', url: URL, enabled: true } }),
			staticData,
		);
		expect(await hooks.checkExists.call(live.context)).toBe(true);
		const gone = hookContext(
			{},
			() => ({ status: 404, body: { error: 'not_found', message: 'webhook not found' } }),
			staticData,
		);
		expect(await hooks.checkExists.call(gone.context)).toBe(false);
		expect(staticData).toEqual({});
		expect(await hooks.checkExists.call(gone.context)).toBe(false);
	});

	it('deregisters on deactivate, tolerating an endpoint that is already gone', async () => {
		const staticData: IDataObject = { webhookId: 'whk_new', webhookSecret: 'whsec_abc' };
		const { context, calls } = hookContext({}, () => ({ status: 404 }), staticData);
		expect(await hooks.delete.call(context)).toBe(true);
		expect(calls.map((c) => [c.method, c.url])).toEqual([
			['DELETE', 'http://localhost:8787/v1/webhooks/whk_new'],
		]);
		expect(staticData).toEqual({});
	});

	it('surfaces API errors on create (e.g. a key without both scopes)', async () => {
		const { context } = hookContext(
			{ events: ['message.received'] },
			() => ({
				status: 403,
				body: {
					error: 'forbidden',
					message: 'webhooks need an API key with the read and send scopes',
				},
			}),
			{},
		);
		await expect(hooks.create.call(context)).rejects.toThrow(/read and send scopes/);
	});

	const event = JSON.stringify({
		id: 'evt_1',
		type: 'message.received',
		createdAt: '2026-11-28T00:55:50.700Z',
		data: { id: 'msg_9', direction: 'inbound', contact: '+14155550123', body: 'STOP? no, café ☕' },
	});
	const signed = (body: string, secret = 'whsec_abc', t = Math.floor(Date.now() / 1000)) => ({
		'simline-signature': `t=${t},v1=${computeSignature(secret, t, body)}`,
	});

	it('emits verified events', async () => {
		const { context, response } = webhookContext({
			staticData: { webhookId: 'whk_new', webhookSecret: 'whsec_abc' },
			rawBody: event,
			headers: signed(event),
		});
		const result = await trigger.webhook.call(context);
		expect(result.workflowData?.[0]?.[0]?.json).toEqual(JSON.parse(event));
		expect(response.statusCode).toBe(200);
	});

	it('answers 401 to bad, stale or missing signatures and runs nothing', async () => {
		for (const headers of [
			signed(event, 'whsec_wrong'),
			signed(event, 'whsec_abc', Math.floor(Date.now() / 1000) - 3600),
			{} as Record<string, string>,
		]) {
			const { context, response } = webhookContext({
				staticData: { webhookId: 'whk_new', webhookSecret: 'whsec_abc' },
				rawBody: event,
				headers,
			});
			expect(await trigger.webhook.call(context)).toEqual({ noWebhookResponse: true });
			expect(response).toEqual({ statusCode: 401, body: { error: 'invalid_signature' } });
		}
		const noSecret = webhookContext({ staticData: {}, rawBody: event, headers: signed(event) });
		expect(await trigger.webhook.call(noSecret.context)).toEqual({ noWebhookResponse: true });
		expect(noSecret.response.statusCode).toBe(401);
	});

	it('acknowledges dashboard test events without running, unless asked to', async () => {
		const test = JSON.stringify({
			id: 'evt_t',
			type: 'webhook.test',
			createdAt: '2026-11-28T00:00:00Z',
			data: {},
		});
		const staticData = { webhookId: 'whk_new', webhookSecret: 'whsec_abc' };
		const ignored = webhookContext({ staticData, rawBody: test, headers: signed(test) });
		expect(await trigger.webhook.call(ignored.context)).toEqual({ noWebhookResponse: true });
		expect(ignored.response).toEqual({
			statusCode: 200,
			body: { ok: true, ignored: 'webhook.test' },
		});
		const emitted = webhookContext({
			staticData,
			rawBody: test,
			headers: signed(test),
			params: { options: { emitTestEvents: true } },
		});
		expect((await trigger.webhook.call(emitted.context)).workflowData?.[0]?.[0]?.json.type).toBe(
			'webhook.test',
		);
	});
});
