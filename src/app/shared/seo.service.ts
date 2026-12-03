import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { DestroyRef, Injectable, PLATFORM_ID, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Meta, Title } from '@angular/platform-browser';
import { ActivatedRoute, NavigationEnd, Router } from '@angular/router';

@Injectable({ providedIn: 'root' })
export class SeoService {
  private readonly document = inject(DOCUMENT);
  private readonly meta = inject(Meta);
  private readonly title = inject(Title);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private origin = '';

  constructor() {
    this.router.events.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(event => {
      if (event instanceof NavigationEnd) this.update(true);
    });
    if (this.browser) {
      void fetch('/api/v1/config').then(response => response.ok ? response.json() : null).then(config => {
        if (config?.publicSiteUrl) {
          const url = new URL(config.publicSiteUrl);
          if (url.protocol === 'https:' || url.hostname === 'localhost') { this.origin = url.origin; this.update(); }
        }
      }).catch(() => {});
    }
  }

  private update(moveFocus = false): void {
    let route = this.route.snapshot;
    while (route.firstChild) route = route.firstChild;
    const description = route.data['description'] || 'Lunar Lion Dance, a community lion dance troupe in Louisville, Kentucky.';
    const pageTitle = route.title || 'Lunar Lion Dance';
    const privatePage = this.router.url.startsWith('/members');
    this.title.setTitle(pageTitle);
    this.meta.updateTag({ name: 'description', content: description });
    this.meta.updateTag({ name: 'robots', content: privatePage || route.data['noindex'] ? 'noindex, nofollow' : 'index, follow' });
    this.meta.updateTag({ property: 'og:title', content: pageTitle });
    this.meta.updateTag({ property: 'og:description', content: description });
    this.meta.updateTag({ property: 'og:type', content: 'website' });
    this.meta.updateTag({ property: 'og:site_name', content: 'Lunar Lion Dance' });
    this.meta.updateTag({ property: 'og:image', content: this.origin + '/assets/backdrops/homepage.jpg' });
    this.meta.updateTag({ name: 'twitter:card', content: 'summary_large_image' });
    if (this.origin && !privatePage && !route.data['noindex']) {
      const canonicalUrl = this.origin + this.router.url.split(/[?#]/)[0];
      this.meta.updateTag({ property: 'og:url', content: canonicalUrl });
      let canonical = this.document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
      if (!canonical) { canonical = this.document.createElement('link'); canonical.rel = 'canonical'; this.document.head.appendChild(canonical); }
      canonical.href = canonicalUrl;
    } else {
      this.document.head.querySelector('link[rel="canonical"]')?.remove();
      this.meta.removeTag('property="og:url"');
    }
    if (this.browser && moveFocus) {
      const target = this.document.getElementById('main-content');
      if (this.router.lastSuccessfulNavigation?.trigger === 'imperative') target?.focus({ preventScroll: true });
    }
  }
}
