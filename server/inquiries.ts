import { InquiryValidationError, validateInquiry } from '../shared/inquiry';
import { Env, HttpError, json as reply, readJson } from './platform';
import { getActor } from './discord';

async function digest(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function handleInquiry(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return reply({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
  const origin = new URL(env.SITE_URL || request.url).origin;
  if (request.headers.get('Origin') !== origin) return reply({ error: 'Please submit from this website.' }, 403);
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) return reply({ error: 'We could not read this submission. Refresh the page and try again.' }, 415);
  if (!env.APPS_SCRIPT_URL || !env.APPS_SCRIPT_SECRET || !env.TURNSTILE_SECRET_KEY) return reply({ error: 'The form is temporarily unavailable. Please contact us by email.' }, 503);
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(env.APPS_SCRIPT_URL)) return reply({ error: 'The form is temporarily unavailable. Please contact us by email.' }, 503);
  let raw: Record<string, unknown>;
  try {
    if (!request.body) return reply({ error: 'Nothing was sent. Please try again.' }, 400);
    raw = await readJson(request, 24576);
  } catch (error) {
    if (error instanceof HttpError && error.status === 413) return reply({ error: 'This submission is too large.' }, 413);
    return reply({ error: 'We could not read this submission. Please try again.' }, 400);
  }
  const { submissionId, turnstileToken, ...fields } = raw;
  if (typeof submissionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)) return reply({ error: 'Please reload the page before sending your inquiry.' }, 400);
  if (typeof turnstileToken !== 'string' || !turnstileToken || turnstileToken.length > 2048) return reply({ error: 'Please complete the spam protection check.' }, 400);
  let inquiry;
  try { inquiry = validateInquiry(fields); }
  catch (error) { if (error instanceof InquiryValidationError) return reply({ error: error.message, fields: error.fields }, 422); throw error; }
  try {
    const bucketStart = Math.floor(Date.now() / 600000);
    const bucket = `${bucketStart}:${await digest(`${env.APPS_SCRIPT_SECRET}:${request.headers.get('CF-Connecting-IP') || 'local'}`)}`;
    const rate = await env.DB.prepare('INSERT INTO inquiry_rate_limits (bucket, count) VALUES (?, 1) ON CONFLICT(bucket) DO UPDATE SET count = count + 1 RETURNING count').bind(bucket).first<{ count: number }>();
    if (!rate || rate.count > 20) return reply({ error: 'Too many attempts. Please try again in ten minutes.' }, 429, { 'Retry-After': '600' });
    if (Math.random() < .02) await env.DB.prepare('DELETE FROM inquiry_rate_limits WHERE bucket < ?').bind(`${bucketStart - 6}:`).run();
    const verification = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET_KEY, response: turnstileToken, remoteip: request.headers.get('CF-Connecting-IP') || undefined, idempotency_key: crypto.randomUUID() })
    });
    const check = await verification.json() as { success?: boolean; hostname?: string; action?: string };
    if (!verification.ok || !check.success || check.hostname !== new URL(origin).hostname || check.action !== 'inquiry') return reply({ error: 'The spam protection check expired or failed. Please try again.' }, 400);
    let discordUserId = '';
    if (request.headers.has('Cookie')) { try { discordUserId = (await getActor(request, env))?.discordId || ''; } catch { /* Identity is optional for public inquiries. */ } }
    const timestamp = Date.now().toString();
    const payload = JSON.stringify({ submissionId, inquiry, discordUserId, requestHash: await digest(JSON.stringify(inquiry)) });
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.APPS_SCRIPT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}\n${payload}`)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const response = await fetch(env.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timestamp, payload, signature }), redirect: 'follow', signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error('Upstream unavailable');
    const result = await response.json() as { success?: boolean; stored?: boolean; submissionId?: string; error?: string };
    if (result.error === 'IDEMPOTENCY_CONFLICT') return reply({ error: 'This inquiry was already received with different details. Reload the page to send a new inquiry.' }, 409);
    if (result.success !== true || result.stored !== true || result.submissionId !== submissionId) throw new Error('Unconfirmed persistence');
    return reply({ success: true, submissionId });
  } catch {
    return reply({ error: 'We could not confirm your submission. Your entries are still here, and you can safely try again.' }, 503);
  }
}
