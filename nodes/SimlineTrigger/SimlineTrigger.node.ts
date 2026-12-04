import type {
	IDataObject,
	IHookFunctions,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import type { ApiDevice } from '../Simline/helpers/devices';
import { buildCreateWebhookBody } from '../Simline/helpers/request';
import { SIGNATURE_HEADER, verifySignature } from '../Simline/helpers/signature';
import { simlineApiRequest, simlineApiRequestJson } from '../Simline/transport';

interface WebhookStaticData {
	webhookId?: string;
	webhookSecret?: string;
}

interface ApiWebhook {
	id: string;
	url: string;
	enabled: boolean;
	events: string[];
	secret?: string;
}

const TEST_EVENT = 'webhook.test';

/** Simline signs the exact bytes it sent; n8n keeps them as `rawBody`. */
function rawBodyOf(context: IWebhookFunctions): string {
	const raw = (context.getRequestObject() as { rawBody?: unknown }).rawBody;
	if (Buffer.isBuffer(raw)) return raw.toString('utf8');
	if (typeof raw === 'string') return raw;
	// Fallback: Simline sends JSON.stringify(payload), which re-serialising reproduces.
	return JSON.stringify(context.getBodyData());
}

export class SimlineTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Simline Trigger',
		name: 'simlineTrigger',
		icon: { light: 'file:../../icons/simline.svg', dark: 'file:../../icons/simline.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when a text arrives or a sent text changes status',
		defaults: { name: 'Simline Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'simlineApi', required: true }],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				options: [
					{
						name: 'Device Offline',
						value: 'device.offline',
						description: 'A phone became unreachable or was unpaired',
					},
					{
						name: 'Device Online',
						value: 'device.online',
						description: 'A phone came back online',
					},
					{
						name: 'Message Delivered',
						value: 'message.delivered',
						description: 'The carrier confirmed delivery of a sent text',
					},
					{
						name: 'Message Failed',
						value: 'message.failed',
						description: 'A sent text failed',
					},
					{
						name: 'Message Received',
						value: 'message.received',
						description: 'A text arrived on one of your phones',
					},
					{
						name: 'Message Sent',
						value: 'message.sent',
						description: 'A text left the phone',
					},
				],
				default: ['message.received'],
				description:
					'Status changes of sent texts are Message Sent, Message Delivered and Message Failed. An iPhone through Simline for Mac never reports Delivered.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Device Names or IDs',
						name: 'deviceIds',
						type: 'multiOptions',
						typeOptions: { loadOptionsMethod: 'getDevices' },
						default: [],
						description:
							'Only events from these phones (all phones when empty). Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
					{
						displayName: 'Emit Test Events',
						name: 'emitTestEvents',
						type: 'boolean',
						default: false,
						description:
							'Whether to also start the workflow for the "Send test event" button in the Simline dashboard (type webhook.test)',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: {
			async getDevices(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const { devices } = await simlineApiRequestJson.call<
					ILoadOptionsFunctions,
					[{ method: 'GET'; path: string }],
					Promise<{ devices: ApiDevice[] }>
				>(this, { method: 'GET', path: '/v1/devices' });
				return (devices ?? []).map((d) => ({ name: d.name, value: d.id, description: d.id }));
			},
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as WebhookStaticData;
				if (data.webhookId === undefined || data.webhookSecret === undefined) return false;
				const response = await simlineApiRequest.call(this, {
					method: 'GET',
					path: `/v1/webhooks/${encodeURIComponent(data.webhookId)}`,
					allowStatuses: [404],
				});
				const webhook = response.body as ApiWebhook | null;
				if (response.statusCode === 404 || webhook === null) {
					delete data.webhookId;
					delete data.webhookSecret;
					return false;
				}
				return webhook.url === this.getNodeWebhookUrl('default') && webhook.enabled;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default');
				if (url === undefined)
					throw new NodeOperationError(this.getNode(), 'n8n did not provide a webhook URL');
				const events = this.getNodeParameter('events', []) as string[];
				const options = this.getNodeParameter('options', {}) as { deviceIds?: string[] };

				// Endpoints left behind for this URL (an earlier activation whose secret is lost)
				// would deliver unverifiable duplicates: remove them first.
				const { webhooks } = await simlineApiRequestJson.call<
					IHookFunctions,
					[{ method: 'GET'; path: string }],
					Promise<{ webhooks: ApiWebhook[] }>
				>(this, { method: 'GET', path: '/v1/webhooks' });
				for (const stale of (webhooks ?? []).filter((w) => w.url === url)) {
					await simlineApiRequest.call(this, {
						method: 'DELETE',
						path: `/v1/webhooks/${encodeURIComponent(stale.id)}`,
						allowStatuses: [404],
					});
				}

				let body: IDataObject;
				try {
					body = buildCreateWebhookBody({
						url,
						events,
						deviceIds: options.deviceIds,
						description: `n8n: ${this.getWorkflow().name ?? this.getWorkflow().id ?? 'workflow'}`,
					});
				} catch (error) {
					throw new NodeOperationError(this.getNode(), (error as Error).message);
				}
				const created = await simlineApiRequestJson.call<
					IHookFunctions,
					[{ method: 'POST'; path: string; body: IDataObject }],
					Promise<ApiWebhook>
				>(this, { method: 'POST', path: '/v1/webhooks', body });
				if (typeof created.id !== 'string' || typeof created.secret !== 'string') {
					throw new NodeOperationError(
						this.getNode(),
						'Simline did not return the webhook ID and secret',
					);
				}
				const data = this.getWorkflowStaticData('node') as WebhookStaticData;
				data.webhookId = created.id;
				data.webhookSecret = created.secret;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as WebhookStaticData;
				if (data.webhookId !== undefined) {
					// 404: already removed (by hand in the dashboard, or with the workspace).
					await simlineApiRequest.call(this, {
						method: 'DELETE',
						path: `/v1/webhooks/${encodeURIComponent(data.webhookId)}`,
						allowStatuses: [404],
					});
				}
				delete data.webhookId;
				delete data.webhookSecret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const data = this.getWorkflowStaticData('node') as WebhookStaticData;
		const res = this.getResponseObject();
		const header = this.getHeaderData()[SIGNATURE_HEADER];
		const signature = Array.isArray(header) ? header.join(',') : header;

		const secret = data.webhookSecret;
		const verified =
			secret !== undefined &&
			verifySignature(secret, signature, rawBodyOf(this), Math.floor(Date.now() / 1000)).ok;
		if (!verified) {
			res.status(401).json({ error: 'invalid_signature' });
			return { noWebhookResponse: true };
		}

		const payload = this.getBodyData();
		if (payload.type === TEST_EVENT) {
			const { emitTestEvents } = this.getNodeParameter('options', {}) as {
				emitTestEvents?: boolean;
			};
			if (emitTestEvents !== true) {
				res.status(200).json({ ok: true, ignored: TEST_EVENT });
				return { noWebhookResponse: true };
			}
		}

		return { workflowData: [this.helpers.returnJsonArray(payload)] };
	}
}
