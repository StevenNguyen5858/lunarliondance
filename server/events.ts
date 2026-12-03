import { audit, HttpError, json, readJson, type Actor, type Env } from './platform';
import { getActiveMembers, requirePermissions } from './discord';
import { cacheOccurrence, cacheOccurrences, CalendarError, googleInstances, googleRequest, googleStart, occurrenceKey, syncCalendar, type GoogleEvent } from './calendar';
import { EVENT_TIME_ZONE, louisvilleInstant, parseRecurrence, recurrenceRule, rsvpIsOpen, type Availability, type EventInput, type EventScope, type MemberEvent, type PublicEvent, type RosterMember } from '../shared/events';

type Row = Record<string, unknown>;
const selectEvent = 'SELECT e.*,m.type,m.visibility,m.public_title,m.public_location,m.public_description,m.arrival,m.rsvp_enabled,m.rsvp_closed,m.rsvp_deadline FROM event_occurrences e JOIN event_metadata m ON m.google_id=e.metadata_id';
function requireActor(actor: Actor | null): Actor {
  if (!actor) throw new HttpError(401, 'Sign in with Discord to view the member calendar.');
  requirePermissions(actor, 'portal.access', 'calendar.read');
  return actor;
}
async function eventRow(env: Env, id: string): Promise<Row> {
  const row = await env.DB.prepare(`${selectEvent} WHERE e.id=?`).bind(id).first<Row>();
  if (!row) throw new HttpError(404, 'That event could not be found.');
  return row;
}
export function memberProjection(row: Row, response: Availability = null): MemberEvent {
  const raw = JSON.parse(String(row['raw_json'])) as GoogleEvent;
  const event: MemberEvent = {
    id: String(row['id']), googleId: String(row['google_id']), seriesId: row['series_id'] ? String(row['series_id']) : null,
    originalStart: String(row['original_start']), etag: String(row['etag']), title: String(row['title']),
    type: row['type'] as MemberEvent['type'], status: row['status'] as MemberEvent['status'],
    start: String(row['start']), end: String(row['end']), allDay: !!row['all_day'], location: String(row['location']), instructions: String(row['instructions']),
    arrival: String(row['arrival']), recurrence: parseRecurrence(raw.recurrence), visibility: row['visibility'] as MemberEvent['visibility'],
    publicTitle: String(row['public_title']), publicLocation: String(row['public_location']), publicDescription: String(row['public_description']),
    rsvpEnabled: !!row['rsvp_enabled'], rsvpClosed: !!row['rsvp_closed'], rsvpDeadline: String(row['rsvp_deadline']),
    response, rsvpOpen: false, frozen: !!row['frozen_at'], snapshotIssue: row['snapshot_issue'] ? String(row['snapshot_issue']) : null,
  };
  event.rsvpOpen = rsvpIsOpen(event);
  return event;
}
export function publicProjection(row: Row): PublicEvent {
  return { id: String(row['id']), title: String(row['public_title']), start: String(row['start']), end: String(row['end']), allDay: !!row['all_day'], location: String(row['public_location']), description: String(row['public_description']) };
}
function text(value: unknown, label: string, max: number, required = false): string {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) throw new HttpError(400, `${label} must ${required ? 'not be blank and ' : ''}be at most ${max} characters.`);
  return value.trim();
}
export function validateEvent(input: Record<string, unknown>): EventInput {
  const fields = ['title','type','status','start','end','allDay','location','instructions','arrival','recurrence','visibility','publicTitle','publicLocation','publicDescription','rsvpEnabled','rsvpClosed','rsvpDeadline'];
  if (Object.keys(input).some(key => !fields.includes(key))) throw new HttpError(400, 'The event contains an unsupported field.');
  const data: EventInput = {
    title: text(input['title'], 'Event name', 200, true), type: (input['type'] || 'other') as EventInput['type'],
    status: (input['status'] || 'confirmed') as EventInput['status'], start: text(input['start'], 'Start', 40, true), end: text(input['end'], 'End', 40, true),
    allDay: input['allDay'] === true, location: text(input['location'] ?? '', 'Location', 500), instructions: text(input['instructions'] ?? '', 'Member instructions', 10000),
    arrival: text(input['arrival'] ?? '', 'Arrival time', 40), recurrence: (input['recurrence'] || null) as EventInput['recurrence'],
    visibility: (input['visibility'] || 'members') as EventInput['visibility'], publicTitle: text(input['publicTitle'] ?? '', 'Public title', 200),
    publicLocation: text(input['publicLocation'] ?? '', 'Public location', 500), publicDescription: text(input['publicDescription'] ?? '', 'Public description', 4000),
    rsvpEnabled: input['rsvpEnabled'] !== false, rsvpClosed: input['rsvpClosed'] === true, rsvpDeadline: text(input['rsvpDeadline'] ?? '', 'RSVP deadline', 40),
  };
  if (!['performance','practice','other'].includes(data.type) || !['confirmed','tentative','canceled'].includes(data.status) || !['members','public'].includes(data.visibility)) throw new HttpError(400, 'Choose a valid type, status, and visibility.');
  for (const key of ['allDay','rsvpEnabled','rsvpClosed']) if (input[key] !== undefined && typeof input[key] !== 'boolean') throw new HttpError(400, 'Event settings must be true or false.');
  try {
    if (data.allDay && (!/^\d{4}-\d{2}-\d{2}$/.test(data.start) || !/^\d{4}-\d{2}-\d{2}$/.test(data.end))) throw new Error('All-day events require dates; the end date is exclusive.');
    if (louisvilleInstant(data.end) <= louisvilleInstant(data.start)) throw new Error('The event must end after it starts.');
    if (!data.allDay && (data.start.length <= 10 || data.end.length <= 10)) throw new Error('Timed events require a start and end time.');
    if (data.arrival) louisvilleInstant(data.arrival);
    if (data.rsvpDeadline) louisvilleInstant(data.rsvpDeadline);
    recurrenceRule(data.recurrence, data.allDay);
  } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : 'Enter valid dates.'); }
  if (data.visibility === 'public' && !data.publicTitle) throw new HttpError(400, 'Enter a separate public title before publishing this event.');
  return data;
}
function googleBody(data: EventInput): Partial<GoogleEvent> {
  return {
    summary: data.title, location: data.location, description: data.instructions,
    status: data.status === 'canceled' ? 'cancelled' : data.status,
    start: data.allDay ? { date: data.start } : { dateTime: louisvilleInstant(data.start), timeZone: EVENT_TIME_ZONE },
    end: data.allDay ? { date: data.end } : { dateTime: louisvilleInstant(data.end), timeZone: EVENT_TIME_ZONE },
    recurrence: recurrenceRule(data.recurrence, data.allDay),
  };
}
async function saveMetadata(env: Env, googleId: string, data: EventInput): Promise<void> {
  await env.DB.prepare(`INSERT INTO event_metadata(google_id,type,visibility,public_title,public_location,public_description,arrival,rsvp_enabled,rsvp_closed,rsvp_deadline) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(google_id) DO UPDATE SET type=excluded.type,visibility=excluded.visibility,public_title=excluded.public_title,public_location=excluded.public_location,public_description=excluded.public_description,arrival=excluded.arrival,rsvp_enabled=excluded.rsvp_enabled,rsvp_closed=excluded.rsvp_closed,rsvp_deadline=excluded.rsvp_deadline`)
    .bind(googleId, data.type, data.visibility, data.publicTitle, data.publicLocation, data.publicDescription, data.arrival ? louisvilleInstant(data.arrival) : '', data.rsvpEnabled ? 1 : 0, data.rsvpClosed ? 1 : 0, data.rsvpDeadline ? louisvilleInstant(data.rsvpDeadline) : '').run();
}
async function metadataScope(env: Env, row: Row, data: EventInput, scope: EventScope): Promise<void> {
  const series = String(row['series_id'] || row['google_id']);
  if (scope === 'series' && row['series_id']) {
    await saveMetadata(env, series, data);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM event_metadata WHERE google_id IN (SELECT google_id FROM event_occurrences WHERE series_id=?)').bind(series),
      env.DB.prepare('DELETE FROM event_metadata_ranges WHERE series_id=?').bind(series),
      env.DB.prepare('UPDATE event_occurrences SET metadata_id=? WHERE series_id=?').bind(series, series),
    ]);
  } else if (scope === 'following' && row['series_id']) {
    const metadataId = `${series}|${row['original_start']}`;
    await saveMetadata(env, metadataId, data);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO event_metadata_ranges(series_id,original_start,metadata_id) VALUES(?,?,?) ON CONFLICT(series_id,original_start) DO UPDATE SET metadata_id=excluded.metadata_id').bind(series, row['original_start'], metadataId),
      env.DB.prepare('DELETE FROM event_metadata_ranges WHERE series_id=? AND original_start>?').bind(series, row['original_start']),
      env.DB.prepare('DELETE FROM event_metadata WHERE google_id IN (SELECT google_id FROM event_occurrences WHERE series_id=? AND original_start>=?)').bind(series, row['original_start']),
      env.DB.prepare('UPDATE event_occurrences SET metadata_id=? WHERE series_id=? AND original_start>=?').bind(metadataId, series, row['original_start']),
    ]);
  } else {
    await saveMetadata(env, String(row['google_id']), data);
    await env.DB.prepare('UPDATE event_occurrences SET metadata_id=? WHERE id=?').bind(row['google_id'], row['id']).run();
  }
}
export async function freezeRosters(env: Env): Promise<void> {
  const now = new Date().toISOString();
  const at = "CASE WHEN e.status='canceled' THEN MIN(e.start_instant,COALESCE(CASE WHEN json_extract(e.raw_json,'$.status')='cancelled' THEN json_extract(e.raw_json,'$.updated') END,?)) ELSE e.start_instant END";
  const applicable = "e.frozen_at IS NULL AND (e.start_instant<=? OR e.status='canceled')";
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO event_rosters(event_id,discord_id,display_name,response)
      SELECT e.id,h.discord_id,h.display_name,r.response FROM event_occurrences e
      JOIN active_member_history h ON h.valid_from<=${at} AND (h.valid_until IS NULL OR h.valid_until>${at})
      LEFT JOIN event_responses r ON r.event_id=e.id AND r.discord_id=h.discord_id WHERE ${applicable}`).bind(now,now,now),
    env.DB.prepare(`UPDATE event_occurrences AS e SET frozen_at=${at},snapshot_issue=
      CASE WHEN EXISTS(SELECT 1 FROM discord_sync_observations o WHERE o.observed_at<=${at} AND o.observed_at>=strftime('%Y-%m-%dT%H:%M:%fZ',${at},'-10 minutes'))
      THEN NULL ELSE 'Discord membership was not observed near this event. This historical roster reflects only membership known at the time.' END WHERE ${applicable}`).bind(now,now,now,now),
  ]);
}
export async function availabilityRoster(env: Env, row: Row): Promise<RosterMember[]> {
  if (!row['frozen_at'] && (row['status'] === 'canceled' || String(row['start_instant']) <= new Date().toISOString())) await freezeRosters(env);
  const latest = await env.DB.prepare('SELECT frozen_at FROM event_occurrences WHERE id=?').bind(row['id']).first<{frozen_at:string|null}>();
  if (latest?.frozen_at) {
    const roster = await env.DB.prepare('SELECT discord_id,display_name,response FROM event_rosters WHERE event_id=? ORDER BY display_name COLLATE NOCASE').bind(row['id']).all<{discord_id:string;display_name:string;response:Availability}>();
    return roster.results.map(member => ({ discordId: member.discord_id, displayName: member.display_name, response: member.response }));
  }
  const [members, responses] = await Promise.all([getActiveMembers(env), env.DB.prepare('SELECT discord_id,response FROM event_responses WHERE event_id=?').bind(row['id']).all<{discord_id:string;response:Availability}>()]);
  const values = new Map(responses.results.map(item => [item.discord_id, item.response]));
  return members.map(member => ({ ...member, response: values.get(member.discordId) || null }));
}
export async function setOwnAvailability(env: Env, actor: Actor, id: string, response: Availability): Promise<void> {
  requirePermissions(actor, 'member.active');
  const row = await eventRow(env, id);
  if (!rsvpIsOpen(memberProjection(row))) throw new HttpError(409, 'Availability responses are closed for this event.');
  if(String(row['start_instant'])<=new Date().toISOString()){
    if(!row['frozen_at'])await freezeRosters(env);
    const eligible=await env.DB.prepare('SELECT discord_id FROM event_rosters WHERE event_id=? AND discord_id=?').bind(id,actor.discordId).first();
    if(!eligible)throw new HttpError(403,'You were not in this event’s historical availability roster.');
  }
  // Identity is supplied only by authenticated server context. No target member ID is accepted.
  const now=new Date().toISOString();
  const open="SELECT 1 FROM event_occurrences e JOIN event_metadata m ON m.google_id=e.metadata_id WHERE e.id=? AND e.status<>'canceled' AND m.rsvp_enabled=1 AND m.rsvp_closed=0 AND CASE WHEN m.rsvp_deadline='' THEN e.start_instant ELSE m.rsvp_deadline END>?";
  const write=response===null ? env.DB.prepare(`DELETE FROM event_responses WHERE event_id=? AND discord_id=? AND EXISTS(${open})`).bind(id,actor.discordId,id,now) : env.DB.prepare(`INSERT INTO event_responses(event_id,discord_id,response,updated_at) SELECT ?,?,?,? WHERE EXISTS(${open}) ON CONFLICT(event_id,discord_id) DO UPDATE SET response=excluded.response,updated_at=excluded.updated_at`).bind(id,actor.discordId,response,now,id,now);
  // The condition is repeated in the atomic write so a concurrent cancellation/deadline cannot accept a late response.
  const results=await env.DB.batch([write,env.DB.prepare(`UPDATE event_rosters SET response=? WHERE event_id=? AND discord_id=? AND EXISTS(${open})`).bind(response,id,actor.discordId,id,now)]);
  if(!results[0].meta.changes&&!rsvpIsOpen(memberProjection(await eventRow(env,id))))throw new HttpError(409,'Availability responses just closed for this event.');
}
function scopeValue(value: unknown): EventScope {
  if (value === undefined) return 'occurrence';
  if (!['occurrence','following','series'].includes(String(value))) throw new HttpError(400, 'Choose the affected recurrence scope.');
  return value as EventScope;
}
async function mutationLease<T>(env: Env, action: () => Promise<T>): Promise<T> {
  const owner = crypto.randomUUID();
  const lease = await env.DB.prepare('UPDATE calendar_state SET lease_owner=?,lease_until=? WHERE id=1 AND (lease_until IS NULL OR lease_until<?) RETURNING id').bind(owner, new Date(Date.now() + 180000).toISOString(), new Date().toISOString()).first();
  if (!lease) throw new HttpError(409, 'The calendar is synchronizing. Try again in a moment.');
  try { return await action(); }
  finally { await env.DB.prepare('UPDATE calendar_state SET lease_owner=NULL,lease_until=NULL WHERE id=1 AND lease_owner=?').bind(owner).run(); }
}

async function sourceEvent(env: Env, row: Row, scope: EventScope): Promise<GoogleEvent> {
  const id = scope === 'occurrence' ? String(row['google_id']) : String(row['series_id'] || row['google_id']);
  const source = await googleRequest<GoogleEvent>(env, `/${encodeURIComponent(id)}`);
  let etag = String(row['etag']);
  let cachedEvent = JSON.parse(String(row['raw_json'])) as GoogleEvent;
  if (scope !== 'occurrence' && row['series_id']) {
    const cached = await env.DB.prepare('SELECT json FROM calendar_sources WHERE google_id=?').bind(id).first<{json:string}>();
    if (!cached) throw new HttpError(409, 'The recurring series needs synchronization before it can be changed.');
    cachedEvent = JSON.parse(cached.json) as GoogleEvent;
    etag = cachedEvent.etag || '';
  }
  if (!etag || source.etag !== etag) throw new HttpError(409, 'This event changed in Google Calendar. Synchronize and reopen the event before saving.');
  return {...cachedEvent,...source,start:source.start||cachedEvent.start,end:source.end||cachedEvent.end,recurrence:source.recurrence||cachedEvent.recurrence};
}
export function trimRule(rules: string[] | undefined, cutoff: string): string[] {
  if (!rules?.length || rules.length !== 1 || !rules[0].startsWith('RRULE:')) throw new HttpError(409, 'This Google Calendar series has complex recurrence. Edit the series in Google Calendar, then synchronize.');
  let until:string;
  if (/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) {
    const day = new Date(`${cutoff}T00:00:00Z`);day.setUTCDate(day.getUTCDate()-1);until=day.toISOString().slice(0,10).replace(/-/g,'');
  } else until = new Date(Date.parse(louisvilleInstant(cutoff)) - 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z/, 'Z');
  return [rules[0].split(';').filter(item => !item.startsWith('COUNT=') && !item.startsWith('UNTIL=')).join(';') + `;UNTIL=${until}`];
}
function recurrencePattern(value:EventInput['recurrence']):string {
  return JSON.stringify(value ? {frequency:value.frequency,interval:value.interval,weekdays:[...(value.weekdays||[])].sort(),monthDay:value.monthDay||null,monthWeek:value.monthWeek||null} : null);
}
export function shiftSeriesTime(sourceTime:string, selectedTime:string, newTime:string, allDay:boolean):string {
  const local = (value:string):string => new Intl.DateTimeFormat('sv-SE',{timeZone:EVENT_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(louisvilleInstant(value))).replace(' ','T');
  if (allDay) return new Date(Date.parse(`${local(sourceTime).slice(0,10)}T00:00:00Z`) + Date.parse(`${newTime.slice(0,10)}T00:00:00Z`) - Date.parse(`${local(selectedTime).slice(0,10)}T00:00:00Z`)).toISOString().slice(0,10);
  const delta = Date.parse(`${local(newTime)}Z`) - Date.parse(`${local(selectedTime)}Z`);
  return louisvilleInstant(new Date(Date.parse(`${local(sourceTime)}Z`) + delta).toISOString().slice(0,19));
}
async function remapShiftedSeries(env:Env, source:GoogleEvent, updated:GoogleEvent, row:Row, data:EventInput):Promise<void> {
  const previous=memberProjection(row);
  if (updated.status==='cancelled' || recurrencePattern(parseRecurrence(source.recurrence))!==recurrencePattern(data.recurrence) || previous.allDay!==data.allDay) return;
  const old=await env.DB.prepare('SELECT * FROM event_occurrences WHERE series_id=? ORDER BY original_start').bind(source.id).all<Row>();
  if(!old.results.length)return;
  const shifted=old.results.map(item=>shiftSeriesTime(String(item['original_start']),previous.start,data.start,data.allDay));
  const lower=new Date(Math.min(...shifted.map(value=>Date.parse(louisvilleInstant(value))))-86400000).toISOString();
  const upper=new Date(Math.max(...shifted.map(value=>Date.parse(louisvilleInstant(value))))+86400000).toISOString();
  const replacements=await googleInstances(env,updated.id,lower,upper);
  const keys=new Map(replacements.map(event=>[louisvilleInstant(event.originalStartTime?.date||event.originalStartTime?.dateTime||googleStart(event)),event]));
  const assignments=old.results.map((item,index)=>({item,next:keys.get(louisvilleInstant(shifted[index]))})).filter(pair=>pair.next);
  // Free all old unique keys first, so a one-week shift cannot steal a neighboring occurrence's responses.
  const statements=old.results.map(item=>env.DB.prepare("UPDATE event_occurrences SET google_id=?,occurrence_key=?,status='canceled' WHERE id=?").bind(`retired:${item['id']}`,`retired:${item['id']}`,item['id']));
  for(const {item,next} of assignments)statements.push(env.DB.prepare('UPDATE event_occurrences SET google_id=?,occurrence_key=?,original_start=?,metadata_id=? WHERE id=?').bind(next!.id,occurrenceKey(next!),next!.originalStartTime?.date||next!.originalStartTime?.dateTime||googleStart(next!),updated.id,item['id']));
  await env.DB.batch(statements);
  await cacheOccurrences(env,replacements,crypto.randomUUID());
  if(assignments.length<old.results.length)await env.DB.prepare('UPDATE calendar_state SET issue=? WHERE id=1').bind('Some rescheduled occurrences could not be matched safely. Their original availability responses are preserved under canceled events.').run();
}
async function splitFollowing(env: Env, row: Row, data: EventInput): Promise<GoogleEvent> {
  const source = await sourceEvent(env, row, 'series');
  if (!source.recurrence?.length) throw new HttpError(400, 'This event is not a recurring series.');
  const before = trimRule(source.recurrence, String(row['original_start']));
  const operationId = crypto.randomUUID();
  const newId = crypto.randomUUID().replace(/-/g, '');
  await env.DB.prepare('INSERT INTO calendar_operations(id,operation,source_id,destination_id,stage,created_at) VALUES(?,?,?,?,?,?)').bind(operationId, 'split', source.id, newId, 'pending', new Date().toISOString()).run();
  const body = googleBody(data);
  const originalRecurrence = parseRecurrence(source.recurrence);
  const aligned = recurrencePattern(data.recurrence) === recurrencePattern(originalRecurrence);
  if (aligned && originalRecurrence?.count && data.recurrence?.count === originalRecurrence.count) {
    const before = await googleInstances(env,source.id,louisvilleInstant(googleStart(source)),louisvilleInstant(String(row['original_start'])));
    body.recurrence = recurrenceRule({...data.recurrence,count:Math.max(1,originalRecurrence.count-before.filter(item=>item.status!=='cancelled').length)},data.allDay);
  }
  const created = await googleRequest<GoogleEvent>(env, '', { method: 'POST', body: { ...body, id: newId } });
  await env.DB.prepare('INSERT INTO calendar_sources(google_id,json,seen_generation) VALUES(?,?,?) ON CONFLICT(google_id) DO UPDATE SET json=excluded.json').bind(created.id,JSON.stringify({...body,...created}),operationId).run();
  try { await googleRequest(env, `/${source.id}`, { method: 'PATCH', etag: source.etag, body: { recurrence: before } }); }
  catch (error) {
    try { await googleRequest(env, `/${created.id}`, { method: 'DELETE' }); }
    catch { await env.DB.prepare('UPDATE calendar_state SET issue=? WHERE id=1').bind(`A split could not be rolled back. Review Google series ${created.id} and ${source.id}.`).run(); }
    await env.DB.prepare('UPDATE calendar_operations SET stage=?,error=? WHERE id=?').bind('failed', error instanceof Error ? error.message : 'Split failed', operationId).run();
    throw error;
  }
  await saveMetadata(env, created.id, data);
  const old = await env.DB.prepare('SELECT * FROM event_occurrences WHERE series_id=? AND original_start>=? ORDER BY original_start').bind(source.id, row['original_start']).all<Row>();
  const min = new Date(Date.parse(louisvilleInstant(data.start)) - 86400000).toISOString();
  const max = new Date(Date.now() + 550 * 86400000).toISOString();
  const replacement = created.status==='cancelled' ? [] : created.recurrence?.length ? await googleInstances(env,created.id,min,max) : [created];
  // Only a deliberately split, unchanged recurrence pattern can establish occurrence correspondence.
  // Different weekday or interval rules leave previous responses attached to their canceled occurrences.
  const mapping:D1PreparedStatement[]=[];
  const matched:GoogleEvent[]=[];
  for (let index = 0; (aligned || !data.recurrence) && index < Math.min(old.results.length, replacement.length); index++) {
    const original = old.results[index]; const next = replacement[index];
    mapping.push(env.DB.prepare('UPDATE event_occurrences SET google_id=?,series_id=?,occurrence_key=?,original_start=?,metadata_id=? WHERE id=?').bind(next.id, next.recurringEventId||null, occurrenceKey(next), next.originalStartTime?.date || next.originalStartTime?.dateTime || googleStart(next), created.id, original['id']));
    matched.push(next);
  }
  if (created.status==='cancelled') {
    await env.DB.prepare("UPDATE event_occurrences SET status='canceled',raw_json=json_set(raw_json,'$.status','cancelled','$.updated',?) WHERE series_id=? AND original_start>=?").bind(new Date().toISOString(),source.id,row['original_start']).run();
    await freezeRosters(env);
    for (const original of old.results) {
      const oldEvent=JSON.parse(String(original['raw_json'])) as GoogleEvent;
      const originalStart=oldEvent.originalStartTime?.date||oldEvent.originalStartTime?.dateTime||String(original['original_start']);
      const suffix=oldEvent.originalStartTime?.date ? originalStart.replace(/-/g,'') : new Date(originalStart).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');
      const newEvent={...oldEvent,id:`${created.id}_${suffix}`,recurringEventId:created.id,status:'cancelled' as const};
      mapping.push(env.DB.prepare('UPDATE event_occurrences SET google_id=?,series_id=?,occurrence_key=?,metadata_id=? WHERE id=?').bind(newEvent.id,created.id,occurrenceKey(newEvent),created.id,original['id']));
      matched.push(newEvent);
    }
  } else if (!aligned || old.results.length > replacement.length) {
    await env.DB.prepare('UPDATE calendar_state SET issue=? WHERE id=1').bind('A series split changed its recurrence pattern or length. Responses for unmatched old occurrences remain preserved under canceled events.').run();
  }
  if(mapping.length)await env.DB.batch(mapping);
  if(matched.length)await cacheOccurrences(env,matched,operationId);
  await env.DB.prepare('UPDATE calendar_operations SET stage=? WHERE id=?').bind('complete', operationId).run();
  return created;
}

async function deleteEvent(env: Env, actor: Actor, row: Row, scope: EventScope): Promise<void> {
  requirePermissions(actor, 'event.delete');
  const id = String(scope === 'occurrence' ? row['google_id'] : row['series_id'] || row['google_id']);
  try {
    const source = await sourceEvent(env, row, scope);
    if (scope === 'following' && row['series_id']) await googleRequest(env, `/${id}`, { method: 'PATCH', etag: source.etag, body: { recurrence: trimRule(source.recurrence, String(row['original_start'])) } });
    else await googleRequest(env, `/${id}`, { method: 'DELETE', etag: source.etag });
  } catch (error) {
    if (!(error instanceof CalendarError) || ![404,410].includes(error.status)) throw error;
  }
  const condition = scope === 'occurrence' || !row['series_id'] ? 'id=?' : scope === 'series' ? 'series_id=?' : 'series_id=? AND original_start>=?';
  const values = condition === 'id=?' ? [row['id']] : scope === 'series' ? [row['series_id']] : [row['series_id'],row['original_start']];
  const targets = await env.DB.prepare(`SELECT occurrence_key,google_id,metadata_id FROM event_occurrences WHERE ${condition}`).bind(...values).all<{occurrence_key:string;google_id:string;metadata_id:string}>();
  const ranges = row['series_id'] && scope !== 'occurrence' ? await env.DB.prepare(`SELECT metadata_id FROM event_metadata_ranges WHERE series_id=?${scope==='following'?' AND original_start>=?':''}`).bind(...(scope==='following'?[row['series_id'],row['original_start']]:[row['series_id']])).all<{metadata_id:string}>() : {results:[]};
  const metadataIds=[...new Set([id,...targets.results.flatMap(target=>[target.google_id,target.metadata_id]),...ranges.results.map(range=>range.metadata_id)])];
  const statements = targets.results.map(target => env.DB.prepare('INSERT OR IGNORE INTO event_tombstones(occurrence_key,deleted_at) VALUES(?,?)').bind(target.occurrence_key, new Date().toISOString()));
  if (scope === 'series' || !row['series_id']) statements.push(env.DB.prepare('INSERT OR IGNORE INTO event_tombstones(occurrence_key,deleted_at) VALUES(?,?)').bind(id, new Date().toISOString()));
  statements.push(env.DB.prepare(`DELETE FROM event_occurrences WHERE ${condition}`).bind(...values));
  if(row['series_id']&&scope!=='occurrence')statements.push(env.DB.prepare(`DELETE FROM event_metadata_ranges WHERE series_id=?${scope==='following'?' AND original_start>=?':''}`).bind(...(scope==='following'?[row['series_id'],row['original_start']]:[row['series_id']])));
  statements.push(env.DB.prepare('DELETE FROM event_metadata WHERE google_id IN (SELECT value FROM json_each(?)) AND google_id NOT IN (SELECT metadata_id FROM event_occurrences) AND google_id NOT IN (SELECT metadata_id FROM event_metadata_ranges) AND (?=1 OR google_id<>?)').bind(JSON.stringify(metadataIds),scope==='series'||!row['series_id']?1:0,row['series_id']||''));
  if(scope!=='following')statements.push(env.DB.prepare('DELETE FROM calendar_sources WHERE google_id=?').bind(id));
  await env.DB.batch(statements);
  await audit(env, actor, 'event.permanently_deleted', String(row['id']), scope);
}

export async function handleEventRoutes(request: Request, env: Env, path: string, inputActor: Actor | null): Promise<Response | null> {
  if (path === '/public/events' && request.method === 'GET') {
    const state = await env.DB.prepare('SELECT last_success FROM calendar_state WHERE id=1').first<{last_success:string|null}>();
    if (!state?.last_success || Date.parse(state.last_success) < Date.now() - 300000) await syncCalendar(env);
    const rows = await env.DB.prepare(`${selectEvent} WHERE e.status='confirmed' AND m.visibility='public' AND trim(m.public_title)<>'' AND e.start_instant>? ORDER BY e.start_instant LIMIT 100`).bind(new Date().toISOString()).all<Row>();
    return json({ events: rows.results.map(publicProjection) });
  }
  if (!path.startsWith('/events') && path !== '/rsvps') return null;
  const actor = requireActor(inputActor);
  if ((path === '/events' || path === '/rsvps') && request.method === 'GET') {
    const url = new URL(request.url);
    const from = url.searchParams.get('from') || new Date(Date.now() - 30 * 86400000).toISOString();
    const to = url.searchParams.get('to') || new Date(Date.now() + 550 * 86400000).toISOString();
    if (!Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to)) || Date.parse(to) - Date.parse(from) > 760 * 86400000) throw new HttpError(400, 'Choose a calendar range of at most two years.');
    const rows = await env.DB.prepare(`${selectEvent} WHERE e.start_instant>=? AND e.start_instant<? ORDER BY e.start_instant LIMIT 1500`).bind(new Date(from).toISOString(), new Date(to).toISOString()).all<Row>();
    const responses = await env.DB.prepare('SELECT event_id,response FROM event_responses WHERE discord_id=?').bind(actor.discordId).all<{event_id:string;response:Availability}>();
    const own = new Map(responses.results.map(item => [item.event_id,item.response]));
    return json({ events: rows.results.map(row => memberProjection(row, own.get(String(row['id'])) || null)) });
  }
  if (path === '/events' && request.method === 'POST') {
    requirePermissions(actor, 'event.create');
    const body = await readJson<{event:Record<string,unknown>;submissionId:string}>(request);
    const data = validateEvent(body.event || {});
    if (!/^[a-f0-9]{32}$/.test(body.submissionId || '')) throw new HttpError(400, 'A valid event submission identifier is required.');
    if (data.status === 'canceled') requirePermissions(actor, 'event.delete');
    if (!data.rsvpEnabled || data.rsvpClosed || data.rsvpDeadline) requirePermissions(actor, 'rsvp.manage');
    const created = await mutationLease(env, async () => {
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(data)));
      const payloadHash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
      const bodyValue = { ...googleBody(data), id: body.submissionId, extendedProperties: { private: { lunarCreator: actor.discordId, lunarSubmission: body.submissionId, lunarPayload:payloadHash } } };
      let event: GoogleEvent;
      try { event = await googleRequest<GoogleEvent>(env, '', { method: 'POST', body: bodyValue }); }
      catch (error) {
        // Google IDs make retries idempotent; a timed-out insert is resolved by reading the same identifier.
        try {
          event = await googleRequest<GoogleEvent>(env, `/${body.submissionId}`);
          if (event.extendedProperties?.private?.['lunarCreator'] !== actor.discordId || event.extendedProperties?.private?.['lunarSubmission'] !== body.submissionId || event.extendedProperties?.private?.['lunarPayload']!==payloadHash) throw new HttpError(409, 'This submission was already used for different event details. Open the existing event or start a new event.');
        }
        catch (readError) { if(readError instanceof HttpError && readError.status===409)throw readError;throw error; }
      }
      await saveMetadata(env, event.id, data);
      if (!event.recurrence?.length) await cacheOccurrence(env, event, crypto.randomUUID());
      return event;
    });
    await syncCalendar(env);
    await audit(env, actor, 'event.created', created.id);
    return json({ ok: true, googleId: created.id }, 201);
  }
  const match = path.match(/^\/events\/([^/]+)(?:\/(availability|rsvp|settings))?$/);
  if (!match) return null;
  const id = decodeURIComponent(match[1]);
  const row = await eventRow(env, id);
  if (request.method === 'GET' && !match[2]) {
    const own = await env.DB.prepare('SELECT response FROM event_responses WHERE event_id=? AND discord_id=?').bind(id, actor.discordId).first<{response:Availability}>();
    const roster = await availabilityRoster(env, row);
    const event = memberProjection(await eventRow(env,id), own?.response || null);
    if (row['series_id']) {
      const master = await env.DB.prepare('SELECT json FROM calendar_sources WHERE google_id=?').bind(row['series_id']).first<{json:string}>();
      if (master) event.recurrence = parseRecurrence((JSON.parse(master.json) as GoogleEvent).recurrence);
    }
    return json({ event, roster });
  }
  if (request.method === 'GET' && match[2] === 'availability') return json({ roster: await availabilityRoster(env, row) });
  if (request.method === 'PUT' && match[2] === 'rsvp') {
    const body = await readJson<{response:Availability}>(request);
    if (Object.keys(body).some(key => key !== 'response') || ![null,'yes','no'].includes(body.response)) throw new HttpError(400, 'Choose Yes, No, or withdraw your own response.');
    await setOwnAvailability(env, actor, id, body.response);
    return json({ ok: true });
  }
  if (request.method === 'PUT' && match[2] === 'settings') {
    requirePermissions(actor, 'rsvp.manage');
    const body = await readJson<{rsvpEnabled:boolean;rsvpClosed:boolean;rsvpDeadline:string;scope:EventScope}>(request);
    if (Object.keys(body).some(key => !['rsvpEnabled','rsvpClosed','rsvpDeadline','scope'].includes(key)) || typeof body.rsvpEnabled !== 'boolean' || typeof body.rsvpClosed !== 'boolean') throw new HttpError(400, 'Choose valid RSVP settings.');
    const previous = memberProjection(row);
    const deadline = text(body.rsvpDeadline, 'RSVP deadline', 40);
    try { if (deadline) louisvilleInstant(deadline); } catch { throw new HttpError(400, 'Enter a valid RSVP deadline.'); }
    await mutationLease(env, () => metadataScope(env, row, { ...previous, rsvpEnabled: body.rsvpEnabled, rsvpClosed: body.rsvpClosed, rsvpDeadline: deadline }, scopeValue(body.scope)));
    await audit(env, actor, 'event.rsvp_settings_updated', id, scopeValue(body.scope));
    return json({ok:true});
  }
  if (request.method === 'DELETE' && !match[2]) {
    const body = await readJson<{scope:EventScope;confirm:string}>(request);
    if (body.confirm !== 'DELETE') throw new HttpError(400, 'Confirm permanent deletion with DELETE.');
    await mutationLease(env, () => deleteEvent(env, actor, row, scopeValue(body.scope)));
    return json({ ok: true });
  }
  if (request.method === 'PATCH' && !match[2]) {
    const body = await readJson<{event:Record<string,unknown>;scope:EventScope;etag:string}>(request);
    const scope = scopeValue(body.scope);
    const data = validateEvent(body.event || {});
    const previous = memberProjection(row);
    if (row['series_id'] && scope !== 'occurrence') {
      const cached=await env.DB.prepare('SELECT json FROM calendar_sources WHERE google_id=?').bind(row['series_id']).first<{json:string}>();
      if(cached)previous.recurrence=parseRecurrence((JSON.parse(cached.json) as GoogleEvent).recurrence);
    }
    const scheduleFields: (keyof EventInput)[] = ['title','type','start','end','allDay','location','instructions','arrival','recurrence','visibility','publicTitle','publicLocation','publicDescription'];
    const equal=(key:keyof EventInput):boolean=>{
      if(key==='recurrence'&&scope==='occurrence'&&row['series_id'])return true;
      if(['start','end','arrival','rsvpDeadline'].includes(key))return (data[key]?louisvilleInstant(String(data[key])):'')===(previous[key]?louisvilleInstant(String(previous[key])):'');
      return JSON.stringify(data[key])===JSON.stringify(previous[key]);
    };
    if (scheduleFields.some(key => !equal(key))) requirePermissions(actor, 'event.edit');
    if (data.status !== previous.status) requirePermissions(actor, data.status === 'canceled' || previous.status === 'canceled' ? 'event.delete' : 'event.edit');
    if (['rsvpEnabled','rsvpClosed','rsvpDeadline'].some(key => !equal(key as keyof EventInput))) requirePermissions(actor, 'rsvp.manage');
    if (body.etag !== row['etag']) throw new HttpError(409, 'This event changed. Refresh it before saving.');
    await mutationLease(env, async () => {
      if (scope === 'following' && row['series_id']) { await splitFollowing(env, row, data); return; }
      const source = await sourceEvent(env, row, scope);
      const patch = googleBody(data);
      if (scope === 'occurrence' && row['series_id']) delete patch.recurrence;
      if (scope === 'series' && row['series_id']) {
        const originalRecurrence=parseRecurrence(source.recurrence);
        if(source.recurrence?.length && !originalRecurrence)throw new HttpError(409,'This imported recurrence pattern must be edited in Google Calendar. Individual occurrences can still be edited here.');
        if(data.recurrence)patch.recurrence=[...recurrenceRule(data.recurrence,data.allDay),...(source.recurrence||[]).filter(rule=>!rule.startsWith('RRULE:'))];
        const start = shiftSeriesTime(googleStart(source), String(row['start']), data.start, data.allDay);
        const end = shiftSeriesTime(source.end?.date || source.end?.dateTime || '', String(row['end']), data.end, data.allDay);
        patch.start = data.allDay ? {date:start} : {dateTime:start,timeZone:EVENT_TIME_ZONE};
        patch.end = data.allDay ? {date:end} : {dateTime:end,timeZone:EVENT_TIME_ZONE};
      }
      const updated = await googleRequest<GoogleEvent>(env, `/${source.id}`, { method: 'PATCH', etag: source.etag, body: patch });
      if (data.status === 'canceled' && previous.status !== 'canceled') {
        await env.DB.prepare("UPDATE event_occurrences SET status='canceled',raw_json=json_set(raw_json,'$.status','cancelled','$.updated',?) WHERE google_id=? OR series_id=?").bind(updated.updated||new Date().toISOString(),updated.id,scope==='series'?updated.id:'').run();
        await freezeRosters(env);
      }
      await metadataScope(env, row, data, scope);
      if (scope==='series' && row['series_id'] && louisvilleInstant(data.start)!==louisvilleInstant(previous.start)) await remapShiftedSeries(env,source,updated,row,data);
      if (!updated.recurrence?.length) await cacheOccurrence(env, updated, crypto.randomUUID());
      if (data.status === 'canceled') await env.DB.prepare("UPDATE event_occurrences SET status='canceled' WHERE google_id=? OR series_id=?").bind(updated.id, scope === 'series' ? updated.id : '').run();
      if ((previous.status === 'canceled' && data.status !== 'canceled') || (Date.parse(louisvilleInstant(previous.start))<=Date.now() && Date.parse(louisvilleInstant(data.start))>Date.now())) {
        const condition = scope === 'series' && row['series_id'] ? 'series_id=?' : 'id=?';
        const key = scope === 'series' && row['series_id'] ? row['series_id'] : row['id'];
        await env.DB.batch([
          env.DB.prepare(`DELETE FROM event_rosters WHERE event_id IN (SELECT id FROM event_occurrences WHERE ${condition} AND start_instant>?)`).bind(key,new Date().toISOString()),
          env.DB.prepare(`UPDATE event_occurrences SET frozen_at=NULL,snapshot_issue=NULL WHERE ${condition} AND start_instant>?`).bind(key,new Date().toISOString()),
        ]);
      }
    });
    await syncCalendar(env);
    await audit(env, actor, 'event.updated', id, scope);
    return json({ ok: true });
  }
  return null;
}
