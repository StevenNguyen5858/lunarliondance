import { CommonModule, isPlatformBrowser } from '@angular/common';
import { AfterViewInit, Component, ElementRef, inject, Input, NgZone, OnDestroy, OnInit, PLATFORM_ID, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink, RouterLinkActive } from '@angular/router';
import { Subscription } from 'rxjs';
import { CONSENT_STATEMENT, CONSENT_VERSION, EVENT_TYPES, InquiryType, INQUIRY_TYPES, InquiryValidationError, PERFORMANCE_TYPES, validateInquiry } from '../../../../shared/inquiry';
import { LocationInputComponent } from '../location-input/location-input';

interface Turnstile {
  render(element: HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
}
interface TurnstileWindow extends Window { turnstile?: Turnstile; __lunarTurnstileReady?: () => void; }
let turnstilePromise: Promise<Turnstile> | undefined;
function loadTurnstile(): Promise<Turnstile> {
  const win = window as TurnstileWindow;
  if (win.turnstile) return Promise.resolve(win.turnstile);
  turnstilePromise ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(() => reject(new Error('Spam protection unavailable')), 15000);
    win.__lunarTurnstileReady = () => { clearTimeout(timer); if (win.turnstile) resolve(win.turnstile); else reject(new Error()); delete win.__lunarTurnstileReady; };
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__lunarTurnstileReady&render=explicit';
    script.async = true;
    script.onerror = () => { clearTimeout(timer); reject(new Error('Spam protection unavailable')); };
    document.head.appendChild(script);
  });
  return turnstilePromise;
}

@Component({
  selector: 'app-inquiry', standalone: true, imports: [CommonModule, FormsModule, RouterLink, RouterLinkActive, LocationInputComponent],
  templateUrl: './inquiry.html', styleUrl: './inquiry.scss'
})
export class InquiryComponent implements OnInit, AfterViewInit, OnDestroy {
  @Input() defaultType: InquiryType = 'general';
  @ViewChild('challenge', { static: true }) challenge!: ElementRef<HTMLElement>;
  @ViewChild('feedback') feedback?: ElementRef<HTMLElement>;
  private readonly route = inject(ActivatedRoute);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly zone = inject(NgZone);
  private params?: Subscription;
  private widget?: string;
  private turnstile?: Turnstile;
  private destroyed = false;
  private submissionId = '';
  private sentPayload = '';
  readonly eventTypes = EVENT_TYPES;
  readonly performanceTypes = PERFORMANCE_TYPES;
  readonly consentStatement = CONSENT_STATEMENT;
  readonly inquiryLinks = [
    { path: '/book', label: 'Book a Performance' },
    { path: '/join', label: 'Join the Team' },
    { path: '/media', label: 'Share Media' },
    { path: '/contact', label: 'General Inquiry' }
  ];
  readonly linkMatch = { paths: 'exact', queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored' } as const;
  type: InquiryType = 'general';
  model: Record<string, string | boolean> = this.emptyModel();
  errors: Record<string, string> = {};
  submitting = false;
  success = false;
  error = '';
  protectionStatus = 'Loading security check…';
  token = '';
  configured = false;
  get successMessage(): string { return this.type === 'media' ? 'Thanks for sharing your media!' : "Thanks! We'll be in touch."; }
  ngOnInit(): void {
    this.type = this.defaultType;
    this.params = this.route.queryParamMap.subscribe(params => {
      const reason = params.get('reason');
      if (reason && INQUIRY_TYPES.includes((reason === 'other' ? 'general' : reason) as InquiryType)) this.setType((reason === 'other' ? 'general' : reason) as InquiryType);
      const performance = params.get('performanceType');
      if (this.type === 'event-booking' && PERFORMANCE_TYPES.some(option => option.value === performance)) this.model['performanceType'] = performance!;
      const eventType = params.get('eventType');
      if (this.type === 'event-booking' && EVENT_TYPES.some(option => option.value === eventType)) this.model['eventType'] = eventType!;
    });
  }
  ngAfterViewInit(): void { if (this.browser) void this.setupProtection(); }
  setType(type: InquiryType): void {
    if (!INQUIRY_TYPES.includes(type) || this.submitting) return;
    const { name, email, phone } = this.model;
    this.type = type;
    this.model = { ...this.emptyModel(), name, email, phone };
    this.errors = {}; this.error = ''; this.success = false;
    this.submissionId = ''; this.sentPayload = '';
  }
  private emptyModel(): Record<string, string | boolean> {
    return { name: '', email: '', phone: '', message: '', eventType: '', performanceType: '', eventDate: '', eventTime: '', dateFlexible: false, eventLocation: '', currentAge: '', areasOfInterest: '', downloadLinks: '', associatedPerformance: '', photographerCredit: '', publicationPermission: false };
  }
  text(field: string): string { return String(this.model[field] ?? ''); }
  field(field: string): string { return this.errors[field] || ''; }
  dateChanged(): void { if (this.model['dateFlexible']) this.model['eventDate'] = ''; delete this.errors['eventDate']; }
  private payload(): Record<string, unknown> {
    const out: Record<string, unknown> = { type: this.type, name: this.model['name'], email: this.model['email'], message: this.model['message'] };
    if (this.type !== 'media') out['phone'] = this.model['phone'];
    if (this.type === 'event-booking') {
      for (const key of ['eventType', 'performanceType', 'eventTime', 'dateFlexible', 'eventLocation']) out[key] = this.model[key];
      if (!this.model['dateFlexible']) out['eventDate'] = this.model['eventDate'];
    } else if (this.type === 'joining-team') {
      out['currentAge'] = this.model['currentAge'] === '' ? null : Number(this.model['currentAge']);
      out['areasOfInterest'] = this.model['areasOfInterest'];
    } else if (this.type === 'media') {
      out['downloadLinks'] = this.text('downloadLinks').split(/\r?\n/).map(link => link.trim()).filter(Boolean);
      out['associatedPerformance'] = this.model['associatedPerformance'];
      out['photographerCredit'] = this.model['photographerCredit'];
      out['publicationPermission'] = this.model['publicationPermission'];
      out['consentVersion'] = CONSENT_VERSION;
    }
    return out;
  }
  async submit(): Promise<void> {
    if (!this.browser || this.submitting || this.success) return;
    this.errors = {}; this.error = '';
    let inquiry;
    try { inquiry = validateInquiry(this.payload()); }
    catch (error) {
      if (error instanceof InquiryValidationError) this.errors = error.fields;
      this.error = 'Please check the highlighted fields.';
      this.focusFeedback(); return;
    }
    if (!this.configured || !this.token) { this.error = 'Please complete the security check.'; this.focusFeedback(); return; }
    const serialized = JSON.stringify(inquiry);
    if (this.sentPayload !== serialized || !this.submissionId) { this.submissionId = crypto.randomUUID(); this.sentPayload = serialized; }
    this.submitting = true;
    let failureMessage = 'Something went wrong. Please try again.';
    try {
      const response = await fetch('/api/v1/inquiries', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', signal: AbortSignal.timeout(40000),
        body: JSON.stringify({ ...inquiry, submissionId: this.submissionId, turnstileToken: this.token })
      });
      const result = await response.json() as { success?: boolean; submissionId?: string; error?: string; fields?: Record<string, string> };
      if (!response.ok || result.success !== true || result.submissionId !== this.submissionId) {
        this.errors = result.fields || {};
        failureMessage = result.error || failureMessage;
        throw new Error(failureMessage);
      }
      this.success = true;
      this.model = this.emptyModel();
    } catch {
      this.error = failureMessage;
    } finally {
      this.submitting = false;
      this.token = '';
      if (this.widget) this.turnstile?.reset(this.widget);
      this.focusFeedback();
    }
  }
  another(): void { this.success = false; this.submissionId = ''; this.sentPayload = ''; }
  private focusFeedback(): void { setTimeout(() => this.feedback?.nativeElement.focus()); }
  private async setupProtection(): Promise<void> {
    try {
      const response = await fetch('/api/v1/config', { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error();
      const config = await response.json() as { turnstileSiteKey?: string; inquiriesEnabled?: boolean };
      if (!config.turnstileSiteKey || !config.inquiriesEnabled) throw new Error();
      const turnstile = await loadTurnstile();
      if (this.destroyed) return;
      this.zone.run(() => {
        this.turnstile = turnstile;
        this.configured = true;
        this.protectionStatus = '';
        this.widget = turnstile.render(this.challenge.nativeElement, {
          sitekey: config.turnstileSiteKey, action: 'inquiry', theme: 'light', size: 'flexible',
          callback: (token: string) => this.zone.run(() => { this.token = token; this.protectionStatus = ''; }),
          'expired-callback': () => this.zone.run(() => { this.token = ''; this.protectionStatus = 'The security check expired. Please try it again.'; }),
          'error-callback': () => this.zone.run(() => { this.token = ''; this.protectionStatus = 'The security check could not load. Refresh this page or email us.'; })
        });
      });
    } catch { if (!this.destroyed) this.zone.run(() => { this.protectionStatus = 'This form is unavailable right now. Please try again later or email us.'; }); }
  }
  ngOnDestroy(): void { this.destroyed = true; this.params?.unsubscribe(); if (this.widget) this.turnstile?.remove(this.widget); }
}
