/*
 * build.mjs — รวมแต่ละโหมดเป็นไฟล์ HTML ไฟล์เดียว (ดับเบิลคลิกเปิดได้ทันที ไม่ต้องใช้เว็บเซิร์ฟเวอร์ ไม่ต้องต่ออินเทอร์เน็ต)
 *   dist/index.html            หน้าเลือกโหมด Indoor / Outdoor
 *   dist/cdu-airflow-cfd.html  โหมด Outdoor (คอยล์ร้อน CDU)
 *   dist/indoor-cfd.html       โหมด Indoor (อากาศภายในห้อง)
 * (ยกเว้นฟอนต์ ซึ่งถอยไปใช้ฟอนต์ของเครื่องเมื่อออฟไลน์)
 *
 *   npm install && npm run build
 */
import { build } from 'esbuild';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const r = (...p) => path.join(root, ...p);

// จับคู่ 'three' และ 'three/addons/...' ไปยังสำเนาในโฟลเดอร์ vendor
const vendorThree = {
  name: 'vendor-three',
  setup(b) {
    b.onResolve({ filter: /^three(\/.*)?$/ }, (a) => ({
      path: a.path === 'three' ? r('vendor/three/three.module.js') : r('vendor/three', a.path.slice('three/'.length)),
    }));
  },
};

async function bundle(entry) {
  const res = await build({
    entryPoints: [r(entry)], bundle: true, format: 'iife', minify: true, write: false,
    target: 'es2022', plugins: [vendorThree], logLevel: 'warning',
    supported: { 'import-meta': false },
  });
  return res.outputFiles[0].text;
}

const [workerJs, mainJs, css, html, inWorkerJs, inMainJs, inCss, inHtml, launcher] = await Promise.all([
  bundle('src/worker.js'), bundle('src/main.js'),
  readFile(r('src/app.css'), 'utf8'), readFile(r('index.html'), 'utf8'),
  bundle('src/indoor/worker.js'), bundle('src/indoor/app.js'),
  readFile(r('src/indoor/indoor.css'), 'utf8'), readFile(r('indoor.html'), 'utf8'), readFile(r('launcher.html'), 'utf8'),
]);

const safe = (s) => s.replace(/<\/script/gi, '<\\/script');
// ลิงก์กลับหน้าเลือกโหมด: ตอนพัฒนาใช้ launcher.html, ในโฟลเดอร์ dist คือ index.html
const homeLink = (h) => h.replace('href="launcher.html"', 'href="index.html"');
let out = homeLink(html)
  .replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '')
  .replace('<link rel="stylesheet" href="src/app.css">', () => `<style>\n${css}</style>`)
  .replace('<script type="module" src="src/main.js"></script>', () =>
    `<script>globalThis.__CFD_WORKER_SRC__ = ${safe(JSON.stringify(workerJs))};</script>\n<script>${safe(mainJs)}</script>`);

if (out.includes('src/main.js') || out.includes('importmap')) throw new Error('แทนที่ส่วนหัว HTML ไม่สำเร็จ');
await mkdir(r('dist'), { recursive: true });
await writeFile(r('dist/cdu-airflow-cfd.html'), out);
// service worker สำหรับคำนวณหลายเธรดเมื่อวางไฟล์บนเว็บเซิร์ฟเวอร์ (ไม่จำเป็นเมื่อเปิดจาก file://)
await copyFile(r('coi-sw.js'), r('dist/coi-sw.js'));
console.log(`dist/cdu-airflow-cfd.html  ${(out.length / 1024).toFixed(0)} KB`);

// ── โหมด Indoor ──
const inOut = homeLink(inHtml)
  .replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '')
  .replace('<link rel="stylesheet" href="src/indoor/indoor.css">', () => `<style>\n${inCss}</style>`)
  .replace('<script type="module" src="src/indoor/app.js"></script>', () =>
    `<script>globalThis.__INDOOR_WORKER_SRC__ = ${safe(JSON.stringify(inWorkerJs))};</script>\n<script>${safe(inMainJs)}</script>`);
if (inOut.includes('src/indoor/app.js') || inOut.includes('importmap')) throw new Error('แทนที่ส่วนหัว HTML ของโหมด Indoor ไม่สำเร็จ');
await writeFile(r('dist/indoor-cfd.html'), inOut);
console.log(`dist/indoor-cfd.html       ${(inOut.length / 1024).toFixed(0)} KB`);

// ── หน้าเลือกโหมด ──
const home = launcher.replace('href="index.html"', 'href="cdu-airflow-cfd.html"').replace('href="indoor.html"', 'href="indoor-cfd.html"');
if (!home.includes('cdu-airflow-cfd.html') || !home.includes('indoor-cfd.html')) throw new Error('แทนที่ลิงก์หน้าเลือกโหมดไม่สำเร็จ');
await writeFile(r('dist/index.html'), home);
console.log('dist/index.html            (เลือกโหมด)');
