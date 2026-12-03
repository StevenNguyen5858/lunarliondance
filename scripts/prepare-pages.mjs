import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const output = path.resolve('dist/lunarliondance/browser');
await copyFile(path.join(output, '404', 'index.html'), path.join(output, '404.html'));
const siteUrl = process.env['SITE_URL'];
if (siteUrl) {
  const origin = new URL(siteUrl).origin;
  const escape = value => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory() && entry.name !== 'assets') await visit(target);
      else if (entry.isFile() && entry.name.endsWith('.html')) {
        let html = await readFile(target, 'utf8');
        const relative = path.relative(output, target).replaceAll('\\', '/');
        const privatePage = relative.startsWith('members/') || relative.startsWith('404/') || relative === '404.html' || relative === 'index.csr.html';
        const pagePath = relative === 'index.html' ? '/' : '/' + relative.replace(/\/index\.html$/, '').replace(/\.html$/, '');
        html = html.replace(/(property="og:image" content=")\/assets\//g, '$1' + escape(origin) + '/assets/');
        if (!privatePage) html = html.replace('</head>', '<link rel="canonical" href="' + escape(origin + pagePath) + '"><meta property="og:url" content="' + escape(origin + pagePath) + '"></head>');
        await writeFile(target, html);
      }
    }
  }
  await visit(output);
}
