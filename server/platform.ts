export interface Env {
  DB: D1Database;
  SITE_URL: string;
  BETTER_AUTH_SECRET: string;
  DISCORD_CLIENT_ID: string;
  DISCORD_CLIENT_SECRET: string;
  DISCORD_BOT_TOKEN: string;
  DISCORD_GUILD_ID: string;
  GOOGLE_CALENDAR_ID: string;
  GOOGLE_SERVICE_ACCOUNT_EMAIL: string;
  GOOGLE_PRIVATE_KEY: string;
  GOOGLE_MAPS_API_KEY: string;
  TURNSTILE_SITE_KEY: string;
  TURNSTILE_SECRET_KEY: string;
  APPS_SCRIPT_URL: string;
  APPS_SCRIPT_SECRET: string;
}

export const ADMIN_ROLE_ID = '1354183071070421053';
export const PERMISSIONS = [
  'member.active', 'portal.access', 'calendar.read', 'event.create',
  'event.delete', 'event.edit', 'rsvp.manage',
] as const;
export type Permission = typeof PERMISSIONS[number];
export interface Actor {
  userId: string;
  discordId: string;
  displayName: string;
  email: string | null;
  roles: string[];
  permissions: Permission[];
  isAdmin: boolean;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'request_failed') {
    super(message);
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(data, { status, headers: { ...headers, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) return json({ error: error.message, code: error.code }, error.status);
  console.error('API operation failed', error instanceof Error ? error.message : 'Unknown failure');
  return json({ error: 'We could not complete your request. Please try again.', code: 'service_error' }, 503);
}

export function assertSameOrigin(request: Request, env: Env): void {
  const origin = request.headers.get('Origin');
  const expected = new URL(env.SITE_URL).origin;
  if (!origin || origin !== expected || new URL(request.url).origin !== expected) {
    throw new HttpError(403, 'Please submit from this website.', 'invalid_origin');
  }
}

export async function readJson<T = Record<string, unknown>>(request: Request, maxBytes = 32768): Promise<T> {
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'We could not read this request. Refresh the page and try again.', 'invalid_content_type');
  }
  if (Number(request.headers.get('Content-Length') || 0) > maxBytes) throw new HttpError(413, 'The request is too large.');
  if (!request.body) throw new HttpError(400, 'Nothing was sent. Please try again.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new HttpError(413, 'The request is too large.'); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object');
    return value as T;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'We could not read this request. Refresh the page and try again.', 'invalid_json');
  }
}

export async function audit(env: Env, actor: Actor | null, action: string, target: string, detail = ''): Promise<void> {
  await env.DB.prepare('INSERT INTO audit_log (actor_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(actor?.discordId ?? 'system', action, target, detail.slice(0, 2000), new Date().toISOString()).run();
}
