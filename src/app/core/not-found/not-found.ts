import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-not-found', standalone: true, imports: [RouterLink],
  template: '<main class="page-shell"><h1>Page not found</h1><p>We could not find that page. You can return home or get in touch with Lunar Lion Dance.</p><p><a class="action-link" routerLink="/">Return Home</a></p><a routerLink="/contact">Contact Us</a></main>'
})
export class NotFoundComponent {}
