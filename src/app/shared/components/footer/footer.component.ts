import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PUBLIC_LINKS, SITE } from '../../site.config';

@Component({
  selector: 'app-footer', standalone: true, imports: [RouterLink],
  templateUrl: './footer.component.html', styleUrl: './footer.component.scss'
})
export class FooterComponent {
  readonly site = SITE;
  readonly links = PUBLIC_LINKS;
}
