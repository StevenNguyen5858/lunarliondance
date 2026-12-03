import { Component } from '@angular/core';
import { InquiryComponent } from '../../shared/inquiry/inquiry';
@Component({ selector: 'app-media', standalone: true, imports: [InquiryComponent], template: `
  <main class="contact-page"><section class="form-shell"><header><h1>Share Media</h1>
  <p>Have photographs or videos of Lunar Lion Dance? Share your download links with the team.</p></header>
  <app-inquiry defaultType="media" /></section></main>`, styleUrl: '../contact/contact.scss' })
export class MediaComponent {}
