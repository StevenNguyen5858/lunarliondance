import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SITE } from '../../shared/site.config';
@Component({ selector: 'app-privacy', standalone: true, imports: [RouterLink], template: `
  <main class="contact-page"><article class="form-shell"><h1>Privacy</h1>
  <p>Information you send through our inquiry forms is recorded in Google Sheets and shared with the Lunar Lion Dance team through Discord so we can respond. Media submissions include your publication permission and the submission date. Submitted download links are recorded without automatically fetching their contents.</p>
  <p>Member sign-in uses Discord and a session cookie. The member portal uses Discord server roles to control access. Discord membership, role information, and availability responses are stored in Cloudflare D1. Authorized members can see event availability rosters.</p>
  <p>Forms use Cloudflare Turnstile for spam protection. Location suggestions, when enabled, send your typed search to Google Maps. You can enter a location manually without choosing a suggestion. Only the selected transaction address is recorded; suggestion lists and other Google place details are not stored.</p>
  <p>Google Maps features are subject to the <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a> and <a href="https://www.google.com/help/terms_maps/" target="_blank" rel="noopener noreferrer">Google Maps terms</a>. See <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare's privacy policy</a> and <a href="https://discord.com/privacy" target="_blank" rel="noopener noreferrer">Discord's privacy policy</a> for their services.</p>
  <p>For questions about information you have shared, contact <a [href]="'mailto:' + email">{{ email }}</a>.</p><a routerLink="/contact">Contact the team</a></article></main>`, styleUrl: '../contact/contact.scss' })
export class PrivacyComponent { readonly email = SITE.email; }
@Component({ selector: 'app-terms', standalone: true, imports: [RouterLink], template: `
  <main class="contact-page"><article class="form-shell"><h1>Website Terms</h1>
  <p>Please provide accurate information and share only media you have permission to share. Sending an inquiry does not confirm a booking; the team will follow up with you.</p>
  <p>Media publication requires the permission statement shown on the submission form. Member portal access depends on your current Discord server roles. Keep private event details and member information within the team.</p>
  <p>Google Maps location suggestions are governed by the <a href="https://www.google.com/help/terms_maps/" target="_blank" rel="noopener noreferrer">Google Maps/Google Earth Additional Terms of Service</a> and <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer">Google Terms of Service</a>. You can type any location manually.</p>
  <p>Read our <a routerLink="/privacy">privacy information</a> or <a routerLink="/contact">contact us</a> with questions.</p></article></main>`, styleUrl: '../contact/contact.scss' })
export class TermsComponent {}
