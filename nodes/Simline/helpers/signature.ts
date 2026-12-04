/**
 * Simline webhook signatures (https://simline.dev/docs/guides/webhooks/):
 *
 *   Simline-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, `${t}.${rawBody}`)>
 *
 * The HMAC key is the whole secret string (`whsec_…`). During a secret rotation the header
 * carries one `v1=` per secret; any match is accepted. `t` must be within the tolerance of
 * now (replay protection).
 */
import { createHmac, timingSafeEqual } from 'crypto';

export const SIGNATURE_HEADER = 'simline-signature';
export const DEFAULT_TOLERANCE_SECONDS = 300;

export interface ParsedSignature {
	readonly timestamp: number | null;
	readonly signatures: readonly string[];
}

export function parseSignatureHeader(header: string): ParsedSignature {
	let timestamp: number | null = null;
	const signatures: string[] = [];
	for (const part of header.split(',')) {
		const eq = part.indexOf('=');
		if (eq < 0) continue;
		const key = part.slice(0, eq).trim();
		const value = part.slice(eq + 1).trim();
		if (key === 't' && /^\d+$/.test(value)) timestamp = Number(value);
		else if (key === 'v1' && value !== '') signatures.push(value);
	}
	return { timestamp, signatures };
}

export function computeSignature(secret: string, timestamp: number, rawBody: string): string {
	return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex');
}

const safeEqualHex = (a: string, b: string): boolean => {
	const left = Buffer.from(a, 'utf8');
	const right = Buffer.from(b, 'utf8');
	return left.length === right.length && timingSafeEqual(left, right);
};

export type VerifyResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: 'missing' | 'malformed' | 'expired' | 'mismatch' };

export function verifySignature(
	secret: string,
	header: string | undefined,
	rawBody: string,
	nowSeconds: number,
	toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
): VerifyResult {
	if (header === undefined || header.trim() === '') return { ok: false, reason: 'missing' };
	const { timestamp, signatures } = parseSignatureHeader(header);
	if (timestamp === null || signatures.length === 0) return { ok: false, reason: 'malformed' };
	if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return { ok: false, reason: 'expired' };
	const expected = computeSignature(secret, timestamp, rawBody);
	return signatures.some((sig) => safeEqualHex(sig, expected))
		? { ok: true }
		: { ok: false, reason: 'mismatch' };
}
