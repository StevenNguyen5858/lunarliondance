import { Component } from '@angular/core';
import { InquiryComponent } from '../../shared/inquiry/inquiry';
@Component({ selector: 'app-media', standalone: true, imports: [InquiryComponent], template: `
  <main class="contact-page"><section class="form-shell"><header><h1>Share Media</h1>
  <p>Captured Lunar Lion Dance in action? Share your photos and videos with the team.</p></header>
  <app-inquiry defaultType="media" /></section></main>`, styleUrl: '../contact/contact.scss' })
export class MediaComponent {}
