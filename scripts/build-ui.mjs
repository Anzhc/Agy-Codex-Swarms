import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

async function buildSingleFileMcpApp(opts) {
  const jsBundle = await esbuild.build({
    entryPoints: [opts.entryTs],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
    write: false,
    platform: 'browser',
  });

  const cssBundle = await esbuild.build({
    entryPoints: [opts.entryCss],
    bundle: true,
    minify: true,
    write: false,
  });

  const jsCode = jsBundle.outputFiles[0].text
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '<\\!--');
  const cssCode = cssBundle.outputFiles[0].text.replace(/<\/style/gi, '<\\/style');

  const template = readFileSync(opts.templateHtml, 'utf8');
  if (!opts.linkRe.test(template) || !opts.scriptRe.test(template)) {
    throw new Error(`${opts.templateHtml} is missing expected stylesheet or module script tags`);
  }

  // Always pass callback functions so $', $`, $&, $$ in minified code are never expanded
  const html = template
    .replace(opts.linkRe, () => `<style>${cssCode}</style>`)
    .replace(opts.scriptRe, () => `<script type="module">${jsCode}</script>`);

  const count = (re) => (html.match(re) ?? []).length;
  if (
    count(/<script\b/gi) !== 1 ||
    count(/<\/script>/gi) !== 1 ||
    count(/<\/body>/gi) !== 1
  ) {
    throw new Error(`HTML integrity check failed for ${opts.outHtml}`);
  }

  const m = /<script type="module">([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error(`Could not extract inline module script in ${opts.outHtml}`);
  await esbuild.transform(m[1], { loader: 'js', format: 'esm', target: 'es2022' });

  mkdirSync(dirname(opts.outHtml), { recursive: true });
  writeFileSync(opts.outHtml, html, 'utf8');
  console.log(`Built and verified ${opts.outHtml} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB)`);
}

async function buildSidecarFrontend() {
  const outDir = resolve(root, 'dist/sidecar');
  mkdirSync(outDir, { recursive: true });

  await esbuild.build({
    entryPoints: [resolve(root, 'src/sidecar-ui/app.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    platform: 'browser',
    outfile: resolve(outDir, 'app.js'),
  });

  const cssRaw = readFileSync(resolve(root, 'src/sidecar-ui/styles.css'), 'utf8');
  const jsRaw = readFileSync(resolve(outDir, 'app.js'), 'utf8');
  const cssHash = createHash('sha256').update(cssRaw).digest('hex').slice(0, 10);
  const jsHash = createHash('sha256').update(jsRaw).digest('hex').slice(0, 10);

  const htmlRaw = readFileSync(resolve(root, 'src/sidecar-ui/index.html'), 'utf8')
    .replace(/href="\/styles\.css(?:\?[^"]*)?"/g, () => `href="/styles.css?v=${cssHash}"`)
    .replace(/src="\/app\.js(?:\?[^"]*)?"/g, () => `src="/app.js?v=${jsHash}"`);

  writeFileSync(resolve(outDir, 'index.html'), htmlRaw, 'utf8');
  writeFileSync(resolve(outDir, 'styles.css'), cssRaw, 'utf8');
  console.log(`Built sidecar frontend in ${outDir} (css=${cssHash}, js=${jsHash})`);
}

async function main() {
  await buildSingleFileMcpApp({
    entryTs: resolve(root, 'src/ui/center.ts'),
    entryCss: resolve(root, 'src/ui/center.css'),
    templateHtml: resolve(root, 'src/ui/center.html'),
    linkRe: /<link\s+rel="stylesheet"\s+href="\.\/center\.css"\s*\/?>/i,
    scriptRe: /<script\s+type="module"\s+src="\.\/center\.ts"\s*><\/script>/i,
    outHtml: resolve(root, 'dist/ui/center.html'),
  });
  await buildSidecarFrontend();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
