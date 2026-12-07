import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availabilityEvents, availabilityRange, eventDay, louisvilleDay, shiftDay } from '../src/app/core/members/member-dates';
import { louisvilleInstant, type MemberEvent } from '../shared/events';

const now = Date.parse('2027-03-13T23:30:00-05:00');
const all = { type: 'all', status: 'all', response: 'all' };
function event(offset: number, changes: Partial<MemberEvent> = {}): MemberEvent {
  const day = shiftDay('2027-03-13', offset);
  return {
    id: `event-${offset}`, title: 'Practice', type: 'practice', status: 'confirmed',
    start: louisvilleInstant(`${day}T18:00`), end: louisvilleInstant(`${day}T19:00`), allDay: false,
    response: null, rsvpEnabled: true, rsvpClosed: false, rsvpDeadline: '', rsvpOpen: true,
    location: '', instructions: '', arrival: '', recurrence: null, visibility: 'members',
    publicTitle: '', publicLocation: '', publicDescription: '', googleId: `google-${offset}`,
    seriesId: null, originalStart: '', etag: '', frozen: false, ...changes,
  };
}

test('availability uses Louisville calendar days, including both daylight saving transitions', () => {
  assert.equal(louisvilleDay('2027-03-14T03:30:00Z'), '2027-03-13');
  const spring = availabilityRange(14, false, now);
  assert.deepEqual(spring, { from: '2027-03-13', until: '2027-03-27' });
  assert.equal((Date.parse(louisvilleInstant(spring.until)) - Date.parse(louisvilleInstant(spring.from))) / 3600000, 335);
  const fall = availabilityRange(14, false, Date.parse('2027-10-31T10:00:00-04:00'));
  assert.deepEqual(fall, { from: '2027-10-31', until: '2027-11-14' });
  assert.equal((Date.parse(louisvilleInstant(fall.until)) - Date.parse(louisvilleInstant(fall.from))) / 3600000, 337);
});

test('the fourteenth day is included through local midnight, and Show More stops at 28 days', () => {
  const events = [
    event(0, { id: 'earlier-today', start: '2027-03-13T00:00:00-05:00' }),
    event(0, { id: 'later-today', start: '2027-03-13T23:45:00-05:00' }),
    event(0, { id: 'all-day-today', start: '2027-03-13', end: '2027-03-14', allDay: true }),
    event(13, { id: 'last-minute', start: '2027-03-26T23:59:59-04:00' }),
    event(14, { id: 'next-window', start: '2027-03-27T00:00:00-04:00' }),
    event(27), event(28), event(35),
  ];
  assert.deepEqual(availabilityEvents(events, all, 14, false, now).map(item => item.id), ['later-today', 'all-day-today', 'last-minute']);
  assert.deepEqual(availabilityEvents(events, all, 28, false, now).map(item => item.id), ['later-today', 'all-day-today', 'last-minute', 'next-window', 'event-27']);
  assert.equal(availabilityEvents(events, all, 14, true, now)[0].id, 'earlier-today');
});

test('availability keeps all matching events instead of a count cap and applies filters before expansion', () => {
  const events = [
    ...Array.from({ length: 10 }, (_, index) => event(index + 1)),
    event(19, { response: 'yes' }), event(20, { type: 'performance' }),
    event(21, { status: 'tentative' }), event(22, { status: 'canceled' }), event(35),
  ];
  const filters = { type: 'practice', status: 'confirmed', response: 'unresponded' };
  assert.equal(availabilityEvents(events, filters, 14, false, now).length, 10);
  assert.equal(availabilityEvents(events, filters, 28, false, now).length, 10);
  assert.equal(availabilityEvents(events, { ...filters, response: 'all' }, 28, false, now).length, 11);
  assert.equal(availabilityEvents(events, { ...filters, type: 'all' }, 28, false, now).length, 11);
  assert.equal(availabilityEvents(events, { ...filters, status: 'all' }, 28, false, now).length, 11);
});

test('Include past events adds only the matching 14 or 28-day lookback and retains saved historical responses', () => {
  const events = [-29, -28, -15, -14, -1, 0, 13, 14, 27, 28].map(offset => event(offset));
  events.push(event(-2, { id: 'saved-history', rsvpEnabled: false, response: 'yes' }));
  assert.deepEqual(availabilityEvents(events, all, 14, true, now).map(item => item.id), ['event--14', 'event--1', 'event-0', 'event-13', 'saved-history']);
  assert.equal(availabilityEvents(events, all, 28, true, now).length, 9);
});

test('all-day dates remain literal calendar dates and inclusive end dates round trip across month and year boundaries', () => {
  assert.equal(eventDay(event(0, { allDay: true, start: '2027-03-14' })), '2027-03-14');
  for (const [inclusive, exclusive] of [['2027-03-14', '2027-03-15'], ['2028-02-29', '2028-03-01'], ['2027-12-31', '2028-01-01']]) {
    assert.equal(shiftDay(inclusive, 1), exclusive);
    assert.equal(shiftDay(exclusive, -1), inclusive);
  }
});
