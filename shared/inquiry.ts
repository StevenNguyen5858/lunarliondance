export const INQUIRY_TYPES = ['event-booking', 'joining-team', 'media', 'general'] as const;
export type InquiryType = (typeof INQUIRY_TYPES)[number];
export const CONSENT_VERSION = 'media-publication-2026-12-02';
export const CONSENT_STATEMENT = 'I confirm that I have permission to share this media and authorize Lunar Lion Dance to use it on its website, social media, and promotional materials.';
export const EVENT_TYPES = [
  { value: 'store-blessing', label: 'Store Blessing' }, { value: 'festival', label: 'Festival' },
  { value: 'wedding', label: 'Wedding' }, { value: 'school-event', label: 'School Event' },
  { value: 'company-event', label: 'Company Event' }, { value: 'other', label: 'Other' }
];
export const PERFORMANCE_TYPES = [
  { value: 'lion-dance', label: 'Lion Dance' }, { value: 'festival-drum-showcase', label: 'Festival Drum Showcase' },
  { value: 'both', label: 'Both' }, { value: 'other', label: 'Other / Unsure' }
];
export const INTERESTS = ['lion-dancing', 'drumming', 'both', 'unsure'];
export interface Inquiry {
  type: InquiryType;
  name?: string;
  email?: string;
  phone?: string;
  message?: string;
  eventType?: string;
  performanceType?: string;
  eventDate?: string;
  eventTime?: string;
  dateFlexible?: boolean;
  eventLocation?: string;
  currentAge?: number;
  areasOfInterest?: string;
  downloadLinks?: string[];
  associatedPerformance?: string;
  photographerCredit?: string;
  publicationPermission?: boolean;
  consentVersion?: string;
}
export class InquiryValidationError extends Error {
  constructor(public readonly fields: Record<string, string>) { super('Please check the highlighted fields.'); }
}
const COMMON = ['type', 'name', 'email', 'phone', 'message'];
const SPECIFIC: Record<InquiryType, string[]> = {
  'event-booking': ['eventType', 'performanceType', 'eventDate', 'eventTime', 'dateFlexible', 'eventLocation'],
  'joining-team': ['currentAge', 'areasOfInterest'],
  media: ['downloadLinks', 'associatedPerformance', 'photographerCredit', 'publicationPermission', 'consentVersion'],
  general: []
};
function inquiryFields(type: InquiryType): string[] {
  return [...COMMON.filter(key => type !== 'media' || key !== 'phone'), ...SPECIFIC[type]];
}
export function validateInquiry(input: unknown): Inquiry {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InquiryValidationError({ form: 'We could not read this submission. Please try again.' });
  const raw = input as Record<string, unknown>;
  if (!INQUIRY_TYPES.includes(raw['type'] as InquiryType)) throw new InquiryValidationError({ type: 'Choose an inquiry type.' });
  const type = raw['type'] as InquiryType;
  const fields: Record<string, string> = {};
  const out: Record<string, unknown> = { type };
  const allowed = inquiryFields(type);
  for (const key of Object.keys(raw)) if (!allowed.includes(key)) fields[key] = 'This field does not apply to this inquiry.';
  const text = (key: string, max: number, required = false, min = 1) => {
    const value = raw[key];
    if (value !== undefined && typeof value !== 'string') { fields[key] = 'Enter a valid value.'; return ''; }
    const clean = (typeof value === 'string' ? value : '').trim();
    if (required && clean.length < min) fields[key] = min > 1 ? `Please enter at least ${min} characters.` : 'This field is required.';
    if (clean.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(clean)) fields[key] = `Use up to ${max} characters of plain text.`;
    if (clean) out[key] = clean;
    return clean;
  };
  text('name', 120, type !== 'media');
  const email = text('email', 254, type !== 'media');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fields['email'] = 'Enter a valid email address.';
  if (type !== 'media') {
    const phone = text('phone', 40);
    if (phone && (!/^[+\d\s().-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7 || phone.replace(/\D/g, '').length > 15)) fields['phone'] = 'Enter a phone number with 7–15 digits.';
  }
  text('message', 5000, type === 'general', type === 'general' ? 10 : 1);
  if (type === 'event-booking') {
    const eventType = text('eventType', 50, true);
    const performanceType = text('performanceType', 50, true);
    if (!EVENT_TYPES.some(option => option.value === eventType)) fields['eventType'] = 'Choose an event type.';
    if (!PERFORMANCE_TYPES.some(option => option.value === performanceType)) fields['performanceType'] = 'Choose a performance type.';
    if (typeof raw['dateFlexible'] !== 'boolean') fields['dateFlexible'] = 'Please indicate whether the date is flexible.';
    out['dateFlexible'] = raw['dateFlexible'] === true;
    if (raw['dateFlexible'] === true) {
      if (raw['eventDate'] !== undefined) fields['eventDate'] = 'Leave the date blank when the date is undecided or flexible.';
    } else {
      const date = text('eventDate', 10, true);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`)) || new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date) fields['eventDate'] = 'Enter a valid event date.';
    }
    const time = text('eventTime', 5);
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fields['eventTime'] = 'Enter a valid time.';
    text('eventLocation', 500, true);
  }
  if (type === 'joining-team') {
    if (typeof raw['currentAge'] !== 'number' || !Number.isInteger(raw['currentAge']) || raw['currentAge'] < 1 || raw['currentAge'] > 120) fields['currentAge'] = 'Enter your age as a whole number from 1 to 120.';
    else out['currentAge'] = raw['currentAge'];
    const interests = text('areasOfInterest', 30);
    if (interests && !INTERESTS.includes(interests)) fields['areasOfInterest'] = 'Choose an area of interest.';
  }
  if (type === 'media') {
    const links = raw['downloadLinks'];
    if (!Array.isArray(links) || links.length < 1 || links.length > 10) fields['downloadLinks'] = 'Add 1–10 HTTPS download links, one per line.';
    else {
      const clean: string[] = [];
      for (const link of links) {
        if (typeof link !== 'string' || link.trim().length > 2000) { fields['downloadLinks'] = 'Each link must start with https:// and be no longer than 2,000 characters.'; continue; }
        try {
          const url = new URL(link.trim());
          if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) throw new Error();
          if (url.href.length > 2000) throw new Error();
          clean.push(url.href);
        } catch { fields['downloadLinks'] = 'Use complete HTTPS links without a username or password in the link.'; }
      }
      out['downloadLinks'] = [...new Set(clean)];
    }
    text('associatedPerformance', 300);
    text('photographerCredit', 200);
    if (raw['publicationPermission'] !== true) fields['publicationPermission'] = 'Please confirm that you have permission to share and publish this media.';
    if (raw['consentVersion'] !== CONSENT_VERSION) fields['consentVersion'] = 'Please reload this page to review the current permission statement.';
    out['publicationPermission'] = true;
    out['consentVersion'] = CONSENT_VERSION;
  }
  if (Object.keys(fields).length) throw new InquiryValidationError(fields);
  return out as unknown as Inquiry;
}
