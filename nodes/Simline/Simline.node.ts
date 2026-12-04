import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { conversationFields, conversationOperations } from './descriptions/ConversationDescription';
import { deviceFields, deviceOperations } from './descriptions/DeviceDescription';
import { messageFields, messageOperations } from './descriptions/MessageDescription';
import { type ApiDevice, senderOptions, simItems } from './helpers/devices';
import {
	buildMessageListQuery,
	buildSendMessageRequest,
	type Channel,
	contactPath,
	type MessageFilters,
	messagePath,
} from './helpers/request';
import {
	simlineApiRequest,
	simlineApiRequestAllItems,
	simlineApiRequestJson,
	simlineApiRequestPages,
} from './transport';

/*
 * Programmatic rather than declarative: "From" combines a free value with an optional SIM slot
 * into the API's `from` (string or object), list endpoints page with an opaque `nextCursor`,
 * "Get Conversation" pages through a thread, and devices can be flattened to one item per SIM.
 */
export class Simline implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Simline',
		name: 'simline',
		icon: { light: 'file:../../icons/simline.svg', dark: 'file:../../icons/simline.dark.svg' },
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Send and read texts through your own phone with Simline',
		defaults: { name: 'Simline' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'simlineApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Conversation', value: 'conversation' },
					{ name: 'Device', value: 'device' },
					{ name: 'Message', value: 'message' },
				],
				default: 'message',
			},
			...messageOperations,
			...messageFields,
			...deviceOperations,
			...deviceFields,
			...conversationOperations,
			...conversationFields,
		],
	};

	methods = {
		loadOptions: {
			async getSenders(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const { devices } = await simlineApiRequestJson.call<
					ILoadOptionsFunctions,
					[{ method: 'GET'; path: string }],
					Promise<{ devices: ApiDevice[] }>
				>(this, { method: 'GET', path: '/v1/devices' });
				return senderOptions(devices ?? []);
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const results = await runOperation.call(this, resource, operation, i);
				returnData.push(...results.map((json) => ({ json, pairedItem: { item: i } })));
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				// API failures are already NodeApiErrors with Simline's message and a hint.
				const nodeError =
					error instanceof NodeApiError || error instanceof NodeOperationError
						? error
						: new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
				throw nodeError;
			}
		}

		return [returnData];
	}
}

async function runOperation(
	this: IExecuteFunctions,
	resource: string,
	operation: string,
	i: number,
): Promise<IDataObject[]> {
	const limitOf = (): number | undefined =>
		(this.getNodeParameter('returnAll', i) as boolean)
			? undefined
			: (this.getNodeParameter('limit', i) as number);

	if (resource === 'message') {
		if (operation === 'send') {
			const additional = this.getNodeParameter('additionalFields', i, {}) as {
				channel?: Channel;
				idempotencyKey?: string;
				simSlot?: number;
			};
			let request;
			try {
				request = buildSendMessageRequest({
					to: this.getNodeParameter('to', i) as string,
					body: this.getNodeParameter('body', i) as string,
					from: String(this.getNodeParameter('from', i, 'auto') ?? 'auto'),
					simSlot: additional.simSlot,
					channel: additional.channel,
					idempotencyKey: additional.idempotencyKey,
				});
			} catch (error) {
				throw new NodeOperationError(this.getNode(), (error as Error).message, { itemIndex: i });
			}
			const response = await simlineApiRequest.call(this, {
				method: 'POST',
				path: '/v1/messages',
				body: request.body,
				headers: request.headers,
				itemIndex: i,
			});
			const message = response.body as IDataObject;
			// 200 + Idempotent-Replayed: true when the idempotency key was seen before.
			return [{ ...message, idempotentReplayed: response.statusCode === 200 }];
		}
		if (operation === 'get') {
			const id = this.getNodeParameter('messageId', i) as string;
			const response = await simlineApiRequest.call(this, {
				method: 'GET',
				path: messagePath(id),
				itemIndex: i,
			});
			return [response.body as IDataObject];
		}
		if (operation === 'getAll') {
			const filters = this.getNodeParameter('filters', i, {}) as MessageFilters;
			return await simlineApiRequestAllItems.call(
				this,
				{ method: 'GET', path: '/v1/messages', qs: buildMessageListQuery(filters), itemIndex: i },
				'messages',
				limitOf(),
			);
		}
	}

	if (resource === 'device' && operation === 'getAll') {
		const { devices } = await simlineApiRequestJson.call<
			IExecuteFunctions,
			[{ method: 'GET'; path: string; itemIndex: number }],
			Promise<{ devices: ApiDevice[] }>
		>(this, { method: 'GET', path: '/v1/devices', itemIndex: i });
		const output = this.getNodeParameter('output', i, 'devices') as string;
		return output === 'sims'
			? simItems(devices ?? [])
			: ((devices ?? []) as unknown as IDataObject[]);
	}

	if (resource === 'conversation') {
		if (operation === 'getAll') {
			return await simlineApiRequestAllItems.call(
				this,
				{ method: 'GET', path: '/v1/conversations', itemIndex: i },
				'conversations',
				limitOf(),
			);
		}
		if (operation === 'get') {
			const path = contactPath(this.getNodeParameter('contact', i) as string);
			const { items: messages, firstPage } = await simlineApiRequestPages.call(
				this,
				{ method: 'GET', path, itemIndex: i },
				'messages',
				limitOf(),
			);
			return [{ ...((firstPage?.conversation as IDataObject | undefined) ?? {}), messages }];
		}
		if (operation === 'markRead') {
			const contact = this.getNodeParameter('contact', i) as string;
			await simlineApiRequest.call(this, {
				method: 'POST',
				path: contactPath(contact, '/read'),
				itemIndex: i,
			});
			return [{ contact, markedRead: true }];
		}
	}

	throw new NodeOperationError(
		this.getNode(),
		`Unsupported operation "${operation}" for resource "${resource}"`,
		{
			itemIndex: i,
		},
	);
}
