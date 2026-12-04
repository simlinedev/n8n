import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

import { simlineErrorDetails } from '../helpers/errors';
import { normalizeBaseUrl, pageSize } from '../helpers/request';

export const CREDENTIAL_NAME = 'simlineApi';

type SimlineContext = IExecuteFunctions | ILoadOptionsFunctions | IHookFunctions;

export interface SimlineRequest {
	readonly method: IHttpRequestMethods;
	readonly path: string;
	readonly body?: IDataObject;
	readonly qs?: IDataObject;
	readonly headers?: Record<string, string>;
	/** Non-2xx statuses the caller handles itself (e.g. 404 when deleting a webhook). */
	readonly allowStatuses?: readonly number[];
	readonly itemIndex?: number;
}

export interface SimlineResponse {
	readonly statusCode: number;
	readonly body: unknown;
	readonly headers: IDataObject;
}

/**
 * One authenticated call to the Simline API. Errors become a `NodeApiError` with the API's
 * message and a hint (see `helpers/errors.ts`).
 */
export async function simlineApiRequest(
	this: SimlineContext,
	request: SimlineRequest,
): Promise<SimlineResponse> {
	const credentials = await this.getCredentials(CREDENTIAL_NAME);
	const options: IHttpRequestOptions = {
		method: request.method,
		url: `${normalizeBaseUrl(credentials.baseUrl)}${request.path}`,
		headers: { Accept: 'application/json', ...(request.headers ?? {}) },
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	if (request.body !== undefined) options.body = request.body;
	if (request.qs !== undefined && Object.keys(request.qs).length > 0) options.qs = request.qs;

	const response = (await this.helpers.httpRequestWithAuthentication.call(
		this,
		CREDENTIAL_NAME,
		options,
	)) as IN8nHttpFullResponse;

	const { statusCode } = response;
	if (
		(statusCode >= 200 && statusCode < 300) ||
		(request.allowStatuses ?? []).includes(statusCode)
	) {
		return { statusCode, body: response.body, headers: response.headers };
	}
	const details = simlineErrorDetails(statusCode, response.body);
	const errorBody: JsonObject =
		typeof response.body === 'object' && response.body !== null && !Buffer.isBuffer(response.body)
			? (response.body as JsonObject)
			: { message: details.message };
	throw new NodeApiError(this.getNode(), errorBody, {
		message: details.message,
		description: details.description,
		httpCode: details.httpCode,
		...(request.itemIndex !== undefined ? { itemIndex: request.itemIndex } : {}),
	});
}

/** The JSON body of a successful call. */
export async function simlineApiRequestJson<T = IDataObject>(
	this: SimlineContext,
	request: SimlineRequest,
): Promise<T> {
	const response = await simlineApiRequest.call(this, request);
	return response.body as T;
}

/**
 * Follows `nextCursor` on a list endpoint (`{ <key>: [...], nextCursor }`) until `limit` items
 * are collected, or all of them when `limit` is undefined. Also returns the first page (for
 * fields next to the list, like a thread's `conversation`).
 */
export async function simlineApiRequestPages(
	this: SimlineContext,
	request: SimlineRequest,
	key: string,
	limit?: number,
): Promise<{ items: IDataObject[]; firstPage: IDataObject | null }> {
	const items: IDataObject[] = [];
	let firstPage: IDataObject | null = null;
	let cursor: string | null = null;
	do {
		const qs: IDataObject = {
			...(request.qs ?? {}),
			limit: pageSize(limit === undefined ? undefined : limit - items.length),
		};
		if (cursor !== null) qs.cursor = cursor;
		const response = await simlineApiRequest.call(this, { ...request, qs });
		const page = (response.body ?? {}) as IDataObject;
		firstPage ??= page;
		const pageItems = Array.isArray(page[key]) ? (page[key] as IDataObject[]) : [];
		items.push(...pageItems);
		cursor = typeof page.nextCursor === 'string' && page.nextCursor !== '' ? page.nextCursor : null;
		if (pageItems.length === 0) break;
	} while (cursor !== null && (limit === undefined || items.length < limit));
	return { items: limit === undefined ? items : items.slice(0, limit), firstPage };
}

export async function simlineApiRequestAllItems(
	this: SimlineContext,
	request: SimlineRequest,
	key: string,
	limit?: number,
): Promise<IDataObject[]> {
	return (await simlineApiRequestPages.call(this, request, key, limit)).items;
}
