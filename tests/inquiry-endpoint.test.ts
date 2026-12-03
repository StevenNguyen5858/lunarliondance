import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleInquiry } from '../server/inquiries';
import type { Env } from '../server/platform';
import { CONSENT_VERSION } from '../shared/inquiry';

const submissionId = '8df7dd65-4591-43e0-974a-d7d0a45ddc31';
const payload = { type: 'general', name: 'Test Person', email: 'test@example.com', message: 'A question about the team.', submissionId, turnstileToken: 'test-challenge' };
function environment(count = 1): Env {
  return {
    SITE_URL: 'https://example.test', APPS_SCRIPT_URL: 'https://script.google.com/macros/s/test/exec', APPS_SCRIPT_SECRET: 'test-only-secret', TURNSTILE_SECRET_KEY: 'test-only-turnstile-secret',
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ count }), run: async () => ({ success: true }) }) }) }
  } as unknown as Env;
}
function request(body: unknown = payload, headers: Record<string, string> = {}): Request {
  return new Request('https://example.test/api/v1/inquiries', { method: 'POST', headers: { Origin: 'https://example.test', 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1', ...headers }, body: JSON.stringify(body) });
}
async function withFetch<T>(mock: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = original; }
}
describe('Pages inquiry endpoint', () => {
  it('validates Turnstile then signs the normalized submission and waits for confirmed persistence', async () => {
    const calls: string[] = [];
    await withFetch(async (url, init) => {
      calls.push(String(url));
      const body = JSON.parse(String(init?.body));
      if (String(url).includes('siteverify')) {
        assert.equal(body.secret, 'test-only-turnstile-secret');
        assert.equal(body.response, payload.turnstileToken);
        return Response.json({ success: true, hostname: 'example.test', action: 'inquiry' });
      }
      assert.equal(body.signature, createHmac('sha256', 'test-only-secret').update(`${body.timestamp}\n${body.payload}`).digest('hex'));
      const data = JSON.parse(body.payload);
      assert.equal(data.inquiry.name, 'Test Person');
      assert.equal(data.inquiry.turnstileToken, undefined);
      assert.equal(data.submissionId, submissionId);
      return Response.json({ success: true, stored: true, submissionId });
    }, async () => {
      const response = await handleInquiry(request({ ...payload, name: ' Test Person ' }), environment());
      assert.equal(response.status, 200);
      assert.equal((await response.json() as { success: boolean }).success, true);
    });
    assert.equal(calls.length, 2);
  });
  it('rejects missing media consent and hidden fields before any external request', async () => {
    let calls = 0;
    await withFetch(async () => { calls++; throw new Error('Unexpected network request'); }, async () => {
      const media = { type: 'media', downloadLinks: ['https://drive.google.com/file/d/test/view'], publicationPermission: false, consentVersion: CONSENT_VERSION, submissionId, turnstileToken: 'test' };
      assert.equal((await handleInquiry(request(media), environment())).status, 422);
      assert.equal((await handleInquiry(request({ ...payload, currentAge: 22 }), environment())).status, 422);
    });
    assert.equal(calls, 0);
  });
  it('records external media links without fetching their contents', async () => {
    const calls: string[] = [];
    await withFetch(async url => {
      calls.push(String(url));
      return String(url).includes('siteverify') ? Response.json({ success: true, hostname: 'example.test', action: 'inquiry' }) : Response.json({ success: true, stored: true, submissionId });
    }, async () => {
      const media = { type: 'media', downloadLinks: ['https://drive.google.com/file/d/test/view', 'https://example.com/videos.zip'], publicationPermission: true, consentVersion: CONSENT_VERSION, submissionId, turnstileToken: 'test' };
      assert.equal((await handleInquiry(request(media), environment())).status, 200);
    });
    assert.equal(calls.length, 2);
    assert.equal(calls.some(url => url.startsWith('https://drive.google.com') || url.startsWith('https://example.com')), false);
  });
  it('never reports success for failed or unconfirmed upstream persistence', async () => {
    for (const upstream of [{ success: false }, { success: true, stored: false, submissionId }, { success: true, stored: true, submissionId: 'different-id' }]) {
      await withFetch(async url => String(url).includes('siteverify') ? Response.json({ success: true, hostname: 'example.test', action: 'inquiry' }) : Response.json(upstream), async () => {
        const response = await handleInquiry(request(), environment());
        assert.equal(response.status, 503);
        assert.notEqual((await response.json() as { success?: boolean }).success, true);
      });
    }
  });
  it('rejects invalid challenge hostname/action without calling Apps Script', async () => {
    let calls = 0;
    await withFetch(async () => { ++calls; return Response.json({ success: true, hostname: 'attacker.test', action: 'inquiry' }); }, async () => {
      assert.equal((await handleInquiry(request(), environment())).status, 400);
    });
    assert.equal(calls, 1);
  });
  it('enforces same origin, payload size, request rate, and upstream idempotency conflicts', async () => {
    assert.equal((await handleInquiry(request(payload, { Origin: 'https://attacker.test' }), environment())).status, 403);
    assert.equal((await handleInquiry(request(payload, { 'Content-Length': '30000' }), environment())).status, 413);
    assert.equal((await handleInquiry(request(), environment(21))).status, 429);
    await withFetch(async url => String(url).includes('siteverify') ? Response.json({ success: true, hostname: 'example.test', action: 'inquiry' }) : Response.json({ error: 'IDEMPOTENCY_CONFLICT' }), async () => {
      assert.equal((await handleInquiry(request(), environment())).status, 409);
    });
  });
});
