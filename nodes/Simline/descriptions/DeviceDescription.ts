import type { INodeProperties } from 'n8n-workflow';

export const deviceOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['device'] } },
		options: [
			{
				name: 'Get Many',
				value: 'getAll',
				description: 'Get the paired phones with their presence, battery and SIMs',
				action: 'Get many devices',
			},
		],
		default: 'getAll',
	},
];

export const deviceFields: INodeProperties[] = [
	{
		displayName: 'Output',
		name: 'output',
		type: 'options',
		options: [
			{
				name: 'One Item per Device',
				value: 'devices',
				description: 'Each device with its SIMs in a "sims" list',
			},
			{
				name: 'One Item per SIM',
				value: 'sims',
				description: 'Each SIM with its device name, ready to use as "From"',
			},
		],
		default: 'devices',
		displayOptions: { show: { resource: ['device'], operation: ['getAll'] } },
	},
];
