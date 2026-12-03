import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { InquiryComponent } from '../../shared/inquiry/inquiry';

@Component({
  selector: 'app-book',
  standalone: true,
  imports: [RouterLink, InquiryComponent],
  templateUrl: './book.html',
  styleUrl: './book.scss'
})
export class BookComponent {

}
