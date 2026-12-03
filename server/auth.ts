import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from './auth-schema';
import { Env, HttpError } from './platform';

export function createAuth(env: Env) {
  if (!env.DB || !env.SITE_URL || !env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32 || !env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) {
    throw new HttpError(503, 'Discord sign-in has not been configured yet.', 'auth_unconfigured');
  }
  return betterAuth({
    database: drizzleAdapter(drizzle(env.DB), { provider: 'sqlite', schema, transaction: false }),
    baseURL: env.SITE_URL,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [new URL(env.SITE_URL).origin],
    emailAndPassword: { enabled: false },
    socialProviders: {
      discord: {
        clientId: env.DISCORD_CLIENT_ID,
        clientSecret: env.DISCORD_CLIENT_SECRET,
        scope: ['identify', 'email'],
        mapProfileToUser: profile => ({
          name: profile.global_name || profile.username,
          // This synthetic, non-deliverable address supports Discord accounts without email.
          email: profile.email || `${profile.id}@discord.invalid`,
          emailVerified: profile.email ? profile.verified : false,
        }),
      },
    },
    account: { accountLinking: { enabled: false }, encryptOAuthTokens: true },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24, cookieCache: { enabled: false } },
    advanced: { useSecureCookies: new URL(env.SITE_URL).protocol === 'https:', defaultCookieAttributes: { sameSite: 'lax', httpOnly: true } },
    rateLimit: { enabled: true, window: 60, max: 30 },
  });
}
