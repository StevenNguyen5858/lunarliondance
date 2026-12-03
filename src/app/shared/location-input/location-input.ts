import { CommonModule, isPlatformBrowser } from '@angular/common';
import { Component, Input, forwardRef, inject, PLATFORM_ID, OnDestroy, NgZone } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

interface Place { formattedAddress?: string; fetchFields(options: { fields: string[] }): Promise<unknown>; }
interface Prediction { text: { toString(): string }; toPlace(): Place; }
interface PlacesLibrary {
  AutocompleteSessionToken: new () => unknown;
  AutocompleteSuggestion: { fetchAutocompleteSuggestions(options: Record<string, unknown>): Promise<{ suggestions: { placePrediction?: Prediction }[] }> };
}
interface MapsWindow extends Window { google?: { maps: { importLibrary(name: string): Promise<PlacesLibrary> } }; __lunarMapsReady?: () => void; }
let libraryPromise: Promise<PlacesLibrary | null> | undefined;
async function loadPlaces(): Promise<PlacesLibrary | null> {
  if (libraryPromise) return libraryPromise;
  libraryPromise = (async () => {
    const win = window as MapsWindow;
    if (win.google?.maps) return win.google.maps.importLibrary('places');
    const response = await fetch('/api/v1/config', { headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    const config = await response.json() as { googleMapsApiKey?: string };
    if (!config.googleMapsApiKey) return null;
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      const timeout = window.setTimeout(() => reject(new Error('Location suggestions unavailable')), 12000);
      win.__lunarMapsReady = () => { clearTimeout(timeout); resolve(); delete win.__lunarMapsReady; };
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(config.googleMapsApiKey!)}&loading=async&libraries=places&v=weekly&callback=__lunarMapsReady`;
      script.async = true;
      script.onerror = () => { clearTimeout(timeout); reject(new Error('Location suggestions unavailable')); };
      document.head.appendChild(script);
    });
    return win.google?.maps.importLibrary('places') ?? null;
  })().catch(() => null);
  return libraryPromise;
}

@Component({
  selector: 'app-location-input', standalone: true, imports: [CommonModule],
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => LocationInputComponent), multi: true }],
  template: `
    <div class="location-field">
      <label [for]="inputId">{{ label }}{{ required ? ' *' : '' }}</label>
      <input [id]="inputId" type="text" role="combobox" autocomplete="off" aria-autocomplete="list"
        [attr.aria-controls]="inputId + '-suggestions'" [attr.aria-expanded]="suggestions.length > 0"
        [attr.aria-activedescendant]="active >= 0 ? inputId + '-option-' + active : null"
        [attr.aria-describedby]="inputId + '-hint'" [required]="required" [disabled]="disabled"
        [maxLength]="maxLength" [value]="value" (input)="input($event)" (focus)="focus()"
        (blur)="blur()" (keydown)="keydown($event)" />
      <div class="suggestions" *ngIf="suggestions.length">
        <ul role="listbox" [id]="inputId + '-suggestions'" aria-label="Suggested locations">
          <li *ngFor="let suggestion of suggestions; let i = index" role="option"
            [id]="inputId + '-option-' + i" [attr.aria-selected]="active === i"
            [class.active]="active === i" (pointerdown)="$event.preventDefault()" (click)="select(suggestion)">
            {{ suggestion.text.toString() }}
          </li>
        </ul>
        <div class="attribution" translate="no">Google Maps</div>
      </div>
      <small [id]="inputId + '-hint'">{{ unavailable ? 'Suggestions are unavailable. You can still type any venue or address.' : 'Type a venue or address. You can use your own location without selecting a suggestion.' }}</small>
    </div>
  `,
  styles: [`
    :host{display:block;min-width:0}.location-field{position:relative;display:grid;gap:.4rem}label{font-weight:600}
    input{box-sizing:border-box;width:100%;min-width:0;border:1px solid #cdc4bf;border-radius:8px;padding:.65rem;font:inherit;background:#fff;color:#222;min-height:44px}
    small{font-size:.875rem;color:#655954}.suggestions{position:absolute;top:5rem;left:0;right:0;background:white;border:1px solid #bba9a6;z-index:20;box-shadow:0 3px 8px #0002}
    ul{list-style:none;padding:0;margin:0}li{padding:.7rem;cursor:pointer;font-size:1rem}li.active,li:hover{background:#f7ebeb}.attribution{padding:.65rem;text-align:right;white-space:nowrap;font:normal 400 1rem sans-serif;letter-spacing:normal;color:#5e5e5e}
  `]
})
export class LocationInputComponent implements ControlValueAccessor, OnDestroy {
  @Input() inputId = 'event-location';
  @Input() label = 'Event location';
  @Input() required = false;
  @Input() maxLength = 500;
  value = '';
  disabled = false;
  suggestions: Prediction[] = [];
  active = -1;
  unavailable = false;
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly zone = inject(NgZone);
  private places: PlacesLibrary | null = null;
  private token: unknown;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private destroyed = false;
  private change: (value: string) => void = () => {};
  private touched: () => void = () => {};
  writeValue(value: unknown): void { this.value = typeof value === 'string' ? value : ''; }
  registerOnChange(fn: (value: string) => void): void { this.change = fn; }
  registerOnTouched(fn: () => void): void { this.touched = fn; }
  setDisabledState(disabled: boolean): void { this.disabled = disabled; }
  async focus(): Promise<void> {
    if (!this.browser || this.places) return;
    this.places = await loadPlaces();
    if (this.destroyed) return;
    this.zone.run(() => { this.unavailable = !this.places; });
  }
  input(event: Event): void {
    this.setValue((event.target as HTMLInputElement).value);
    clearTimeout(this.timer);
    const generation = ++this.generation;
    this.suggestions = [];
    this.active = -1;
    if (this.value.trim().length < 3) return;
    this.timer = setTimeout(() => void this.suggest(generation), 350);
  }
  private async suggest(generation: number): Promise<void> {
    await this.focus();
    if (!this.places || generation !== this.generation || this.destroyed) return;
    try {
      this.token ??= new this.places.AutocompleteSessionToken();
      const result = await this.places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input: this.value, sessionToken: this.token,
        locationBias: { center: { lat: 38.2527, lng: -85.7585 }, radius: 50000 }, region: 'us'
      });
      if (generation !== this.generation || this.destroyed) return;
      this.zone.run(() => { this.suggestions = result.suggestions.flatMap(suggestion => suggestion.placePrediction ? [suggestion.placePrediction] : []); });
    } catch { this.zone.run(() => { this.suggestions = []; this.unavailable = true; }); }
  }
  async select(prediction: Prediction): Promise<void> {
    const generation = ++this.generation;
    this.suggestions = [];
    this.active = -1;
    try {
      const place = prediction.toPlace();
      // Only retain the end user's selected transaction address; never cache predictions or POI details.
      await place.fetchFields({ fields: ['formattedAddress'] });
      if (!this.destroyed && generation === this.generation && place.formattedAddress) this.zone.run(() => this.setValue(place.formattedAddress!));
    } catch { this.zone.run(() => { this.unavailable = true; }); }
    finally { this.token = undefined; }
  }
  keydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') { this.suggestions = []; ++this.generation; return; }
    if (!this.suggestions.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.active = (this.active + (event.key === 'ArrowDown' ? 1 : -1) + this.suggestions.length) % this.suggestions.length;
    } else if (event.key === 'Enter' && this.active >= 0) { event.preventDefault(); void this.select(this.suggestions[this.active]); }
  }
  blur(): void { this.touched(); this.suggestions = []; this.active = -1; ++this.generation; this.token = undefined; clearTimeout(this.timer); }
  private setValue(value: string): void { this.value = value; this.change(value); }
  ngOnDestroy(): void { this.destroyed = true; ++this.generation; clearTimeout(this.timer); }
}
