export const onRequest: PagesFunction<{ SITE_URL?: string }> = async ({ env, request }) => new Response(
  'User-agent: *\nAllow: /\nDisallow: /members\nDisallow: /api/\nSitemap: ' + new URL(env.SITE_URL || request.url).origin + '/sitemap.xml\n',
  { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } }
);
