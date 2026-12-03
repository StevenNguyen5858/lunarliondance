import { Component } from '@angular/core';
import { InquiryComponent } from '../../shared/inquiry/inquiry';
import { SITE } from '../../shared/site.config';
@Component({ selector: 'app-contact', standalone: true, imports: [InquiryComponent], templateUrl: './contact.html', styleUrl: './contact.scss' })
export class ContactComponent { readonly email = SITE.email; }
