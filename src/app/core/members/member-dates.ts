import { EVENT_TIME_ZONE, type MemberEvent } from '../../../../shared/events';

export interface MemberEventFilters {
  type: string;
  status: string;
  response: string;
}

export function louisvilleDay(value: string | number | Date = Date.now()): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: EVENT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(value));
}

export function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function availabilityRange(days: 14 | 28, includePast = false, now = Date.now()): { from: string; until: string } {
  const today = louisvilleDay(now);
  return { from: includePast ? shiftDay(today, -days) : today, until: shiftDay(today, days) };
}

export function eventDay(event: Pick<MemberEvent, 'start' | 'allDay'>): string {
  return event.allDay ? event.start : louisvilleDay(event.start);
}

export function matchesMemberFilters(event: MemberEvent, filters: MemberEventFilters): boolean {
  return (filters.type === 'all' || event.type === filters.type)
    && (filters.status === 'all' ? event.status !== 'canceled' : event.status === filters.status)
    && (filters.response === 'all' || (event.response || 'unresponded') === filters.response);
}

export function availabilityEvents(events: MemberEvent[], filters: MemberEventFilters, days: 14 | 28, includePast = false, now = Date.now()): MemberEvent[] {
  const range = availabilityRange(days, includePast, now);
  return events.filter(event => {
    const day = eventDay(event);
    return day >= range.from && day < range.until
      && (includePast || event.allDay || Date.parse(event.start) >= now)
      && (event.rsvpEnabled || event.response !== null)
      && matchesMemberFilters(event, filters);
  });
}
