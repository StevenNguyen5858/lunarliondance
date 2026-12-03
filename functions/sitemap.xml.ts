interface SitemapEnv { SITE_URL?: string; }
const paths = ['/', '/book', '/events', '/join', '/media', '/contact', '/privacy', '/terms'];
export const onRequest: PagesFunction<SitemapEnv> = async ({ env, request }) => {
  const origin = new URL(env.SITE_URL || request.url).origin;
  const escape = (text: string) => text.replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[value]!));
  return new Response('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + paths.map(path => '<url><loc>' + escape(origin + path) + '</loc></url>').join('') + '</urlset>', { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
};
