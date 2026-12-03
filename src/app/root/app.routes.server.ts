import { RenderMode, ServerRoute } from '@angular/ssr';

export const serverRoutes: ServerRoute[] = [
  { path: 'members', renderMode: RenderMode.Client },
  { path: 'members/**', renderMode: RenderMode.Client },
  { path: '**', renderMode: RenderMode.Prerender }
];
