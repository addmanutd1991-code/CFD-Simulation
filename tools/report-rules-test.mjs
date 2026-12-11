/*
 * report-rules-test.mjs — ทดสอบแนวปฏิบัติจากรายงานจริง (src/report-rules.js) และการสร้างรายงาน Excel (src/form-report.js)
 *   npm run test:report
 * ค่าที่ใช้ตรวจมาจากรายงาน S Sriracha (ภายนอก 40 °C), Ocean view / Koala / SK16 (ภายนอก 35 °C)
 */
import assert from 'node:assert/strict';
import { autoBands, bandOf, syncBands, windFacing, optionAdvice, notRecommended } from '../src/report-rules.js';
import { newScene, makeObject, normalizeScene } from '../src/scene.js';
import { buildFormReport } from '../src/form-report.js';
import { setLang } from '../src/i18n.js';

setLang('th');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('  ✓', name); };

ok('เกณฑ์ตามอุณหภูมิภายนอก: 35 °C → 40/46 · 40 °C → 45/46', () => {
  assert.deepEqual(autoBands(35), { green: 40, red: 46 });
  assert.deepEqual(autoBands(40), { green: 45, red: 46 });
  assert.deepEqual(autoBands(42), { green: 47, red: 48 });   // แดงต้องสูงกว่าเขียวเสมอ
});

ok('แถบสีตรงกับตารางในรายงาน S Sriracha (ภายนอก 40 °C)', () => {
  const b = autoBands(40);
  assert.equal(bandOf(44.5, b), 'green');
  assert.equal(bandOf(45.7, b), 'yellow');
  assert.equal(bandOf(46.0, b), 'yellow');
  assert.equal(bandOf(46.6, b), 'red');
});

ok('ไฟล์เก่า: 40/46 → ตามภายนอก · ค่าที่แก้เองคงไว้', () => {
  const a = normalizeScene({ site: { ambient: 40 }, bands: { green: 40, red: 46 }, objects: [] });
  assert.deepEqual([a.bands.green, a.bands.red, a.bands.auto], [45, 46, true]);
  const c = normalizeScene({ site: { ambient: 40 }, bands: { green: 42, red: 47 }, objects: [] });
  assert.deepEqual([c.bands.green, c.bands.red, c.bands.auto], [42, 47, false]);
  const s = newScene(); s.site.ambient = 38; syncBands(s);
  assert.equal(s.bands.green, 43);
});

// ลาน CDU 2 เครื่อง ระแนงอยู่ทางทิศใต้ (+z) ของเครื่อง → หน้าอาคารหันไปทิศใต้
function site({ louver = 54, duct = 0, model = 'RXQ16BY1S' } = {}) {
  const s = newScene();
  s.objects.push(makeObject(s, 'cdu', { x: 0, z: 0, model, duct }));
  s.objects.push(makeObject(s, 'cdu', { x: 2, z: 0, model, duct }));
  s.objects.push(makeObject(s, 'wall', { x1: -2, z1: 2, x2: 4, z2: 2, height: 2.4, louver }));
  return s;
}

ok('ลมปะทะด้านหน้า / ด้านข้าง / ด้านหลัง เทียบระแนง', () => {
  const s = site();
  s.site.windSpeed = 4;
  assert.equal(windFacing(s, 180), 'front');   // ลมจากทิศใต้ → ปะทะระแนงด้านหน้า
  assert.equal(windFacing(s, 90), 'side');
  assert.equal(windFacing(s, 270), 'side');
  assert.equal(windFacing(s, 0), 'back');
  assert.equal(windFacing(s, 180, 0), null);    // ไม่มีลม
});

ok('Remark: ระแนง < 70% + เกินแดง + ไม่มี Hood → แนะนำระแนง > 70% และติด Hood', () => {
  const r = optionAdvice(site(), [[{ name: '1', Tin: 46.6 }, { name: '2', Tin: 45.7 }]], autoBands(40));
  assert.equal(r.red, 1);
  assert.match(r.lines.join('\n'), /Free area มากกว่า 70%/);
  assert.match(r.lines.join('\n'), /ติดตั้ง Hood/);
  assert.match(r.lines.join('\n'), /Short circuit/);
});

ok('Remark: ติด Hood แล้วยังเกิน → จุดอับลม แนะนำย้ายตำแหน่ง', () => {
  const r = optionAdvice(site({ louver: 75, duct: 1 }), [[{ name: '1', Tin: 47.2 }]], autoBands(35));
  assert.match(r.lines.join('\n'), /จุดอับลม/);
  assert.doesNotMatch(r.lines.join('\n'), /Free area/);
});

ok('Remark: ใช้ค่าแย่สุดของแต่ละเครื่องจากทุกสภาพลม', () => {
  const r = optionAdvice(site({ louver: 75 }), [[{ name: '1', Tin: 36.9 }], [{ name: '1', Tin: 41.2 }]], autoBands(35));
  assert.equal(r.yellow, 1);
  assert.equal(r.worst, 41.2);
});

ok('Remark: ทุกเครื่องผ่าน (Koala อาคาร A)', () => {
  const r = optionAdvice(site({ louver: 75 }), [[{ name: '1', Tin: 36.9 }, { name: '2', Tin: 36.1 }]], autoBands(35));
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /ไม่เกิน 40 °C/);
});

ok('ไม่แนะนำ: ทางเลือกที่เกินแดงเมื่อมีทางเลือกอื่นผ่าน', () => {
  assert.deepEqual(notRecommended([{ worst: 47, red: 3 }, { worst: 42, red: 0 }]), [true, false]);
  assert.deepEqual(notRecommended([{ worst: 47.6, red: 40 }, { worst: 47.9, red: 40 }]), [false, false]);   // SK16: แย่พอกัน
  assert.deepEqual(notRecommended([{ worst: 41, red: 0 }]), [false]);
});

ok('สร้าง Excel: A3 สองทางเลือกต่อหน้า และ A4 ตาราง 2 คอลัมน์ (45 เครื่อง)', () => {
  const units = Array.from({ length: 45 }, (_, i) => ({ name: `${Math.floor(i / 4) + 1}-${(i % 4) + 1}`, Tin: 38 + (i % 10), band: 'green' }));
  const cond = { label: 'ลม 4.0 m/s ปะทะด้านหน้า', head: 'Wind velocity 4.0 m/s', shots: {}, units };
  const opt = k => ({ title: `OPTION ${k}`, sheetName: `Option ${k}`, lines: ['- Daikin model: VRV A'], model: {}, notes: 'แนะนำติดตั้ง Hood', conds: [cond, { ...cond, label: 'ลม 0.0 m/s (ไม่มีลม)' }] });
  const job = { meta: { project: 'Test', date: '1/1/2026', criteria: [], remark: [] }, options: [opt(1), { ...opt(2), notRecommended: true }], perPage: 2, pageName: () => 'Option 1+2' };
  const a3 = buildFormReport(job, 'board');
  assert.equal(a3.sheets.length, 1);
  const a4 = buildFormReport(job, 'a4');
  assert.equal(a4.sheets.length, 3);   // ปก + 2 ทางเลือก
  assert.ok(a3.toBlob && a4.toBlob);
});

console.log(`report-rules: ผ่าน ${n} ข้อ`);
