// Génère un PDF par fiche de la bible : node scripts/bible-pdf.mjs [dossier de sortie]
// Markdown -> HTML (marked) -> PDF (Chromium via Playwright, déjà présent sur les postes de dev et en CI).
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { marked } from 'marked';
import { createRequire } from 'node:module';

const root = path.resolve('docs/bible');
const out = path.resolve(process.argv[2] ?? 'docs/bible/pdf');
// Playwright n'est pas une dépendance du projet : on prend celui de la machine (NODE_PATH ou installation globale).
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const css = `
  @page { size: A4; margin: 18mm 16mm 20mm; }
  body { font: 11pt/1.5 Helvetica, Arial, sans-serif; color: #1e1e1e; }
  h1 { font-size: 22pt; margin: 0 0 4mm; } h2 { font-size: 14pt; margin: 7mm 0 2mm; border-bottom: 1px solid #ddd; }
  h3 { font-size: 12pt; } table { border-collapse: collapse; width: 100%; margin: 3mm 0; font-size: 9.5pt; }
  th, td { border: 1px solid #ccc; padding: 4px 6px; text-align: left; vertical-align: top; } th { background: #f1f3f5; }
  code { background: #f1f3f5; padding: 1px 4px; border-radius: 3px; font-size: 9.5pt; }
  pre { background: #f8f9fa; padding: 8px; border-radius: 4px; } pre code { background: none; }
  blockquote { border-left: 4px solid #f59e0b; background: #fff9db; margin: 3mm 0; padding: 2mm 4mm; }
  img { max-width: 100%; } .meta { color: #666; font-size: 9pt; margin-bottom: 6mm; }
`;

async function files(dir) {
  const r = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && !['pdf', 'schemas'].includes(e.name)) r.push(...await files(p));
    else if (e.name.endsWith('.md')) r.push(p);
  }
  return r.sort();
}

const browser = await chromium.launch();
const page = await browser.newPage();
for (const file of await files(root)) {
  let md = await readFile(file, 'utf8');
  const meta = {};
  md = md.replace(/^---\n([\s\S]*?)\n---\n/, (_, m) => { for (const l of m.split('\n')) { const [k, ...v] = l.split(':'); meta[k.trim()] = v.join(':').trim(); } return ''; });
  const body = marked.parse(md);
  const metaLine = [meta.roles && `Rôles : ${meta.roles}`, meta.mise_a_jour && `Mis à jour le ${meta.mise_a_jour}`].filter(Boolean).join(' · ');
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><base href="${pathToFileURL(path.dirname(file))}/"><style>${css}</style></head>
    <body>${body.replace('</h1>', `</h1><div class="meta">${metaLine} · Formule ERP, la bible</div>`)}</body></html>`;
  const rel = path.relative(root, file).replace(/\.md$/, '.pdf');
  const target = path.join(out, rel);
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = path.join(path.dirname(file), '.render.html');
  await writeFile(tmp, html);
  await page.goto(pathToFileURL(tmp).href, { waitUntil: 'load' });
  await page.pdf({ path: target, format: 'A4', printBackground: true,
    displayHeaderFooter: true, headerTemplate: '<div></div>',
    footerTemplate: '<div style="font-size:8pt;color:#888;width:100%;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>' });
  await (await import('node:fs/promises')).rm(tmp);
  console.log(rel);
}
await browser.close();
