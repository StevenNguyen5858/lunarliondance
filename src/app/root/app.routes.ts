import { Routes } from '@angular/router';
import { HomePageComponent } from '../core/home-page/home-page.component';
import { BookComponent } from '../core/book/book';
import { ContactComponent } from '../core/contact/contact';
import { JoinComponent } from '../core/join/join';
import { MediaComponent } from '../core/media/media';
import { EventsComponent } from '../core/events/events';
import { NotFoundComponent } from '../core/not-found/not-found';
import { PrivacyComponent, TermsComponent } from '../core/legal/legal';

export const routes: Routes = [
  { path: 'home', redirectTo: '', pathMatch: 'full' },
  { path: '', component: HomePageComponent, title: 'Lunar Lion Dance | Louisville, Kentucky', data: { description: 'A community lion dance troupe in Louisville, Kentucky. Book a Lion Dance or Festival Drum Showcase, find public events, and join the team.' } },
  { path: 'book', component: BookComponent, title: 'Book a Performance | Lunar Lion Dance', data: { description: 'Invite Lunar Lion Dance to your celebration, festival, or event. Ask about Lion Dance and Festival Drum Showcase performances.' } },
  { path: 'events', component: EventsComponent, title: 'Upcoming Public Events | Lunar Lion Dance', data: { description: 'Find upcoming public Lunar Lion Dance performances and events in Louisville and the surrounding region.' } },
  { path: 'join', component: JoinComponent, title: 'Join the Team | Lunar Lion Dance', data: { description: 'Interested in lion dancing, drumming, or percussion? Contact Lunar Lion Dance to learn about joining our community troupe.' } },
  { path: 'media', component: MediaComponent, title: 'Share Media | Lunar Lion Dance', data: { description: 'Share download links for your Lunar Lion Dance photographs and videos, with photographer credit and publication permission.' } },
  { path: 'contact', component: ContactComponent, title: 'Contact Us | Lunar Lion Dance', data: { description: 'Get in touch with Lunar Lion Dance in Louisville, Kentucky.' } },
  { path: 'privacy', component: PrivacyComponent, title: 'Privacy | Lunar Lion Dance', data: { description: 'How inquiries, media submissions, Discord sign-in, and member availability information are used on the Lunar Lion Dance website.' } },
  { path: 'terms', component: TermsComponent, title: 'Website Terms | Lunar Lion Dance', data: { description: 'Using the Lunar Lion Dance website and its location suggestions.' } },
  { path: 'members', loadChildren: () => import('./member.routes').then(module => module.memberRoutes), data: { private: true } },
  { path: '404', component: NotFoundComponent, title: 'Page Not Found | Lunar Lion Dance', data: { noindex: true, description: 'This page could not be found.' } },
  { path: '**', component: NotFoundComponent, title: 'Page Not Found | Lunar Lion Dance', data: { noindex: true, description: 'This page could not be found. Return to Lunar Lion Dance or contact the team.' } }
];
