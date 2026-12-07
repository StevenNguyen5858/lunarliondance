import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SITE } from '../../shared/site.config';
@Component({ selector: 'app-privacy', standalone: true, imports: [RouterLink], template: `
  <main class="contact-page"><article class="form-shell"><h1>Privacy Policy</h1>
  <h2>Information you share</h2>
  <p>Our forms collect the information you enter, such as your name, contact details, event details, or age when asking to join. We use it to respond to questions, discuss bookings, and welcome prospective members. Inquiries are kept in Google Sheets and shared with our team through Discord notifications.</p>
  <p>You can share media links without a name or email. We use your links and credit details to review media for our website, social media, and promotional materials, with your permission. We keep a record of that permission and the submission date.</p>
  <h2>Member access</h2>
  <p>We use your Discord profile and server roles to manage member access. A session cookie keeps you signed in. We keep membership information and availability responses so authorized members can coordinate team events and view who is available.</p>
  <h2>Services we use</h2>
  <p>Cloudflare hosts this site and provides Turnstile security checks. We use Google Calendar to manage team events. If you use location suggestions, Google Maps receives the text you type. You can also enter a venue or address yourself.</p>
  <p>Read the privacy policies for <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google</a>, <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare</a>, and <a href="https://discord.com/privacy" target="_blank" rel="noopener noreferrer">Discord</a>. Google Maps features are also subject to the <a href="https://www.google.com/help/terms_maps/" target="_blank" rel="noopener noreferrer">Google Maps terms</a>.</p>
  <p>Questions about your information? Email <a [href]="'mailto:' + email">{{ email }}</a>.</p><a routerLink="/terms">Terms of Use</a></article></main>`, styleUrl: '../contact/contact.scss' })
export class PrivacyComponent { readonly email = SITE.email; }
@Component({ selector: 'app-terms', standalone: true, imports: [RouterLink], template: `
  <main class="contact-page"><article class="form-shell"><h1>Terms of Use</h1>
  <p>Please provide accurate information and share only media you have permission to share. A booking request does not confirm a performance; our team will follow up to discuss the details.</p>
  <h2>Sharing media</h2>
  <p>The media form asks you to confirm permission to share the files and allow Lunar Lion Dance to use them on its website, social media, and promotional materials.</p>
  <h2>Member portal</h2>
  <p>Portal access depends on your Discord server roles. Please keep private event details and member availability within the team.</p>
  <h2>Location suggestions</h2>
  <p>Google Maps suggestions are subject to the <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer">Google Terms of Service</a>, <a href="https://www.google.com/help/terms_maps/" target="_blank" rel="noopener noreferrer">Google Maps/Google Earth Additional Terms of Service</a>, and <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a>. You can also enter a location yourself.</p>
  <p>Read our <a routerLink="/privacy">Privacy Policy</a> or <a routerLink="/contact">contact us</a> with questions.</p></article></main>`, styleUrl: '../contact/contact.scss' })
export class TermsComponent {}
