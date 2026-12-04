import { describe, expect, it } from 'vitest';

import {
	computeSignature,
	parseSignatureHeader,
	verifySignature,
} from '../nodes/Simline/helpers/signature';

/** Exactly what the Simline API does (apps/api/src/webhooks/signature.ts, WebCrypto). */
async function apiSignatureHeader(secrets: string[], t: number, body: string): Promise<string> {
	const encoder = new TextEncoder();
	const macs = await Promise.all(
		secrets.map(async (secret) => {
			const key = await crypto.subtle.importKey(
				'raw',
				encoder.encode(secret),
				{ name: 'HMAC', hash: 'SHA-256' },
				false,
				['sign'],
			);
			const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${t}.${body}`));
			return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
		}),
	);
	return [`t=${t}`, ...macs.map((m) => `v1=${m}`)].join(',');
}

const FIXTURE_KEY = ['whsec', 'fixture', 'not', 'a', 'real', 'key'].join('_');
const BODY = JSON.stringify({
	id: 'evt_3af79d5d0881a275d343353a10d7bbba',
	type: 'message.received',
	createdAt: '2026-11-28T00:55:50.700Z',
	data: { id: 'msg_1', direction: 'inbound', contact: '+251911234567', body: 'Got it — ✓ 👍' },
});
const NOW = 1_795_827_350;

describe('webhook signatures', () => {
	it('accepts what the API signs (non-ASCII body included)', async () => {
		const header = await apiSignatureHeader([FIXTURE_KEY], NOW, BODY);
		expect(header).toBe(`t=${NOW},v1=${computeSignature(FIXTURE_KEY, NOW, BODY)}`);
		expect(verifySignature(FIXTURE_KEY, header, BODY, NOW)).toEqual({ ok: true });
		expect(verifySignature(FIXTURE_KEY, header, BODY, NOW + 299)).toEqual({ ok: true });
	});

	it('accepts any v1 during a secret rotation', async () => {
		const header = await apiSignatureHeader(['whsec_new', FIXTURE_KEY], NOW, BODY);
		expect(parseSignatureHeader(header).signatures).toHaveLength(2);
		expect(verifySignature(FIXTURE_KEY, header, BODY, NOW).ok).toBe(true);
		expect(verifySignature('whsec_new', header, BODY, NOW).ok).toBe(true);
	});

	it('rejects tampered bodies, wrong secrets, old timestamps and junk headers', async () => {
		const header = await apiSignatureHeader([FIXTURE_KEY], NOW, BODY);
		expect(verifySignature(FIXTURE_KEY, header, BODY.replace('Got it', 'Got It'), NOW)).toEqual({
			ok: false,
			reason: 'mismatch',
		});
		expect(verifySignature('whsec_other', header, BODY, NOW)).toEqual({
			ok: false,
			reason: 'mismatch',
		});
		expect(verifySignature(FIXTURE_KEY, header, BODY, NOW + 301)).toEqual({
			ok: false,
			reason: 'expired',
		});
		expect(verifySignature(FIXTURE_KEY, header, BODY, NOW - 301)).toEqual({
			ok: false,
			reason: 'expired',
		});
		expect(verifySignature(FIXTURE_KEY, undefined, BODY, NOW)).toEqual({
			ok: false,
			reason: 'missing',
		});
		expect(verifySignature(FIXTURE_KEY, 'v1=abc', BODY, NOW)).toEqual({
			ok: false,
			reason: 'malformed',
		});
		expect(verifySignature(FIXTURE_KEY, `t=${NOW}`, BODY, NOW)).toEqual({
			ok: false,
			reason: 'malformed',
		});
		expect(verifySignature(FIXTURE_KEY, `t=${NOW},v1=short`, BODY, NOW)).toEqual({
			ok: false,
			reason: 'mismatch',
		});
	});
});
