import { createAuth } from '../../server/auth';
import { getActor, handleDiscordRoutes, syncDiscord } from '../../server/discord';
import { handleInquiry } from '../../server/inquiries';
import { handleEventRoutes, freezeRosters } from '../../server/events';
import { syncCalendar, calendarHealth } from '../../server/calendar';
import { ADMIN_ROLE_ID, assertSameOrigin, audit, Env, errorResponse, HttpError, json, PERMISSIONS, readJson } from '../../server/platform';

export const onRequest: PagesFunction<Env> = async context => {
  const { request, env } = context;
  const url = new URL(request.url);
  try {
    if (url.pathname.startsWith('/api/auth/')) {
      // Better Auth validates its OAuth state and trusted origins, including the Discord callback.
      if (!['GET', 'POST'].includes(request.method)) throw new HttpError(405, 'Method not allowed.');
      if (request.method === 'POST') assertSameOrigin(request, env);
      return await createAuth(env).handler(request);
    }
    if (!url.pathname.startsWith('/api/v1/')) throw new HttpError(404, 'API route not found.');
    const path = url.pathname.slice('/api/v1'.length).replace(/\/$/, '') || '/';
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) throw new HttpError(405, 'Method not allowed.');
    if (request.method !== 'GET') assertSameOrigin(request, env);
    if (path === '/config' && request.method === 'GET') {
      return json({ publicSiteUrl: env.SITE_URL || '', turnstileSiteKey: env.TURNSTILE_SITE_KEY || '', googleMapsApiKey: env.GOOGLE_MAPS_API_KEY || '',
        inquiriesEnabled: Boolean(env.APPS_SCRIPT_URL && env.APPS_SCRIPT_SECRET && env.TURNSTILE_SECRET_KEY && env.TURNSTILE_SITE_KEY) });
    }
    if (path === '/inquiries' && request.method === 'POST') return await handleInquiry(request, env);
    if (path.startsWith('/public/')) {
      const response = await handleEventRoutes(request, env, path, null);
      if (response) return response;
      throw new HttpError(404, 'API route not found.');
    }
    const actor = await getActor(request, env, { sensitive: request.method !== 'GET' || path.startsWith('/admin/') });
    if (path === '/me' && request.method === 'GET') return json({ user: actor, permissions: PERMISSIONS, adminRoleId: ADMIN_ROLE_ID,
      authConfigured: Boolean(env.BETTER_AUTH_SECRET && env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) });
    if (!actor) throw new HttpError(401, 'Please sign in with Discord.', 'sign_in_required');
    if (path === '/admin/integrations' && request.method === 'GET') {
      if (!actor.isAdmin) throw new HttpError(403, 'Only website administrators can inspect integration health.');
      const [discord, calendar] = await Promise.all([
        env.DB.prepare("SELECT last_attempt,last_success,last_error FROM sync_state WHERE name='discord'")
          .first<{ last_attempt: string | null; last_success: string | null; last_error: string | null }>(),
        calendarHealth(env),
      ]);
      return json({ discord: { lastAttempt: discord?.last_attempt || null, lastSuccess: discord?.last_success || null, lastError: discord?.last_error || null },
        calendar: { lastAttempt: null, lastSuccess: calendar?.last_success || null, lastError: calendar?.last_error || null, issue: calendar?.issue || null }, configured: { discord: Boolean(env.DISCORD_BOT_TOKEN && env.DISCORD_GUILD_ID),
        calendar: Boolean(env.GOOGLE_CALENDAR_ID && env.GOOGLE_SERVICE_ACCOUNT_EMAIL && env.GOOGLE_PRIVATE_KEY),
        inquiries: Boolean(env.APPS_SCRIPT_URL && env.APPS_SCRIPT_SECRET && env.TURNSTILE_SECRET_KEY), maps: Boolean(env.GOOGLE_MAPS_API_KEY) } });
    }
    if (path === '/admin/sync' && request.method === 'POST') {
      if (!actor.isAdmin) throw new HttpError(403, 'Only website administrators can refresh integrations.');
      const { service } = await readJson<{service:string}>(request);
      if (!['discord', 'calendar', 'all'].includes(service)) throw new HttpError(400, 'Select a valid integration.');
      await freezeRosters(env);
      if (service === 'discord' || service === 'all') await syncDiscord(env);
      if (service === 'calendar' || service === 'all') await syncCalendar(env);
      await freezeRosters(env);
      await audit(env, actor, 'integration.sync', service);
      return json({ synced: true });
    }
    const discordResponse = await handleDiscordRoutes(request, env, path, actor);
    if (discordResponse) return discordResponse;
    const eventResponse = await handleEventRoutes(request, env, path, actor);
    if (eventResponse) return eventResponse;
    throw new HttpError(404, 'API route not found.');
  } catch (error) { return errorResponse(error); }
};
