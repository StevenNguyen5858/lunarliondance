export const EVENT_TIME_ZONE = 'America/Kentucky/Louisville';
export type EventStatus = 'confirmed' | 'tentative' | 'canceled';
export type EventType = 'performance' | 'practice' | 'other';
export type Availability = 'yes' | 'no' | null;
export type EventScope = 'occurrence' | 'following' | 'series';
export interface Recurrence {
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  interval: number;
  weekdays?: string[];
  monthDay?: number;
  monthWeek?: number;
  count?: number;
  until?: string;
}
export interface EventInput {
  title: string;
  type: EventType;
  status: EventStatus;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  instructions: string;
  arrival: string;
  recurrence: Recurrence | null;
  visibility: 'members' | 'public';
  publicTitle: string;
  publicLocation: string;
  publicDescription: string;
  rsvpEnabled: boolean;
  rsvpClosed: boolean;
  rsvpDeadline: string;
}
export interface PublicEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  description: string;
}
export interface MemberEvent extends EventInput {
  id: string;
  googleId: string;
  seriesId: string | null;
  originalStart: string;
  etag: string;
  response: Availability;
  rsvpOpen: boolean;
  frozen: boolean;
  snapshotIssue?: string | null;
}
export interface RosterMember { discordId: string; displayName: string; response: Availability; }

export function recurrenceRule(value: Recurrence | null, allDay = false): string[] {
  if (!value) return [];
  if (!['DAILY', 'WEEKLY', 'MONTHLY'].includes(value.frequency) || !Number.isInteger(value.interval) || value.interval < 1 || value.interval > 365) throw new Error('Enter a repeat interval from 1 to 365.');
  const parts = [`FREQ=${value.frequency}`, `INTERVAL=${value.interval}`];
  if (value.weekdays?.length) {
    if (value.weekdays.some(day => !['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'].includes(day))) throw new Error('Choose the days this event repeats.');
    if (value.monthWeek !== undefined) {
      if (![1, 2, 3, 4, -1].includes(value.monthWeek) || value.weekdays.length !== 1 || value.frequency !== 'MONTHLY') throw new Error('Choose one weekday and which week of the month it repeats.');
      parts.push(`BYDAY=${value.monthWeek}${value.weekdays[0]}`);
    } else parts.push(`BYDAY=${[...new Set(value.weekdays)].join(',')}`);
  }
  if (value.monthDay !== undefined) {
    if (!Number.isInteger(value.monthDay) || value.monthDay < 1 || value.monthDay > 31 || value.monthWeek !== undefined) throw new Error('Choose a valid day of the month.');
    parts.push(`BYMONTHDAY=${value.monthDay}`);
  }
  if (value.count !== undefined && value.until) throw new Error('Choose either an end date or a number of events.');
  if (value.count !== undefined) {
    if (!Number.isInteger(value.count) || value.count < 1 || value.count > 10000) throw new Error('Enter between 1 and 10,000 events.');
    parts.push(`COUNT=${value.count}`);
  }
  if (value.until) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value.until) || !Number.isFinite(Date.parse(value.until))) throw new Error('Choose a valid end date for the repeating events.');
    if (new Date(`${value.until}T00:00:00Z`).toISOString().slice(0,10) !== value.until) throw new Error('Choose a valid end date for the repeating events.');
    if (allDay) parts.push(`UNTIL=${value.until.replace(/-/g, '')}`);
    else {
      const nextDay = new Date(`${value.until}T00:00:00Z`); nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      const end = new Date(Date.parse(louisvilleInstant(nextDay.toISOString().slice(0,10))) - 1000).toISOString();
      parts.push(`UNTIL=${end.replace(/[-:]/g,'').replace(/\.\d{3}/,'')}`);
    }
  }
  return [`RRULE:${parts.join(';')}`];
}

export function parseRecurrence(rules: string[] | undefined): Recurrence | null {
  const line = rules?.find(rule => rule.startsWith('RRULE:'));
  if (!line) return null;
  const entries = Object.fromEntries(line.slice(6).split(';').map(item => item.split('=')));
  const frequency = entries['FREQ'] as Recurrence['frequency'];
  if (!['DAILY', 'WEEKLY', 'MONTHLY'].includes(frequency)) return null;
  const value: Recurrence = { frequency, interval: Number(entries['INTERVAL'] || 1) };
  if (entries['COUNT']) value.count = Number(entries['COUNT']);
  if (entries['UNTIL']) {
    const until=entries['UNTIL'];
    if (/^\d{8}T\d{6}Z$/.test(until)) {
      const iso=until.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,'$1-$2-$3T$4:$5:$6Z');
      value.until=new Intl.DateTimeFormat('sv-SE',{timeZone:EVENT_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(iso));
    } else value.until = until.replace(/^(\d{4})(\d{2})(\d{2}).*$/, '$1-$2-$3');
  }
  if (entries['BYMONTHDAY']) value.monthDay = Number(entries['BYMONTHDAY']);
  if (entries['BYDAY']) {
    const days = entries['BYDAY'].split(',');
    const ordinal = days[0].match(/^(-?\d)([A-Z]{2})$/);
    if (ordinal) { value.monthWeek = Number(ordinal[1]); value.weekdays = [ordinal[2]]; }
    else value.weekdays = days;
  }
  return value;
}

// Date-only events start at local midnight, including daylight saving changes.
export function louisvilleInstant(value: string): string {
  if (/Z$|[+-]\d{2}:\d{2}$/.test(value)) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) throw new Error('Enter a valid date and time.');
    return date.toISOString();
  }
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(value)) throw new Error('Enter a valid Louisville date and time.');
  const target = value.length === 10 ? `${value}T00:00:00` : value.length === 16 ? `${value}:00` : value;
  const desired = Date.parse(`${target}Z`);
  if (!Number.isFinite(desired) || new Date(desired).toISOString().slice(0,19) !== target) throw new Error('Enter a valid date and time.');
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: EVENT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  let time = desired;
  for (let index = 0; index < 4; index++) {
    const local = formatter.format(new Date(time)).replace(' ', 'T');
    const offset = Date.parse(`${local}Z`) - desired;
    if (!offset) return new Date(time).toISOString();
    time -= offset;
  }
  throw new Error('That local time does not exist because of daylight saving time. Choose another time.');
}

export function rsvpIsOpen(event: Pick<EventInput, 'status' | 'rsvpEnabled' | 'rsvpClosed' | 'rsvpDeadline' | 'start'>, now = Date.now()): boolean {
  return event.status !== 'canceled' && event.rsvpEnabled && !event.rsvpClosed && now < Date.parse(louisvilleInstant(event.rsvpDeadline || event.start));
}
