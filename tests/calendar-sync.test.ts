import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cacheOccurrence, cacheOccurrences, syncCalendar, type GoogleEvent } from '../server/calendar';
import type { Env } from '../server/platform';
import { testDatabase } from './d1';

const human = '333333333333333333';
function event(id = 'event1', offset = 10): GoogleEvent {
  return { id, summary: 'Private calendar title', location: 'Private location', description: 'Member instructions', status: 'confirmed', etag: 'etag1', start: { dateTime: new Date(Date.now() + offset * 86400000).toISOString() }, end: { dateTime: new Date(Date.now() + offset * 86400000 + 3600000).toISOString() } };
}
async function environment(db: ReturnType<typeof testDatabase>): Promise<Env> {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: 'SHA-256' }, true, ['sign','verify']);
  const bytes = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  return { DB: db as unknown as D1Database, GOOGLE_CALENDAR_ID: 'private@example.com', GOOGLE_SERVICE_ACCOUNT_EMAIL: `${crypto.randomUUID()}@test.invalid`, GOOGLE_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...bytes))}\n-----END PRIVATE KEY-----` } as Env;
}

test('full reconciliation after an expired Google token preserves stable identity, application metadata, and responses', async () => {
  const db = testDatabase(['0001_identity.sql','0002_calendar.sql']);
  const env = await environment(db);
  const original = event();
  await cacheOccurrence(env, original, 'old-generation');
  const row = db.sqlite.prepare('SELECT id FROM event_occurrences').get();
  db.sqlite.prepare("UPDATE event_metadata SET visibility='public',public_title='Approved public title',rsvp_enabled=0 WHERE google_id=?").run(original.id);
  db.sqlite.prepare('INSERT INTO event_responses(event_id,discord_id,response,updated_at) VALUES(?,?,?,?)').run(row?.['id'], human, 'yes', new Date().toISOString());
  db.sqlite.prepare("UPDATE calendar_state SET sync_token='expired-token' WHERE id=1").run();
  const changed = { ...original, summary: 'Rescheduled title', etag: 'etag2', start: { dateTime: new Date(Date.parse(original.start!.dateTime!) + 3600000).toISOString() }, end: { dateTime: new Date(Date.parse(original.end!.dateTime!) + 3600000).toISOString() } };
  const originalFetch = globalThis.fetch;
  let expired = false;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'local-test-token', expires_in: 3600 });
    if (url.searchParams.has('syncToken')) { expired = true; return new Response('{}', { status: 410 }); }
    return Response.json({ items: [changed], ...(url.searchParams.get('singleEvents') === 'false' ? { nextSyncToken: 'new-token' } : {}) });
  };
  try {
    await syncCalendar(env);
    assert.equal(expired, true);
    assert.equal(db.sqlite.prepare('SELECT id FROM event_occurrences').get()?.['id'], row?.['id']);
    assert.equal(db.sqlite.prepare('SELECT title FROM event_occurrences').get()?.['title'], 'Rescheduled title');
    assert.equal(db.sqlite.prepare('SELECT response FROM event_responses').get()?.['response'], 'yes');
    assert.equal(db.sqlite.prepare('SELECT public_title FROM event_metadata').get()?.['public_title'], 'Approved public title');
    assert.equal(db.sqlite.prepare('SELECT rsvp_enabled FROM event_metadata').get()?.['rsvp_enabled'], 0);
    assert.equal(db.sqlite.prepare('SELECT sync_token FROM calendar_state').get()?.['sync_token'], 'new-token');
  } finally { globalThis.fetch = originalFetch; db.sqlite.close(); }
});

test('failed expanded-event pagination leaves the last complete calendar cache and token intact', async () => {
  const db = testDatabase(['0001_identity.sql','0002_calendar.sql']);
  const env = await environment(db);
  await cacheOccurrence(env, event(), 'retained-generation');
  db.sqlite.prepare("UPDATE calendar_state SET sync_token='retained-token',last_success='2020-01-01' WHERE id=1").run();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'local-test-token', expires_in: 3600 });
    if (url.searchParams.get('singleEvents') === 'false') return Response.json({ items: [], nextSyncToken: 'not-yet-committed' });
    if (url.searchParams.has('pageToken')) return new Response('{}', { status: 500 });
    return Response.json({ items: [{ ...event(), summary: 'Must not replace cache' }], nextPageToken: 'page2' });
  };
  try {
    await assert.rejects(syncCalendar(env), /could not complete/);
    assert.equal(db.sqlite.prepare('SELECT title FROM event_occurrences').get()?.['title'], 'Private calendar title');
    assert.equal(db.sqlite.prepare('SELECT seen_generation FROM event_occurrences').get()?.['seen_generation'], 'retained-generation');
    const state = db.sqlite.prepare('SELECT sync_token,last_success,last_error FROM calendar_state').get();
    assert.equal(state?.['sync_token'], 'retained-token');
    assert.equal(state?.['last_success'], '2020-01-01');
    assert.match(String(state?.['last_error']), /could not complete/);
  } finally { globalThis.fetch = originalFetch; db.sqlite.close(); }
});

test('a recurring calendar horizon caches in a bounded number of D1 calls and respects deletion markers', async () => {
  const db = testDatabase(['0001_identity.sql','0002_calendar.sql']);
  const env = { DB: db as unknown as D1Database } as Env;
  const events = Array.from({ length: 130 }, (_, index) => ({ ...event(`series_${index}`, index), recurringEventId: 'series', originalStartTime: event(`unused`, index).start }));
  db.sqlite.prepare('INSERT INTO event_tombstones(occurrence_key,deleted_at) VALUES(?,?)').run(`series|${events[0].originalStartTime?.dateTime}`, new Date().toISOString());
  db.resetCalls();
  try {
    await cacheOccurrences(env, events, 'generation');
    assert.ok(db.calls <= 3, `Expected bounded batches, received ${db.calls} D1 calls`);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM event_occurrences').get()?.['count'], 129);
  } finally { db.sqlite.close(); }
});

test('synchronization cannot restore permanently deleted details in either calendar cache', async () => {
  const db = testDatabase(['0001_identity.sql','0002_calendar.sql']);
  const env = await environment(db);
  const removedSingle = event('deleted-single');
  const removedSeries = { ...event('deleted-series'), recurrence: ['RRULE:FREQ=WEEKLY'] };
  const removedChild = { ...event('deleted-series-instance'), recurringEventId: removedSeries.id, originalStartTime: removedSeries.start };
  const removedOccurrence = { ...event('deleted-occurrence'), recurringEventId: 'retained-series', originalStartTime: event('unused',11).start };
  const retained = { ...event('retained-occurrence',12), recurringEventId: 'retained-series', originalStartTime: event('unused',12).start };
  const deleted = [removedSingle,removedSeries,removedChild,removedOccurrence];
  for(const key of [removedSingle.id,removedSeries.id,`${removedOccurrence.recurringEventId}|${removedOccurrence.originalStartTime.dateTime}`]){
    db.sqlite.prepare('INSERT INTO event_tombstones(occurrence_key,deleted_at) VALUES(?,?)').run(key,new Date().toISOString());
  }
  // Also clean up a raw resource left by an earlier synchronization, rather than just blocking future inserts.
  for(const resource of deleted)db.sqlite.prepare('INSERT INTO calendar_sources(google_id,json,seen_generation) VALUES(?,?,?)').run(resource.id,JSON.stringify(resource),'old-generation');
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async input=>{
    const url=new URL(String(input));
    if(url.hostname==='oauth2.googleapis.com')return Response.json({access_token:'local-test-token',expires_in:3600});
    return Response.json({items:[...deleted,retained],...(url.searchParams.get('singleEvents')==='false'?{nextSyncToken:'new-token'}:{})});
  };
  try{
    await syncCalendar(env);
    assert.deepEqual(db.sqlite.prepare('SELECT google_id FROM calendar_sources').all().map(row=>row['google_id']),[retained.id]);
    assert.deepEqual(db.sqlite.prepare('SELECT google_id FROM event_occurrences').all().map(row=>row['google_id']),[retained.id]);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM event_metadata').get()?.['count'],1);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM event_tombstones').get()?.['count'],3);
  }finally{globalThis.fetch=originalFetch;db.sqlite.close();}
});
