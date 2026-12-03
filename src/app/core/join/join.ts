import { Component } from '@angular/core';
import { InquiryComponent } from '../../shared/inquiry/inquiry';
@Component({ selector: 'app-join', standalone: true, imports: [InquiryComponent], template: `
  <main class="contact-page"><section class="form-shell"><header><h1>Join the Team</h1>
  <p>Interested in lion dancing, drumming, or percussion? Tell us a little about yourself and what you would like to try. We will follow up with more information.</p></header>
  <app-inquiry defaultType="joining-team" /></section></main>`, styleUrl: '../contact/contact.scss' })
export class JoinComponent {}
