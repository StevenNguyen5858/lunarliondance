import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CONSENT_VERSION, InquiryValidationError, validateInquiry } from '../shared/inquiry';
describe('inquiry validation', () => {
  const contact = { type: 'general', name: ' Test Person ', email: ' person@example.com ', message: ' A useful question about the team. ' };
  it('normalizes common fields and requires a meaningful message', () => {
    assert.equal(validateInquiry(contact).name, 'Test Person');
    assert.throws(() => validateInquiry({ ...contact, message: '   ' }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...contact, name: '   ' }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...contact, email: 'bad@' }), InquiryValidationError);
  });
  it('rejects irrelevant fields instead of retaining hidden values', () => {
    assert.throws(() => validateInquiry({ ...contact, eventLocation: 'Louisville' }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...contact, currentAge: 25 }), InquiryValidationError);
  });
  it('accepts anonymous media only with current explicit consent', () => {
    const media = { type: 'media', downloadLinks: ['https://drive.google.com/file/d/123/view'], publicationPermission: true, consentVersion: CONSENT_VERSION };
    assert.equal(validateInquiry(media).name, undefined);
    assert.throws(() => validateInquiry({ ...media, publicationPermission: false }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...media, consentVersion: 'old' }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...media, downloadLinks: ['http://example.com/media'] }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...media, downloadLinks: ['https://user:password@example.com/media'] }), InquiryValidationError);
  });
  it('normalizes and deduplicates links without fetching them', () => {
    const media = validateInquiry({ type: 'media', downloadLinks: [' https://example.com/a b ', 'https://example.com/a%20b'], publicationPermission: true, consentVersion: CONSENT_VERSION });
    assert.deepEqual(media.downloadLinks, ['https://example.com/a%20b']);
  });
  it('validates real dates and clears flexible date requirements', () => {
    const booking = { ...contact, type: 'event-booking', eventType: 'festival', performanceType: 'both', eventLocation: 'Louisville', dateFlexible: false, eventDate: '2028-02-29' };
    assert.equal(validateInquiry(booking).eventDate, '2028-02-29');
    assert.throws(() => validateInquiry({ ...booking, eventDate: '2027-02-29' }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...booking, dateFlexible: true }), InquiryValidationError);
    const { eventDate: _, ...flexible } = booking;
    assert.equal(validateInquiry({ ...flexible, dateFlexible: true }).dateFlexible, true);
  });
  it('requires a whole-number age and a plausible optional phone number', () => {
    const recruit = { ...contact, type: 'joining-team', currentAge: 18, phone: '+1 (502) 555-0100' };
    assert.equal(validateInquiry(recruit).currentAge, 18);
    assert.throws(() => validateInquiry({ ...recruit, currentAge: 18.5 }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...recruit, currentAge: -1 }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...recruit, phone: 'hello' }), InquiryValidationError);
    assert.throws(() => validateInquiry({ ...recruit, phone: '123' }), InquiryValidationError);
  });
});
