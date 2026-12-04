import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class SimlineApi implements ICredentialType {
	name = 'simlineApi';

	displayName = 'Simline API';

	icon: Icon = { light: 'file:../icons/simline.svg', dark: 'file:../icons/simline.dark.svg' };

	documentationUrl = 'https://www.npmjs.com/package/@simline/n8n-nodes-sms#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 'sl_live_…',
			description:
				'Create one in the Simline dashboard under Developers → API keys. Give it both the "send" and "read" scopes (the Simline Trigger needs both).',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.simline.dev',
			description: 'Change only to point at a local or self-hosted Simline API',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// One conversation: the cheapest call that needs a valid key (scope "read").
	test: ICredentialTestRequest = {
		request: {
			baseURL:
				'={{$credentials.baseUrl ? $credentials.baseUrl.replace(/\\/+$/, "") : "https://api.simline.dev"}}',
			url: '/v1/conversations',
			qs: { limit: 1 },
			method: 'GET',
		},
	};
}
