import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectivePermissions, getActiveMembers, getActiveMembersAt, getActor, requirePermissions, rosterEvidence, syncDiscord, ADMIN_ROLE_ID, PERMISSIONS } from '../server/discord';
import { type Actor, type Env } from '../server/platform';
import { testDatabase } from './d1';

const guild = '111111111111111111';
const role = '222222222222222222';
const human = '333333333333333333';
const bot = '444444444444444444';
const roles = [{ id: guild, name: '@everyone', color: 0, position: 0 }, { id: role, name: 'Team', color: 123, position: 1 }, { id: ADMIN_ROLE_ID, name: 'Officers', color: 0, position: 2 }];
function environment(db: ReturnType<typeof testDatabase>): Env { return { DB: db as unknown as D1Database, DISCORD_BOT_TOKEN: 'test', DISCORD_GUILD_ID: guild } as Env; }

test('permissions are additive, role-ID based, and the protected role alone receives all permissions', () => {
  const grants = new Map([[role, ['member.active' as const]], [guild, ['portal.access' as const]]]);
  const valid = new Set([role, guild, ADMIN_ROLE_ID]);
  assert.deepEqual(effectivePermissions([role, guild], grants, valid), ['member.active', 'portal.access']);
  assert.deepEqual(effectivePermissions([ADMIN_ROLE_ID], grants, valid), [...PERMISSIONS]);
  assert.deepEqual(effectivePermissions([role], grants, new Set()), []);
  assert.throws(() => requirePermissions({ permissions: ['member.active'] } as Actor, 'portal.access'), /do not allow/);
  assert.throws(() => requirePermissions(null, 'calendar.read'), /sign in/);
});

test('successful synchronization includes never-authenticated humans, excludes bots, and retains temporal roster names', async () => {
  const db = testDatabase();
  db.sqlite.prepare('INSERT INTO discord_roles(role_id,name,synced_at) VALUES (?,?,?)').run(role, 'Team', '2000-01-01');
  db.sqlite.prepare('INSERT INTO role_permissions(role_id,permission) VALUES (?,?)').run(role, 'member.active');
  const originalFetch = globalThis.fetch;
  let nickname = 'Server nickname';
  let fetchedRoles = roles;
  globalThis.fetch = async input => new Response(JSON.stringify(String(input).endsWith('/roles') ? fetchedRoles : [
    { user: { id: human, username: 'username', global_name: 'Global name' }, nick: nickname, roles: [role] },
    { user: { id: bot, username: 'bot', bot: true }, roles: [role] },
  ]), { headers: { 'Content-Type': 'application/json' } });
  try {
    const env = environment(db);
    await syncDiscord(env);
    assert.deepEqual(await getActiveMembers(env), [{ discordId: human, displayName: 'Server nickname' }]);
    assert.equal((await rosterEvidence(env, new Date().toISOString())).reliable, true);
    assert.equal((await rosterEvidence(env, '2000-01-01T00:00:00.000Z')).reliable, false);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM auth_user').get()?.['count'], 0);
    const before = new Date().toISOString();
    await new Promise(resolve => setTimeout(resolve, 5));
    nickname = 'New nickname';
    await syncDiscord(env);
    assert.deepEqual(await getActiveMembersAt(env, before), [{ discordId: human, displayName: 'Server nickname' }]);
    assert.deepEqual(await getActiveMembers(env), [{ discordId: human, displayName: 'New nickname' }]);
    assert.throws(() => db.sqlite.prepare('INSERT INTO role_permissions(role_id,permission) VALUES (?,?)').run(ADMIN_ROLE_ID, 'portal.access'), /CHECK/);
    fetchedRoles = roles.filter(item => item.id !== role);
    await syncDiscord(env);
    assert.deepEqual(await getActiveMembers(env), []);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM role_permissions').get()?.['count'], 0);
  } finally { globalThis.fetch = originalFetch; db.sqlite.close(); }
});

test('failed Discord pagination preserves the last successful roster and permission grants', async () => {
  const db = testDatabase();
  db.sqlite.prepare('INSERT INTO discord_roles(role_id,name,synced_at) VALUES (?,?,?)').run(role, 'Team', '2000-01-01');
  db.sqlite.prepare('INSERT INTO role_permissions(role_id,permission) VALUES (?,?)').run(role, 'member.active');
  db.sqlite.prepare('INSERT INTO discord_members(discord_id,display_name,username,synced_at) VALUES (?,?,?,?)').run(human, 'Retained member', 'username', '2000-01-01');
  db.sqlite.prepare('INSERT INTO discord_member_roles(discord_id,role_id) VALUES (?,?)').run(human, role);
  db.sqlite.prepare("UPDATE sync_state SET last_success='2000-01-01' WHERE name='discord'").run();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => new Response(JSON.stringify(String(input).endsWith('/roles') ? roles : { error: 'not a member page' }), { headers: { 'Content-Type': 'application/json' } });
  try {
    await assert.rejects(syncDiscord(environment(db)), /Could not load Discord members/);
    assert.deepEqual(await getActiveMembers(environment(db)), [{ discordId: human, displayName: 'Retained member' }]);
    const state = db.sqlite.prepare("SELECT * FROM sync_state WHERE name='discord'").get();
    assert.equal(state?.['last_success'], '2000-01-01');
    assert.match(String(state?.['last_error']), /Could not load Discord members/);
  } finally { globalThis.fetch = originalFetch; db.sqlite.close(); }
});

async function authenticatedRequest(db: ReturnType<typeof testDatabase>, env: Env): Promise<Request> {
  env.SITE_URL = 'https://lunar.example';
  env.BETTER_AUTH_SECRET = 'IqU1hrJdFG6tdpsUu62PjEb7xVf5Bne54UV4wxGpPe8';
  env.DISCORD_CLIENT_ID = '555555555555555555';
  env.DISCORD_CLIENT_SECRET = 'not-an-external-credential';
  const now = Date.now();
  db.sqlite.prepare('INSERT INTO auth_user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('test-user', 'Authenticated user', 'test@example.com', 1, now, now);
  db.sqlite.prepare('INSERT INTO auth_account(id,account_id,provider_id,user_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('test-account', human, 'discord', 'test-user', now, now);
  db.sqlite.prepare('INSERT INTO auth_session(id,expires_at,token,created_at,updated_at,user_id) VALUES(?,?,?,?,?,?)').run('test-session', now + 86400000, 'session-token', now, now, 'test-user');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.BETTER_AUTH_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('session-token'));
  const cookie = encodeURIComponent(`session-token.${btoa(String.fromCharCode(...new Uint8Array(signature)))}`);
  return new Request(`${env.SITE_URL}/api/v1/me`, { headers: { Cookie: `__Secure-better-auth.session_token=${cookie}` } });
}

test('sensitive actions recheck Discord role revocation even while the cached administrator roster is fresh', async () => {
  const db = testDatabase();
  const env = environment(db);
  const request = await authenticatedRequest(db, env);
  db.sqlite.prepare('INSERT INTO discord_roles(role_id,name,synced_at) VALUES (?,?,?)').run(ADMIN_ROLE_ID, 'Admin', new Date().toISOString());
  db.sqlite.prepare('INSERT INTO discord_members(discord_id,display_name,username,synced_at) VALUES (?,?,?,?)').run(human, 'Cached admin', 'username', new Date().toISOString());
  db.sqlite.prepare('INSERT INTO discord_member_roles(discord_id,role_id) VALUES (?,?)').run(human, ADMIN_ROLE_ID);
  db.sqlite.prepare("UPDATE sync_state SET last_success=? WHERE name='discord'").run(new Date().toISOString());
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => new Response(JSON.stringify(String(input).endsWith('/roles') ? roles : { user: { id: human, username: 'username' }, roles: [] }));
  try {
    const cached = await getActor(request, env);
    assert.equal(cached?.isAdmin, true);
    const verified = await getActor(request, env, { sensitive: true });
    assert.equal(verified?.isAdmin, false);
    assert.deepEqual(verified?.permissions, []);
    assert.throws(() => requirePermissions(verified, 'event.delete'), /do not allow/);
  } finally { globalThis.fetch = originalFetch; db.sqlite.close(); }
});

test('stale cached membership never grants private access when Discord verification is unavailable', async () => {
  const db = testDatabase();
  const env = environment(db);
  const request = await authenticatedRequest(db, env);
  db.sqlite.prepare("UPDATE sync_state SET last_success='2000-01-01' WHERE name='discord'").run();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Discord unavailable'); };
  try { await assert.rejects(getActor(request, env), /Discord unavailable/); }
  finally { globalThis.fetch = originalFetch; db.sqlite.close(); }
});
