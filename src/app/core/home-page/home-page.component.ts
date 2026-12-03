import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MediaScrollerComponent } from '../../shared/components/media-scroller/media-scroller';
import { EventsComponent } from '../events/events';

@Component({
  selector: 'app-home-page',
  imports: [RouterLink, MediaScrollerComponent, EventsComponent],
  templateUrl: './home-page.component.html',
  styleUrl: './home-page.component.scss'
})
export class HomePageComponent {}
