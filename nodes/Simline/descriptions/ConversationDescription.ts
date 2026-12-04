import type { INodeProperties } from 'n8n-workflow';

const show = (operation: string[]) => ({ show: { resource: ['conversation'], operation } });

export const conversationOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['conversation'] } },
		options: [
			{
				name: 'Get',
				value: 'get',
				description: 'Get the thread with one contact, newest message first',
				action: 'Get a conversation',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				description: 'Get one row per contact with the last message and unread count',
				action: 'Get many conversations',
			},
			{
				name: 'Mark as Read',
				value: 'markRead',
				description: 'Mark every incoming text from a contact as read',
				action: 'Mark a conversation as read',
			},
		],
		default: 'getAll',
	},
];

export const conversationFields: INodeProperties[] = [
	{
		displayName: 'Contact',
		name: 'contact',
		type: 'string',
		required: true,
		default: '',
		placeholder: '+14155550123',
		description:
			'Phone number in international format, or the alphanumeric sender of an incoming text',
		displayOptions: show(['get', 'markRead']),
	},
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		description: 'Whether to return all results or only up to a given limit',
		displayOptions: show(['getAll', 'get']),
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 50,
		description: 'Max number of results to return',
		displayOptions: {
			show: { resource: ['conversation'], operation: ['getAll', 'get'], returnAll: [false] },
		},
	},
];
