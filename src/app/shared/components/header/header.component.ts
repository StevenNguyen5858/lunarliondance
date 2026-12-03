import { Component, DestroyRef, ElementRef, HostListener, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { PUBLIC_LINKS } from '../../site.config';

@Component({
  selector: 'app-header', standalone: true, imports: [RouterLink, RouterLinkActive],
  templateUrl: './header.component.html', styleUrl: './header.component.scss'
})
export class HeaderComponent {
  private readonly element: ElementRef<HTMLElement> = inject(ElementRef);
  readonly links = PUBLIC_LINKS;
  menuOpen = false;

  constructor() {
    inject(Router).events.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(event => {
      if (event instanceof NavigationEnd) this.menuOpen = false;
    });
  }

  @HostListener('document:keydown.escape')
  closeWithEscape(): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.element.nativeElement.querySelector<HTMLButtonElement>('.menu-toggle')?.focus();
  }

  @HostListener('document:click', ['$event'])
  closeOutside(event: MouseEvent): void {
    if (!this.element.nativeElement.contains(event.target as Node)) this.menuOpen = false;
  }

  @HostListener('focusout', ['$event'])
  closeOnFocusExit(event: FocusEvent): void {
    if (!this.element.nativeElement.contains(event.relatedTarget as Node)) this.menuOpen = false;
  }
}
