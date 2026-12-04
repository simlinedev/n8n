/**
 * Minimal stand-ins for n8n's execution contexts: enough of IExecuteFunctions /
 * IHookFunctions / IWebhookFunctions for the nodes, with every HTTP call recorded and
 * answered by a handler.
 */
import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestOptions,
	IN8nHttpFullResponse,
	INode,
	IWebhookFunctions,
} from 'n8n-workflow';

export interface Reply {
	readonly status: number;
	readonly body?: unknown;
}

export type Handler = (request: IHttpRequestOptions) => Reply;

export const node: INode = {
	id: 'node-1',
	name: 'Simline',
	type: '@simline/n8n-nodes-sms.simline',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const credentials = { apiKey: 'sl_live_test', baseUrl: 'http://localhost:8787/' };

function http(calls: IHttpRequestOptions[], handler: Handler) {
	return {
		async httpRequestWithAuthentication(
			credentialType: string,
			options: IHttpRequestOptions,
		): Promise<IN8nHttpFullResponse> {
			if (credentialType !== 'simlineApi')
				throw new Error(`unexpected credential ${credentialType}`);
			if (!options.returnFullResponse || !options.ignoreHttpStatusErrors) {
				throw new Error('requests must ask for the full response and handle statuses themselves');
			}
			calls.push(options);
			const reply = handler(options);
			return { statusCode: reply.status, headers: {}, body: (reply.body ?? null) as IDataObject };
		},
		returnJsonArray(data: IDataObject | IDataObject[]) {
			return (Array.isArray(data) ? data : [data]).map((json) => ({ json }));
		},
	};
}

export function executeContext(
	params: Record<string, unknown>[],
	handler: Handler,
	options: { continueOnFail?: boolean } = {},
) {
	const calls: IHttpRequestOptions[] = [];
	const context = {
		getInputData: () => params.map(() => ({ json: {} })),
		getNodeParameter: (name: string, i: number, fallback?: unknown) => {
			const value = params[i]?.[name];
			if (value === undefined) {
				if (fallback !== undefined) return fallback;
				throw new Error(`missing parameter ${name}`);
			}
			return value;
		},
		getCredentials: async () => credentials,
		getNode: () => node,
		continueOnFail: () => options.continueOnFail ?? false,
		helpers: http(calls, handler),
	};
	return { context: context as unknown as IExecuteFunctions, calls };
}

export function hookContext(
	params: Record<string, unknown>,
	handler: Handler,
	staticData: IDataObject,
	webhookUrl = 'https://n8n.example.com/webhook/abc/webhook',
) {
	const calls: IHttpRequestOptions[] = [];
	const context = {
		getNodeParameter: (name: string, fallback?: unknown) => params[name] ?? fallback,
		getNodeWebhookUrl: () => webhookUrl,
		getWorkflowStaticData: () => staticData,
		getWorkflow: () => ({ id: 'wf1', name: 'Orders', active: true }),
		getCredentials: async () => credentials,
		getNode: () => node,
		helpers: http(calls, handler),
	};
	return { context: context as unknown as IHookFunctions, calls };
}

export interface FakeResponse {
	statusCode: number;
	body: unknown;
}

export function webhookContext(input: {
	params?: Record<string, unknown>;
	staticData: IDataObject;
	rawBody: string;
	headers: Record<string, string>;
}) {
	const response: FakeResponse = { statusCode: 200, body: undefined };
	const res = {
		status(code: number) {
			response.statusCode = code;
			return res;
		},
		json(body: unknown) {
			response.body = body;
			return res;
		},
	};
	const context = {
		getWorkflowStaticData: () => input.staticData,
		getNodeParameter: (name: string, fallback?: unknown) => input.params?.[name] ?? fallback,
		getHeaderData: () => input.headers,
		getBodyData: () => JSON.parse(input.rawBody) as IDataObject,
		getRequestObject: () => ({ rawBody: Buffer.from(input.rawBody, 'utf8') }),
		getResponseObject: () => res,
		getNode: () => node,
		helpers: http([], () => ({ status: 500 })),
	};
	return { context: context as unknown as IWebhookFunctions, response };
}
