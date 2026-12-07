import { isPlatformBrowser } from '@angular/common';
import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, HostListener, NgZone, OnDestroy, PLATFORM_ID, ViewChild, inject, isDevMode } from '@angular/core';

interface MediaImage { src: string; width: number; height: number; }
interface Manifest { images: string[]; dimensions?: Record<string, { width: number; height: number }>; }

@Component({
  selector: 'app-media-scroller', standalone: true,
  templateUrl: './media-scroller.html', styleUrl: './media-scroller.scss'
})
export class MediaScrollerComponent implements AfterViewInit, OnDestroy {
  @ViewChild('viewport') private viewport?: ElementRef<HTMLElement>;
  @ViewChild('viewer') private viewer?: ElementRef<HTMLDialogElement>;
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly zone = inject(NgZone);
  private readonly changes = inject(ChangeDetectorRef);
  private observer?: IntersectionObserver;
  private imageObserver?: IntersectionObserver;
  private resizeObserver?: ResizeObserver;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private frame = 0;
  private lastFrame = 0;
  private visible = false;
  private hover = false;
  private focused = false;
  private interacting = false;
  private touching = false;
  private idleUntil = 0;
  private groupWidth = 0;
  private initialized = false;
  private pointer: { id: number; x: number; lastX: number; time: number; dragged: boolean; mouse: boolean } | null = null;
  private velocity = 0;
  private scrollRemainder = 0;
  private suppressClickUntil = 0;
  private lastTrigger?: HTMLElement;
  private previousOverflow = '';
  private destroyed = false;
  private motion?: MediaQueryList;
  private readonly motionChange = () => { this.paused = this.motion?.matches ?? false; this.schedule(); this.changes.markForCheck(); };

  readonly groups = [0, 1, 2];
  images: MediaImage[] = [];
  paused = false;
  loading = true;
  error = false;
  selectedIndex: number | null = null;
  get selected(): MediaImage | undefined { return this.selectedIndex === null ? undefined : this.images[this.selectedIndex]; }

  ngAfterViewInit(): void {
    if (!this.browser) return;
    this.motion = matchMedia('(prefers-reduced-motion: reduce)');
    this.paused = this.motion.matches;
    this.motion.addEventListener('change', this.motionChange);
    this.zone.runOutsideAngular(() => {
      this.observer = new IntersectionObserver(entries => {
        this.visible = entries.some(entry => entry.isIntersecting);
        this.schedule();
      });
      this.observer.observe(this.viewport!.nativeElement);
      this.resizeObserver = new ResizeObserver(() => this.measure());
      this.resizeObserver.observe(this.viewport!.nativeElement);
    });
    void this.load();
    if (isDevMode()) this.refreshTimer = setInterval(() => void this.load(), 5000);
  }

  async load(): Promise<void> {
    try {
      const response = await fetch('assets/mediapool/manifest.json', { cache: isDevMode() ? 'no-store' : 'default' });
      if (!response.ok) throw new Error('Media unavailable');
      const manifest = await response.json() as Manifest;
      if (!Array.isArray(manifest.images) || manifest.images.some(src => typeof src !== 'string' || !src.startsWith('assets/mediapool/'))) throw new Error('Invalid media manifest');
      if (this.destroyed) return;
      const images = manifest.images.map(src => ({ src, width: manifest.dimensions?.[src]?.width || 4, height: manifest.dimensions?.[src]?.height || 3 }));
      if (JSON.stringify(images) !== JSON.stringify(this.images)) {
        this.images = images;
        this.initialized = false;
        this.changes.detectChanges();
        this.zone.runOutsideAngular(() => {
          this.measure();
          this.observeImages();
        });
      }
      this.error = false;
    } catch {
      if (!this.images.length) this.error = true;
    } finally {
      if (!this.destroyed) { this.loading = false; this.changes.markForCheck(); }
    }
  }

  private observeImages(): void {
    this.imageObserver?.disconnect();
    this.imageObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = entry.target as HTMLImageElement;
        if (img.dataset['src']) img.src = img.dataset['src'];
        this.imageObserver?.unobserve(img);
      }
    }, { root: this.viewport!.nativeElement, rootMargin: '0px 500px' });
    this.viewport?.nativeElement.querySelectorAll('img[data-src]').forEach(img => this.imageObserver!.observe(img));
  }

  private measure(): void {
    const viewport = this.viewport?.nativeElement;
    const group = viewport?.querySelector<HTMLElement>('.media-group');
    if (!viewport || !group) return;
    const previousWidth = this.groupWidth;
    this.groupWidth = group.getBoundingClientRect().width;
    if (!this.groupWidth) return;
    if (!this.initialized) {
      viewport.scrollLeft = this.groupWidth;
      this.initialized = true;
    } else if (previousWidth && previousWidth !== this.groupWidth) {
      viewport.scrollLeft = this.groupWidth + ((viewport.scrollLeft - previousWidth) / previousWidth) * this.groupWidth;
    }
    this.schedule();
  }

  onScroll(): void {
    const viewport = this.viewport?.nativeElement;
    if (!viewport || !this.groupWidth) return;
    if (viewport.querySelector('.media-photo:focus')) return;
    if (viewport.scrollLeft < this.groupWidth * .5) viewport.scrollLeft += this.groupWidth;
    else if (viewport.scrollLeft >= this.groupWidth * 1.5) viewport.scrollLeft -= this.groupWidth;
  }

  setHover(value: boolean): void { this.hover = value; if (!value) this.deferAuto(); this.schedule(); }
  setFocus(value: boolean, event?: FocusEvent): void {
    if (!value && event?.relatedTarget && this.viewport?.nativeElement.parentElement?.contains(event.relatedTarget as Node)) return;
    this.focused = value;
    if (!value) { this.onScroll(); this.deferAuto(); }
    this.schedule();
  }
  interact(): void { this.velocity = 0; this.scrollRemainder = 0; this.deferAuto(); }
  touch(event: TouchEvent): void {
    this.touching = event.touches.length > 0;
    this.interact();
    this.schedule();
  }
  toggle(): void { this.paused = !this.paused; this.schedule(); }

  private deferAuto(): void {
    this.idleUntil = performance.now() + 2200;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.schedule(), 2250);
  }

  move(direction: number): void {
    const viewport = this.viewport?.nativeElement;
    if (!viewport) return;
    this.interact();
    const distance = direction * viewport.clientWidth * .7;
    const target = viewport.scrollLeft + distance;
    const crossesLoop = this.groupWidth > 0 && (target < this.groupWidth * .5 || target >= this.groupWidth * 1.5);
    // Recentring cancels native smooth scrolling, so finish boundary-crossing steps immediately.
    viewport.scrollBy({ left: distance, behavior: this.motion?.matches || crossesLoop ? 'instant' : 'smooth' });
  }

  onKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    this.move(event.key === 'ArrowRight' ? 1 : -1);
  }

  pointerDown(event: PointerEvent): void {
    if (event.pointerType === 'mouse') {
      event.preventDefault();
      const focused = this.viewport?.nativeElement.querySelector<HTMLElement>('.media-photo:focus');
      focused?.blur();
    }
    this.interacting = true;
    this.velocity = 0;
    this.deferAuto();
    this.pointer = { id: event.pointerId, x: event.clientX, lastX: event.clientX, time: performance.now(), dragged: false, mouse: event.pointerType === 'mouse' };
    this.schedule();
  }

  pointerMove(event: PointerEvent): void {
    const pointer = this.pointer;
    if (!pointer || pointer.id !== event.pointerId) return;
    const delta = event.clientX - pointer.lastX;
    if (!pointer.dragged && Math.abs(event.clientX - pointer.x) > 7) {
      pointer.dragged = true;
      if (pointer.mouse) this.viewport!.nativeElement.setPointerCapture(event.pointerId);
    }
    if (pointer.dragged) {
      const now = performance.now();
      if (pointer.mouse) {
        event.preventDefault();
        this.viewport!.nativeElement.scrollLeft -= delta;
        this.velocity = Math.max(-1.8, Math.min(1.8, -delta / Math.max(8, now - pointer.time)));
      }
      pointer.time = now;
      this.suppressClickUntil = now + 400;
    }
    pointer.lastX = event.clientX;
  }

  @HostListener('document:pointerup', ['$event'])
  pointerUp(event: PointerEvent): void {
    if (!this.pointer || this.pointer.id !== event.pointerId) return;
    if (this.pointer?.dragged) {
      this.suppressClickUntil = performance.now() + 400;
      if (this.viewport?.nativeElement.hasPointerCapture(event.pointerId)) this.viewport.nativeElement.releasePointerCapture(event.pointerId);
    }
    this.pointer = null;
    this.interacting = false;
    this.deferAuto();
    this.schedule();
  }

  open(index: number, event: MouseEvent): void {
    if (performance.now() < this.suppressClickUntil) { event.preventDefault(); return; }
    this.selectedIndex = index;
    this.lastTrigger = this.viewport?.nativeElement.querySelectorAll<HTMLElement>('.media-group')[1]?.querySelectorAll<HTMLElement>('.media-photo')[index] || event.currentTarget as HTMLElement;
    this.previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    this.changes.detectChanges();
    this.viewer?.nativeElement.showModal();
    this.schedule();
  }

  close(): void {
    this.viewer?.nativeElement.close();
    this.selectedIndex = null;
    document.body.style.overflow = this.previousOverflow;
    this.lastTrigger?.focus();
    this.deferAuto();
    this.changes.markForCheck();
  }

  viewerKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') { event.preventDefault(); this.close(); }
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      this.next(event.key === 'ArrowRight' ? 1 : -1);
    }
  }
  next(direction: number): void {
    if (this.selectedIndex !== null) this.selectedIndex = (this.selectedIndex + direction + this.images.length) % this.images.length;
  }
  backdrop(event: MouseEvent): void { if (event.target === this.viewer?.nativeElement) this.close(); }

  @HostListener('document:visibilitychange')
  visibilityChange(): void { this.schedule(); }

  private schedule(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (!this.visible || document.hidden || this.selectedIndex !== null || this.destroyed) return;
    const auto = !this.paused && !this.hover && !this.focused && !this.interacting && !this.touching && performance.now() >= this.idleUntil;
    if (!auto && (this.interacting || this.touching || Math.abs(this.velocity) < .02)) return;
    this.lastFrame = performance.now();
    this.zone.runOutsideAngular(() => { this.frame = requestAnimationFrame(time => this.tick(time)); });
  }

  private tick(time: number): void {
    this.frame = 0;
    if (!this.visible || document.hidden || this.selectedIndex !== null || this.destroyed) return;
    const elapsed = Math.min(40, time - this.lastFrame);
    this.lastFrame = time;
    const viewport = this.viewport?.nativeElement;
    if (!viewport || !this.groupWidth) return;
    if (!this.interacting && Math.abs(this.velocity) >= .02) {
      this.scrollRemainder += this.velocity * elapsed;
      this.velocity *= Math.pow(.94, elapsed / 16);
    } else if (!this.paused && !this.hover && !this.focused && !this.interacting && !this.touching && time >= this.idleUntil) {
      this.scrollRemainder += .025 * elapsed;
    } else return;
    // Browsers may round scrollLeft writes; accumulate subpixel movement between frames.
    const distance = Math.trunc(this.scrollRemainder);
    if (distance) { viewport.scrollLeft += distance; this.scrollRemainder -= distance; }
    this.onScroll();
    this.frame = requestAnimationFrame(next => this.tick(next));
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.observer?.disconnect();
    this.imageObserver?.disconnect();
    this.resizeObserver?.disconnect();
    this.motion?.removeEventListener('change', this.motionChange);
    if (this.selectedIndex !== null) { this.viewer?.nativeElement.close(); document.body.style.overflow = this.previousOverflow; }
  }
}
