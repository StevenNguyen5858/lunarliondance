import { HttpError, type Env } from './platform';
import { louisvilleInstant, EVENT_TIME_ZONE } from '../shared/events';

export interface GoogleEvent {
  id: string; etag?: string; summary?: string; description?: string; location?: string; updated?: string;
  status?: 'confirmed' | 'tentative' | 'cancelled'; recurringEventId?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
  originalStartTime?: { date?: string; dateTime?: string };
  recurrence?: string[];
  extendedProperties?: { private?: Record<string, string> };
}
interface GooglePage { items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string; }
export class CalendarError extends HttpError {
  constructor(message: string, status = 502) { super(status, message, 'calendar_error'); }
}
let tokenCache: { issuer: string; token: string; expires: number } | undefined;
function base64url(value: Uint8Array): string {
  return btoa(String.fromCharCode(...value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
async function accessToken(env: Env): Promise<string> {
  if (!env.GOOGLE_CALENDAR_ID || !env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !env.GOOGLE_PRIVATE_KEY) throw new CalendarError('The team calendar is not available yet.', 503);
  if (tokenCache?.issuer === env.GOOGLE_SERVICE_ACCOUNT_EMAIL && tokenCache.expires > Date.now() + 60000) return tokenCache.token;
  const encoder = new TextEncoder();
  const issued = Math.floor(Date.now() / 1000);
  const input = `${base64url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))}.${base64url(encoder.encode(JSON.stringify({ iss: env.GOOGLE_SERVICE_ACCOUNT_EMAIL, scope: 'https://www.googleapis.com/auth/calendar.events', aud: 'https://oauth2.googleapis.com/token', iat: issued, exp: issued + 3600 })))}`;
  const pem = env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), character => character.charCodeAt(0)), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(input));
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${input}.${base64url(new Uint8Array(signature))}` }), signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new CalendarError('Could not connect to the team calendar. Please contact a website administrator.');
  const result = await response.json() as { access_token?: string; expires_in?: number };
  if (!result.access_token) throw new CalendarError('Could not connect to Google Calendar. Please try again.');
  tokenCache = { issuer: env.GOOGLE_SERVICE_ACCOUNT_EMAIL, token: result.access_token, expires: Date.now() + (result.expires_in || 3600) * 1000 };
  return result.access_token;
}
export async function googleRequest<T>(env: Env, path = '', options: { method?: string; body?: unknown; etag?: string } = {}): Promise<T> {
  const token = await accessToken(env);
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(env.GOOGLE_CALENDAR_ID!)}/events${path}`;
  const response = await fetch(url, { method: options.method || 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(options.etag ? { 'If-Match': options.etag } : {}) }, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }), signal: AbortSignal.timeout(20000) });
  if (!response.ok) {
    if (response.status === 412) throw new CalendarError('This event changed in Google Calendar. Refresh it before saving.', 409);
    if (response.status === 410) throw new CalendarError('The calendar needs a full refresh.', 410);
    if (response.status === 404) throw new CalendarError('The event no longer exists in Google Calendar. Refresh the calendar.', 404);
    if (response.status === 429 || response.status === 403) throw new CalendarError('Google Calendar is busy or unavailable. Please try again shortly.', 503);
    throw new CalendarError('Google Calendar could not complete your request. Refresh the calendar before trying again.');
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}
export async function googleInstances(env:Env, id:string, from:string, to:string):Promise<GoogleEvent[]> {
  const items:GoogleEvent[]=[];let token:string|undefined;let count=0;
  do {
    if(++count>100)throw new CalendarError('This series has too many events to load. Please contact a website administrator.');
    const query=new URLSearchParams({maxResults:'2500',timeMin:from,timeMax:to,showDeleted:'true'});
    if(token)query.set('pageToken',token);
    const result=await googleRequest<GooglePage>(env,`/${encodeURIComponent(id)}/instances?${query}`);
    if(!Array.isArray(result.items))throw new CalendarError('Could not load all events in this series. Please try again.');
    items.push(...result.items);token=result.nextPageToken;
  }while(token);
  return items;
}
async function pages(env: Env, query: URLSearchParams): Promise<{ items: GoogleEvent[]; token?: string }> {
  const items: GoogleEvent[] = [];
  let pageToken: string | undefined;
  let nextSyncToken: string | undefined;
  let count = 0;
  do {
    if (++count > 100) throw new CalendarError('The team calendar has too many events to refresh. Please contact a website administrator.');
    if (pageToken) query.set('pageToken', pageToken); else query.delete('pageToken');
    const page = await googleRequest<GooglePage>(env, `?${query}`);
    if (!Array.isArray(page.items)) throw new CalendarError('Could not load the complete calendar. Please try again.');
    items.push(...page.items);
    pageToken = page.nextPageToken;
    nextSyncToken = page.nextSyncToken;
  } while (pageToken);
  return { items, token: nextSyncToken };
}
export function googleStart(event: GoogleEvent): string { return event.start?.date || event.start?.dateTime || ''; }
export function occurrenceKey(event: GoogleEvent): string {
  return event.recurringEventId ? `${event.recurringEventId}|${event.originalStartTime?.date || event.originalStartTime?.dateTime || googleStart(event)}` : event.id;
}
async function runBatch(env: Env, statements: D1PreparedStatement[]): Promise<void> {
  // A D1 batch counts as one invocation query, keeping recurrence expansion within the Free plan limits.
  for (let index = 0; index < statements.length; index += 500) await env.DB.batch(statements.slice(index, index + 500));
}
export async function cacheOccurrences(env: Env, events: GoogleEvent[], generation: string): Promise<void> {
  if (!events.length) return;
  const [existing, deleted, metadata, ranges] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare('SELECT id,google_id,occurrence_key,etag,raw_json FROM event_occurrences'),
    env.DB.prepare('SELECT occurrence_key FROM event_tombstones'),
    env.DB.prepare('SELECT google_id FROM event_metadata'),
    env.DB.prepare('SELECT series_id,original_start,metadata_id FROM event_metadata_ranges ORDER BY original_start DESC'),
  ]);
  const previousByKey = new Map(existing.results.map(row => [String(row['occurrence_key']), row]));
  const previousByGoogleId = new Map(existing.results.map(row => [String(row['google_id']), row]));
  const tombstones = new Set(deleted.results.map(row => String(row['occurrence_key'])));
  const metadataIds = new Set(metadata.results.map(row => String(row['google_id'])));
  const statements: D1PreparedStatement[] = [];
  for (const event of events) {
    if (!event.id) throw new CalendarError('Could not read an event from Google Calendar. Please refresh the calendar.');
    const key = occurrenceKey(event);
    const parent = event.recurringEventId || event.id;
    if (tombstones.has(key) || tombstones.has(parent)) continue;
    const previous = previousByKey.get(key) || previousByGoogleId.get(event.id);
    if (event.status === 'cancelled' && (!googleStart(event) || !event.end)) {
      if (previous) {
        const raw = { ...JSON.parse(String(previous['raw_json'])) as GoogleEvent, ...event, updated: event.updated || new Date().toISOString() };
        statements.push(env.DB.prepare("UPDATE event_occurrences SET status='canceled',etag=?,seen_generation=?,raw_json=? WHERE id=?")
          .bind(event.etag || previous['etag'], generation, JSON.stringify(raw), previous['id']));
      }
      continue;
    }
    const start = googleStart(event);
    const end = event.end?.date || event.end?.dateTime;
    if (!start || !end) throw new CalendarError('An event in Google Calendar is missing its start or end time.');
    if (!metadataIds.has(parent)) {
      statements.push(env.DB.prepare('INSERT OR IGNORE INTO event_metadata(google_id) VALUES(?)').bind(parent));
      metadataIds.add(parent);
    }
    const originalStart = event.originalStartTime?.date || event.originalStartTime?.dateTime || start;
    const range = event.recurringEventId ? ranges.results.find(row => row['series_id'] === parent && String(row['original_start']) <= originalStart) : undefined;
    const metadataId = metadataIds.has(event.id) ? event.id : range ? String(range['metadata_id']) : parent;
    const id = previous?.['id'] || crypto.randomUUID();
    statements.push(env.DB.prepare(`INSERT INTO event_occurrences(id,google_id,series_id,occurrence_key,original_start,title,start,end,all_day,start_instant,end_instant,location,instructions,status,etag,recurrence,raw_json,seen_generation,metadata_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET google_id=excluded.google_id,series_id=excluded.series_id,occurrence_key=excluded.occurrence_key,original_start=excluded.original_start,title=excluded.title,start=excluded.start,end=excluded.end,all_day=excluded.all_day,start_instant=excluded.start_instant,end_instant=excluded.end_instant,location=excluded.location,instructions=excluded.instructions,status=excluded.status,etag=excluded.etag,recurrence=excluded.recurrence,raw_json=excluded.raw_json,seen_generation=excluded.seen_generation,metadata_id=excluded.metadata_id`)
      .bind(id, event.id, event.recurringEventId || null, key, originalStart, event.summary || 'Untitled event', start, end, event.start?.date ? 1 : 0, louisvilleInstant(start), louisvilleInstant(end), event.location || '', event.description || '', event.status === 'cancelled' ? 'canceled' : event.status === 'tentative' ? 'tentative' : 'confirmed', event.etag || '', JSON.stringify(event.recurrence || []), JSON.stringify(event), generation, metadataId));
    const next = { id, google_id: event.id, occurrence_key: key, etag: event.etag || '', raw_json: JSON.stringify(event) };
    previousByKey.set(key, next);
    previousByGoogleId.set(event.id, next);
  }
  await runBatch(env, statements);
}
export async function cacheOccurrence(env: Env, event: GoogleEvent, generation: string): Promise<void> {
  await cacheOccurrences(env, [event], generation);
}

export async function syncCalendar(env: Env): Promise<void> {
  const owner = crypto.randomUUID();
  const now = new Date().toISOString();
  const lease = await env.DB.prepare('UPDATE calendar_state SET lease_owner=?,lease_until=? WHERE id=1 AND (lease_until IS NULL OR lease_until<?) RETURNING id').bind(owner, new Date(Date.now() + 180000).toISOString(), now).first();
  if (!lease) return;
  try {
    const state = await env.DB.prepare('SELECT sync_token FROM calendar_state WHERE id=1').first<{sync_token:string|null}>();
    const query = new URLSearchParams({ maxResults: '2500', showDeleted: 'true', singleEvents: 'false' });
    if (state?.sync_token) query.set('syncToken', state.sync_token);
    let source;
    try { source = await pages(env, query); }
    catch (error) {
      if (!(error instanceof CalendarError) || error.status !== 410) throw error;
      query.delete('syncToken');
      source = await pages(env, query);
    }
    if (!source.token) throw new CalendarError('The calendar refresh did not finish. Please try again.');
    const lower = new Date(); lower.setUTCFullYear(lower.getUTCFullYear() - 1);
    const upper = new Date(); upper.setUTCMonth(upper.getUTCMonth() + 18);
    const expanded = await pages(env, new URLSearchParams({ maxResults: '2500', showDeleted: 'true', singleEvents: 'true', timeMin: lower.toISOString(), timeMax: upper.toISOString(), timeZone: EVENT_TIME_ZONE }));
    // All remote pages are collected before mutating the cache. Never treat failed pagination as an empty calendar.
    const generation = crypto.randomUUID();
    const [previousSources, deleted] = await env.DB.batch<{google_id:string;json:string;occurrence_key:string}>([
      env.DB.prepare('SELECT google_id,json FROM calendar_sources'),
      env.DB.prepare('SELECT occurrence_key FROM event_tombstones'),
    ]);
    const sources = new Map(previousSources.results.map(item => [item.google_id,item.json]));
    const tombstones = new Set(deleted.results.map(item => item.occurrence_key));
    const isDeleted = (event:GoogleEvent):boolean => tombstones.has(event.id) || tombstones.has(occurrenceKey(event)) || tombstones.has(event.recurringEventId || '');
    const statements:D1PreparedStatement[]=[];
    // Google can return deleted resources with their old details; keep both caches subject to the same deletion markers.
    for(const cached of previousSources.results){
      if(isDeleted(JSON.parse(cached.json) as GoogleEvent))statements.push(env.DB.prepare('DELETE FROM calendar_sources WHERE google_id=?').bind(cached.google_id));
    }
    for (const event of source.items) {
      if(isDeleted(event))continue;
      let value=event;
      if(event.status==='cancelled'){
        const previous=sources.get(event.id);
        if(previous)value={...JSON.parse(previous) as GoogleEvent,...event};
      }
      statements.push(env.DB.prepare('INSERT INTO calendar_sources(google_id,json,seen_generation) VALUES(?,?,?) ON CONFLICT(google_id) DO UPDATE SET json=excluded.json,seen_generation=excluded.seen_generation').bind(event.id, JSON.stringify(value), generation));
    }
    await runBatch(env, statements);
    await cacheOccurrences(env, expanded.items, generation);
    const canceledMasters = source.items.filter(event => event.status === 'cancelled' && !event.recurringEventId);
    await runBatch(env, canceledMasters.map(event => env.DB.prepare("UPDATE event_occurrences SET status='canceled',raw_json=json_set(raw_json,'$.status','cancelled','$.updated',?) WHERE google_id=? OR series_id=?").bind(event.updated || new Date().toISOString(), event.id, event.id)));
    // A series replaced externally has no trustworthy relationship to the replacement. Preserve responses and surface the issue.
    const missing = await env.DB.prepare("SELECT id FROM event_occurrences WHERE seen_generation<>? AND start_instant>=? AND start_instant<? AND status<>'canceled' LIMIT 1").bind(generation, lower.toISOString(), upper.toISOString()).first();
    if (missing) {
      await env.DB.prepare("UPDATE event_occurrences SET status='canceled' WHERE seen_generation<>? AND start_instant>=? AND start_instant<?").bind(generation, lower.toISOString(), upper.toISOString()).run();
      await env.DB.prepare('UPDATE calendar_state SET issue=? WHERE id=1').bind('Some events were removed or replaced in Google Calendar. Their availability responses remain under canceled events. Please review them.').run();
    }
    await env.DB.prepare('UPDATE calendar_state SET sync_token=?,last_success=?,last_error=NULL WHERE id=1').bind(source.token, new Date().toISOString()).run();
    const incomplete=await env.DB.prepare("SELECT source_id,destination_id FROM calendar_operations WHERE stage='pending' AND created_at<? LIMIT 1").bind(new Date(Date.now()-180000).toISOString()).first<{source_id:string;destination_id:string|null}>();
    if(incomplete)await env.DB.prepare('UPDATE calendar_state SET issue=? WHERE id=1').bind(`A calendar change needs review (${incomplete.source_id}, ${incomplete.destination_id||''}). Responses were preserved.`).run();
  } catch (error) {
    await env.DB.prepare('UPDATE calendar_state SET last_error=? WHERE id=1').bind(error instanceof Error ? error.message : 'The calendar refresh failed.').run();
    throw error;
  } finally {
    await env.DB.prepare('UPDATE calendar_state SET lease_owner=NULL,lease_until=NULL WHERE id=1 AND lease_owner=?').bind(owner).run();
  }
}

export async function calendarHealth(env: Env): Promise<{last_success:string|null;last_error:string|null;issue:string|null}|null> {
  return env.DB.prepare('SELECT last_success,last_error,issue FROM calendar_state WHERE id=1').first();
}
