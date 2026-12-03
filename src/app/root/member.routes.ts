import { Routes } from '@angular/router';
import { MembersComponent } from '../core/members/members';

export const memberRoutes: Routes = [
  { path: '**', component: MembersComponent, title: 'Member Portal | Lunar Lion Dance', data: { private: true, description: 'Sign in with Discord to access the Lunar Lion Dance member portal.' } }
];
