/**
 * Turns a Simline API error (`{ error, message, ... }` with an HTTP status) into the message and
 * hint n8n shows on the node. The API's own `message` is kept: it is written for people.
 */

export interface SimlineErrorDetails {
	/** Short headline for the node's error panel. */
	readonly message: string;
	/** What to do about it. */
	readonly description: string;
	readonly httpCode: string;
	/** The API's machine-readable code (`no_device`, `usage_limit`, ...), when it sent one. */
	readonly code: string | null;
}

interface ApiErrorBody {
	readonly error?: unknown;
	readonly message?: unknown;
	readonly supportEmail?: unknown;
	readonly liftsAt?: unknown;
	readonly updateUrl?: unknown;
}

const HINTS: Record<string, string> = {
	unauthorized:
		'Check the API key in the Simline credential. Create one in the Simline dashboard under Developers → API keys (it starts with sl_live_).',
	forbidden:
		'The API key is missing a scope. Sending needs "send", reading needs "read", and the Simline Trigger needs a key with both.',
	no_device:
		'No paired phone can send right now. Open the Simline app on your phone and check it is online, or choose another sender in "From".',
	device_update_required: 'Update the Simline app on that phone, then try again.',
	contact_opted_out: 'The contact texted STOP. They can opt back in by texting START.',
	plan_limit_texts:
		"This month's texts on your Simline plan are used up. Upgrade the plan in the dashboard under Billing.",
	usage_limit: 'The workspace reached its daily send limit. It resets at 00:00 UTC.',
	ramp_limit:
		'New workspaces send a limited number of new texts per day while their limit ramps up. Replies to contacts who texted first are never refused.',
	workspace_suspended: 'This workspace is suspended. Contact Simline support.',
	sending_paused_review:
		'New texts are paused while Simline reviews this workspace. Replies still go out.',
	dispatch_failed: "The phone's connection could not take the message. Try again in a few seconds.",
	not_found: 'Check the ID. Resources from another workspace are reported as not found.',
	bad_request: 'Check the parameters of this node.',
	rate_limited: 'Too many requests. Wait a little and try again.',
};

const asBody = (body: unknown): ApiErrorBody => {
	if (typeof body === 'string') {
		try {
			const parsed: unknown = JSON.parse(body);
			return typeof parsed === 'object' && parsed !== null ? (parsed as ApiErrorBody) : {};
		} catch {
			return {};
		}
	}
	return typeof body === 'object' && body !== null ? (body as ApiErrorBody) : {};
};

const fallbackCode = (status: number): string | null => {
	if (status === 401) return 'unauthorized';
	if (status === 403) return 'forbidden';
	if (status === 404) return 'not_found';
	if (status === 400) return 'bad_request';
	return null;
};

export function simlineErrorDetails(status: number, body: unknown): SimlineErrorDetails {
	const parsed = asBody(body);
	const code = typeof parsed.error === 'string' ? parsed.error : fallbackCode(status);
	const apiMessage =
		typeof parsed.message === 'string' && parsed.message !== '' ? parsed.message : null;
	const message =
		apiMessage ??
		(status >= 500 ? 'The Simline API had a problem' : `Simline API error (HTTP ${status})`);

	const parts: string[] = [];
	const hint = code !== null ? HINTS[code] : undefined;
	if (hint !== undefined) parts.push(hint);
	else if (status >= 500)
		parts.push('Try again in a moment. If it keeps failing, check https://simline.dev/docs.');
	if (code === 'ramp_limit' && typeof parsed.liftsAt === 'string')
		parts.push(`The limit lifts at ${parsed.liftsAt}.`);
	if (typeof parsed.updateUrl === 'string') parts.push(`Update: ${parsed.updateUrl}`);
	if (typeof parsed.supportEmail === 'string') parts.push(`Support: ${parsed.supportEmail}`);
	if (code !== null) parts.push(`(Simline error code: ${code})`);

	return { message, description: parts.join(' '), httpCode: String(status), code };
}
