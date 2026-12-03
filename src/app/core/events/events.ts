import { isPlatformBrowser } from '@angular/common';
import { Component, Input, OnInit, PLATFORM_ID, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { PublicEvent } from '../../../../shared/events';

@Component({
  selector: 'app-events', standalone: true, imports: [RouterLink],
  template: `
    @if (!hideWhenEmpty || events.length) {
      <section [class.page]="!compact" class="events-section" aria-labelledby="public-events-title">
        @if (compact) { <h2 id="public-events-title">Upcoming public performances</h2> }
        @else { <h1 id="public-events-title">Upcoming Public Events</h1><p>Come see Lunar Lion Dance in the community.</p> }
        @if (loading) { <p role="status">Loading upcoming events…</p> }
        @if (error) { <p role="status">{{error}} <button type="button" (click)="load()">Try again</button></p> }
        @if (!loading && !error && !events.length) { <p>There are no public events listed right now. Check back for upcoming performances.</p> }
        <div class="event-list">
          @for (event of visibleEvents; track event.id) {
            <article>
              <h3>{{event.title}}</h3>
              <p><time [attr.datetime]="event.start">{{date(event)}}</time></p>
              @if (event.location) { <p>{{event.location}}</p> }
              @if (event.description) { <p class="description">{{event.description}}</p> }
              <div class="event-links">
                @if (event.location) { <a [href]="directions(event)" target="_blank" rel="noopener noreferrer">Directions<span class="sr-only"> (opens a new tab)</span></a> }
                <a [href]="calendarLink(event)" target="_blank" rel="noopener noreferrer">Add to Calendar<span class="sr-only"> (opens a new tab)</span></a>
              </div>
            </article>
          }
        </div>
        @if (compact && events.length) { <p><a routerLink="/events">All public events</a></p> }
      </section>
    }
  `,
  styles: `:host{display:block}.page{width:min(64rem,100%);margin:auto;padding:2rem 1.2rem 3rem}h1,h2,h3{color:#641313}h1{font-size:2rem}.event-list{display:grid;gap:1.2rem}article{border-top:1px solid #d8cccc;padding:1rem 0}h3{margin:0 0 .3rem}p{margin:.4rem 0}.description{white-space:pre-line}.event-links{display:flex;flex-wrap:wrap;gap:1rem;margin-top:.8rem}a{color:#8a1515}`,
})
export class EventsComponent implements OnInit {
  @Input() compact = false;
  @Input() hideWhenEmpty = false;
  events: PublicEvent[] = [];
  loading = false;
  error = '';
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  get visibleEvents(): PublicEvent[] { return this.compact ? this.events.slice(0, 3) : this.events; }
  ngOnInit(): void { if (this.browser) void this.load(); }
  async load(): Promise<void> {
    this.loading = true; this.error = '';
    try {
      const response = await fetch('/api/v1/public/events', { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error();
      const result = await response.json() as {events:PublicEvent[]};
      this.events = result.events;
    } catch { this.error = 'The public calendar is temporarily unavailable. Please check back soon.'; }
    finally { this.loading = false; }
  }
  date(event: PublicEvent): string {
    if (event.allDay) return new Date(`${event.start}T12:00:00Z`).toLocaleDateString('en-US', { dateStyle: 'full', timeZone: 'UTC' }) + ' · All day';
    return new Date(event.start).toLocaleString('en-US', { timeZone: 'America/Kentucky/Louisville', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  }
  directions(event: PublicEvent): string { return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(event.location)}`; }
  calendarLink(event: PublicEvent): string {
    const format = (value: string): string => event.allDay ? value.replace(/-/g, '') : new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    return `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: event.title, dates: `${format(event.start)}/${format(event.end)}`, details: event.description, location: event.location, ctz: 'America/Kentucky/Louisville' })}`;
  }
}
