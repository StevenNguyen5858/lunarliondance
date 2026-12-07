import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-not-found', standalone: true, imports: [RouterLink],
  template: '<main class="page-shell"><h1>Page not found</h1><p>We couldn’t find that page.</p><div class="actions"><a class="action-link" routerLink="/">Return Home</a><a class="action-link secondary" routerLink="/contact">Contact Us</a></div></main>',
  styles: '.actions { display: flex; flex-wrap: wrap; gap: .75rem; }'
})
export class NotFoundComponent {}
