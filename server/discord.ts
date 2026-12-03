import { createAuth } from './auth';
import { Actor, ADMIN_ROLE_ID, audit, Env, HttpError, json, PERMISSIONS, Permission, readJson } from './platform';

export { ADMIN_ROLE_ID, PERMISSIONS } from './platform';
export interface ActiveMember { discordId: string; displayName: string }
interface DiscordRole { id: string; name: string; color: number; position: number }
interface DiscordMember { user: { id: string; username: string; global_name?: string | null; avatar?: string | null; bot?: boolean }; nick?: string | null; roles: string[] }
const SNOWFLAKE = /^\d{16,22}$/;

export function effectivePermissions(roleIds: string[], grants: Map<string, Permission[]>, validRoleIds: Set<string>): Permission[] {
  if (roleIds.includes(ADMIN_ROLE_ID) && validRoleIds.has(ADMIN_ROLE_ID)) return [...PERMISSIONS];
  return PERMISSIONS.filter(permission => roleIds.some(role => validRoleIds.has(role) && grants.get(role)?.includes(permission)));
}

export function requirePermissions(actor: Actor | null, ...permissions: Permission[]): asserts actor is Actor {
  if (!actor) throw new HttpError(401, 'Please sign in with Discord.', 'sign_in_required');
  if (permissions.some(permission => !actor.permissions.includes(permission))) throw new HttpError(403, 'Your Discord roles do not allow this action.', 'permission_denied');
}

async function discordRequest<T>(env: Env, path: string): Promise<T> {
  if (!env.DISCORD_BOT_TOKEN || !SNOWFLAKE.test(env.DISCORD_GUILD_ID || '')) throw new HttpError(503, 'Discord member synchronization has not been configured.', 'discord_unconfigured');
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`https://discord.com/api/v10${path}`, {
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 404) throw new HttpError(404, 'This member or role is no longer in the Discord server.', 'discord_not_found');
    if (response.status === 429) {
      const body = await response.json() as { retry_after?: number };
      const wait = Number(body.retry_after ?? 1);
      if (attempt < 2 && wait <= 3) { await new Promise(resolve => setTimeout(resolve, Math.max(0.1, wait) * 1000)); continue; }
      throw new HttpError(503, 'Discord is limiting requests. Please try again shortly.', 'discord_rate_limited');
    }
    if (response.status >= 500 && attempt < 2) { await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1))); continue; }
    if (!response.ok) throw new HttpError(503, 'Discord could not verify current server membership.', 'discord_unavailable');
    return response.json() as Promise<T>;
  }
  throw new HttpError(503, 'Discord is temporarily unavailable.');
}

function validateRole(role: DiscordRole): void {
  if (!role || !SNOWFLAKE.test(role.id) || typeof role.name !== 'string') throw new HttpError(503, 'Discord returned invalid roles.');
}
function validateMember(member: DiscordMember): void {
  if (!member?.user || !SNOWFLAKE.test(member.user.id) || typeof member.user.username !== 'string' || !Array.isArray(member.roles) || member.roles.some(role => !SNOWFLAKE.test(role))) {
    throw new HttpError(503, 'Discord returned invalid member data.');
  }
}
function memberName(member: DiscordMember): string { return member.nick || member.user.global_name || member.user.username; }

async function permissionGrants(env: Env): Promise<Map<string, Permission[]>> {
  const rows = await env.DB.prepare('SELECT role_id,permission FROM role_permissions').all<{ role_id: string; permission: Permission }>();
  const grants = new Map<string, Permission[]>();
  for (const row of rows.results) grants.set(row.role_id, [...(grants.get(row.role_id) || []), row.permission]);
  return grants;
}

export async function getActiveMembers(env: Env): Promise<ActiveMember[]> {
  const rows = await env.DB.prepare(`SELECT DISTINCT m.discord_id AS discordId,m.display_name AS displayName
    FROM discord_members m JOIN discord_member_roles mr ON mr.discord_id=m.discord_id
    JOIN discord_roles r ON r.role_id=mr.role_id AND r.present=1
    LEFT JOIN role_permissions p ON p.role_id=r.role_id AND p.permission='member.active'
    WHERE m.present=1 AND m.bot=0 AND (r.role_id=? OR p.permission IS NOT NULL)
    ORDER BY m.display_name COLLATE NOCASE`).bind(ADMIN_ROLE_ID).all<ActiveMember>();
  return rows.results;
}

export async function getActiveMembersAt(env: Env, at: string): Promise<ActiveMember[]> {
  const rows = await env.DB.prepare(`SELECT discord_id AS discordId,display_name AS displayName FROM active_member_history
    WHERE valid_from<=? AND (valid_until IS NULL OR valid_until>?) ORDER BY display_name COLLATE NOCASE`).bind(at, at).all<ActiveMember>();
  return rows.results;
}

export async function rosterEvidence(env: Env, at: string): Promise<{ reliable: boolean; issue: string | null }> {
  const observation = await env.DB.prepare('SELECT observed_at FROM discord_sync_observations WHERE observed_at<=? ORDER BY observed_at DESC LIMIT 1')
    .bind(at).first<{ observed_at: string }>();
  const reliable = Boolean(observation && Date.parse(at) - Date.parse(observation.observed_at) <= 600000);
  return { reliable, issue: reliable ? null : 'Discord membership was not observed within ten minutes before this event. Historical membership cannot be reconstructed reliably; retained names reflect the last observed roster.' };
}

function historyStatements(env: Env, members: ActiveMember[], timestamp: string): D1PreparedStatement[] {
  const ids = JSON.stringify(members.map(member => member.discordId));
  return [
    env.DB.prepare(`UPDATE active_member_history SET valid_until=? WHERE valid_until IS NULL
      AND discord_id NOT IN (SELECT value FROM json_each(?))`).bind(timestamp, ids),
    ...members.flatMap(member => [
      env.DB.prepare('UPDATE active_member_history SET valid_until=? WHERE discord_id=? AND valid_until IS NULL AND display_name<>?')
        .bind(timestamp, member.discordId, member.displayName),
      env.DB.prepare(`INSERT INTO active_member_history(discord_id,display_name,valid_from)
        SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM active_member_history WHERE discord_id=? AND valid_until IS NULL)`)
        .bind(member.discordId, member.displayName, timestamp, member.discordId),
    ]),
  ];
}

export async function syncDiscord(env: Env): Promise<void> {
  const now = new Date().toISOString();
  const lockUntil = new Date(Date.now() + 180000).toISOString();
  const acquired = await env.DB.prepare(`UPDATE sync_state SET locked_until=?,last_attempt=? WHERE name='discord' AND (locked_until IS NULL OR locked_until<?)`)
    .bind(lockUntil, now, now).run();
  if (!acquired.meta.changes) throw new HttpError(409, 'Discord synchronization is already running.', 'sync_in_progress');
  try {
    const roles = await discordRequest<DiscordRole[]>(env, `/guilds/${env.DISCORD_GUILD_ID}/roles`);
    if (!Array.isArray(roles) || roles.length === 0) throw new HttpError(503, 'Discord returned an incomplete role list.');
    roles.forEach(validateRole);
    const members: DiscordMember[] = [];
    let after = '0';
    for (let page = 0; page < 100; page++) {
      const batch = await discordRequest<DiscordMember[]>(env, `/guilds/${env.DISCORD_GUILD_ID}/members?limit=1000&after=${after}`);
      if (!Array.isArray(batch)) throw new HttpError(503, 'Discord returned an invalid member list.');
      batch.forEach(validateMember);
      members.push(...batch);
      if (batch.length < 1000) break;
      const cursor = batch[batch.length - 1].user.id;
      if (BigInt(cursor) <= BigInt(after) || page === 99) throw new HttpError(503, 'Discord member pagination did not complete.');
      after = cursor;
    }
    // An installed bot is always a server member; an empty result is not a valid snapshot.
    if (!members.length || new Set(members.map(member => member.user.id)).size !== members.length) throw new HttpError(503, 'Discord returned an incomplete member list.');
    const validRoles = new Set(roles.map(role => role.id));
    const grants = await permissionGrants(env);
    const active = members.filter(member => !member.user.bot && effectivePermissions([...member.roles, env.DISCORD_GUILD_ID], grants, validRoles).includes('member.active'))
      .map(member => ({ discordId: member.user.id, displayName: memberName(member) }));
    const observedAt = new Date().toISOString();
    const statements: D1PreparedStatement[] = [
      env.DB.prepare('UPDATE discord_members SET present=0'),
      env.DB.prepare('UPDATE discord_roles SET present=0'),
      env.DB.prepare('DELETE FROM discord_member_roles'),
      ...roles.map(role => env.DB.prepare(`INSERT INTO discord_roles(role_id,name,color,position,present,synced_at) VALUES (?,?,?,?,1,?)
        ON CONFLICT(role_id) DO UPDATE SET name=excluded.name,color=excluded.color,position=excluded.position,present=1,synced_at=excluded.synced_at`)
        .bind(role.id, role.name, role.color || 0, role.position || 0, observedAt)),
      ...members.flatMap(member => [
        env.DB.prepare(`INSERT INTO discord_members(discord_id,display_name,username,avatar,bot,present,synced_at) VALUES (?,?,?,?,?,1,?)
          ON CONFLICT(discord_id) DO UPDATE SET display_name=excluded.display_name,username=excluded.username,avatar=excluded.avatar,bot=excluded.bot,present=1,synced_at=excluded.synced_at`)
          .bind(member.user.id, memberName(member), member.user.username, member.user.avatar || null, member.user.bot ? 1 : 0, observedAt),
        ...[...member.roles, env.DISCORD_GUILD_ID].filter(role => validRoles.has(role)).map(role => env.DB.prepare('INSERT INTO discord_member_roles(discord_id,role_id) VALUES (?,?)').bind(member.user.id, role)),
      ]),
      ...historyStatements(env, active, observedAt),
      env.DB.prepare('INSERT OR IGNORE INTO discord_sync_observations(observed_at) VALUES(?)').bind(observedAt),
      env.DB.prepare(`DELETE FROM role_permissions WHERE role_id IN (SELECT role_id FROM discord_roles WHERE present=0)`),
      env.DB.prepare(`UPDATE sync_state SET last_success=?,last_error=NULL,locked_until=NULL WHERE name='discord'`).bind(observedAt),
    ];
    // D1 batch executes atomically; failed/partial Discord retrieval never mutates the previous snapshot.
    await env.DB.batch(statements);
  } catch (error) {
    await env.DB.prepare(`UPDATE sync_state SET last_error=?,locked_until=NULL WHERE name='discord'`).bind(error instanceof Error ? error.message.slice(0, 500) : 'Synchronization failed').run();
    throw error;
  }
}

export async function getActor(request: Request, env: Env, options: { sensitive?: boolean } = {}): Promise<Actor | null> {
  if (!request.headers.get('Cookie')) return null;
  const session = await createAuth(env).api.getSession({ headers: request.headers });
  if (!session) return null;
  const account = await env.DB.prepare(`SELECT account_id FROM auth_account WHERE user_id=? AND provider_id='discord'`)
    .bind(session.user.id).first<{ account_id: string }>();
  if (!account || !SNOWFLAKE.test(account.account_id)) throw new HttpError(403, 'This session is not linked to a Discord identity.');
  const discordId = account.account_id;
  const state = await env.DB.prepare(`SELECT last_success FROM sync_state WHERE name='discord'`).first<{ last_success: string | null }>();
  const recent = state?.last_success && Date.now() - Date.parse(state.last_success) < 300000;
  let roles: string[];
  let validRoles: Set<string>;
  let displayName = session.user.name;
  let bot = false;
  if (options.sensitive || !recent) {
    const remoteRoles = await discordRequest<DiscordRole[]>(env, `/guilds/${env.DISCORD_GUILD_ID}/roles`);
    if (!Array.isArray(remoteRoles) || remoteRoles.length === 0) throw new HttpError(503, 'Discord roles could not be verified.');
    remoteRoles.forEach(validateRole);
    validRoles = new Set(remoteRoles.map(role => role.id));
    try {
      const member = await discordRequest<DiscordMember>(env, `/guilds/${env.DISCORD_GUILD_ID}/members/${discordId}`);
      validateMember(member);
      if (member.user.id !== discordId) throw new HttpError(503, 'Discord returned a different member identity.');
      roles = [...member.roles, env.DISCORD_GUILD_ID];
      displayName = memberName(member);
      bot = Boolean(member.user.bot);
    } catch (error) {
      if (error instanceof HttpError && error.code === 'discord_not_found') roles = [];
      else throw error;
    }
  } else {
    const member = await env.DB.prepare('SELECT display_name,bot,present FROM discord_members WHERE discord_id=?')
      .bind(discordId).first<{ display_name: string; bot: number; present: number }>();
    const roleRows = await env.DB.prepare(`SELECT mr.role_id FROM discord_member_roles mr JOIN discord_roles r ON r.role_id=mr.role_id WHERE mr.discord_id=? AND r.present=1`)
      .bind(discordId).all<{ role_id: string }>();
    roles = member?.present ? roleRows.results.map(role => role.role_id) : [];
    validRoles = new Set(roles);
    displayName = member?.display_name || displayName;
    bot = Boolean(member?.bot);
  }
  const permissions = bot ? [] : effectivePermissions(roles, await permissionGrants(env), validRoles);
  return { userId: session.user.id, discordId, displayName, email: session.user.email.endsWith('@discord.invalid') ? null : session.user.email,
    roles, permissions, isAdmin: !bot && roles.includes(ADMIN_ROLE_ID) && validRoles.has(ADMIN_ROLE_ID) };
}

export async function handleDiscordRoutes(request: Request, env: Env, path: string, actor: Actor | null): Promise<Response | null> {
  if (!path.startsWith('/admin/')) return null;
  requirePermissions(actor, 'portal.access', 'calendar.read');
  if (!actor.isAdmin) throw new HttpError(403, 'Only the protected website administrator role can manage permissions.');
  if (path === '/admin/roles' && request.method === 'GET') {
    const rows = await env.DB.prepare('SELECT role_id AS id,name,color,position FROM discord_roles WHERE present=1 ORDER BY position DESC').all<{id:string;name:string;color:number;position:number}>();
    const grants = await permissionGrants(env);
    return json({ roles: rows.results.map(role => ({ ...role, protected: role.id === ADMIN_ROLE_ID, permissions: role.id === ADMIN_ROLE_ID ? [...PERMISSIONS] : grants.get(role.id) || [] })), permissions: PERMISSIONS, adminRoleId: ADMIN_ROLE_ID });
  }
  const match = /^\/admin\/roles\/(\d{16,22})$/.exec(path);
  if (match && request.method === 'PUT') {
    const roleId = match[1];
    if (roleId === ADMIN_ROLE_ID) throw new HttpError(403, 'The administrator role is protected and cannot be modified.');
    const body = await readJson<{permissions: unknown}>(request);
    if (Object.keys(body).some(key => key !== 'permissions') || !Array.isArray(body.permissions) || body.permissions.some(value => !PERMISSIONS.includes(value as Permission))) throw new HttpError(400, 'Select valid permissions.');
    const exists = await env.DB.prepare('SELECT role_id FROM discord_roles WHERE role_id=? AND present=1').bind(roleId).first();
    if (!exists) throw new HttpError(404, 'This Discord role no longer exists. Refresh Discord data.');
    const permissions = [...new Set(body.permissions as Permission[])];
    await env.DB.batch([
      env.DB.prepare('DELETE FROM role_permissions WHERE role_id=?').bind(roleId),
      ...permissions.map(permission => env.DB.prepare('INSERT INTO role_permissions(role_id,permission) VALUES (?,?)').bind(roleId, permission)),
    ]);
    await env.DB.batch(historyStatements(env, await getActiveMembers(env), new Date().toISOString()));
    await audit(env, actor, 'role.permissions', roleId, JSON.stringify(permissions));
    return json({ saved: true, permissions });
  }
  if (path === '/admin/members' && request.method === 'GET') {
    const members = await env.DB.prepare('SELECT discord_id AS discordId,display_name AS displayName,username,bot,present FROM discord_members ORDER BY display_name COLLATE NOCASE').all<{discordId:string;displayName:string;username:string;bot:number;present:number}>();
    const memberRoles = await env.DB.prepare('SELECT discord_id,role_id FROM discord_member_roles').all<{discord_id:string;role_id:string}>();
    const currentRoles = await env.DB.prepare('SELECT role_id FROM discord_roles WHERE present=1').all<{role_id:string}>();
    const validRoles = new Set(currentRoles.results.map(role => role.role_id));
    const grants = await permissionGrants(env);
    return json({ members: members.results.map(member => {
      const roles = memberRoles.results.filter(role => role.discord_id === member.discordId).map(role => role.role_id);
      return { ...member, bot: Boolean(member.bot), present: Boolean(member.present), roles,
        permissions: member.present && !member.bot ? effectivePermissions(roles, grants, validRoles) : [],
        isAdmin: Boolean(member.present && !member.bot && roles.includes(ADMIN_ROLE_ID) && validRoles.has(ADMIN_ROLE_ID)) };
    }) });
  }
  return null;
}
