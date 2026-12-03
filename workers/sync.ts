import { syncDiscord } from '../server/discord';
import { syncCalendar } from '../server/calendar';
import { freezeRosters } from '../server/events';
import { Env } from '../server/platform';

export async function runSynchronization(env: Env): Promise<void> {
  // Freeze against the last observed membership before applying a changed Discord roster.
  for (const [step, synchronize] of [
    ['roster snapshot', freezeRosters],
    ['Discord', syncDiscord],
    ['Google Calendar', syncCalendar],
    ['roster snapshot', freezeRosters],
  ] as const) {
    try { await synchronize(env); }
    catch (error) { console.error(`Scheduled ${step} failed`, error instanceof Error ? error.message : 'Unknown failure'); }
  }
}

export default {
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): void { ctx.waitUntil(runSynchronization(env)); },
  fetch(): Response { return new Response('This Worker runs scheduled synchronization only.', { status: 404 }); },
} satisfies ExportedHandler<Env>;
