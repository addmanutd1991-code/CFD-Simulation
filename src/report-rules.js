/*
 * report-rules.js — แนวปฏิบัติจากรายงาน CFD จริงของฝ่าย Technical Support (Siam Daikin)
 *   S Sriracha Condominium (rev.2) · Ocean view residences (rev.1) · Koala Public area (rev.3) · SK16 (REV.0)
 *   สรุปไว้ใน docs/cfd-report-practice.md
 *
 * 1. เกณฑ์อุณหภูมิลมกลับ (ลมด้านดูดของคอยล์ร้อน) ผูกกับอุณหภูมิภายนอก
 *      เขียว  ≤ ภายนอก + 5 °C  (Daikin แนะนำ — ที่ 35 °C = 40 °C, ที่ 40 °C = 45 °C)
 *      เหลือง ถึง 46 °C        (ทำงานได้ ประสิทธิภาพลดลง)
 *      แดง    > 46 °C          (ระบายความร้อนไม่ได้ — ปรับการวาง)
 * 2. ทิศลมในรายงานบอกเทียบกับหน้าอาคาร/ระแนง: "ปะทะด้านหน้า" "ปะทะด้านข้าง" หรือ "ไม่มีลม"
 * 3. Remark รายทางเลือก (กรอบแดงใต้ตาราง) ใช้ข้อความมาตรฐานชุดเดียวกันทุกงาน:
 *      ระแนง Free area < 70 % → แนะนำ > 70 % · มีเครื่องเกินเกณฑ์และยังไม่มี Hood → แนะนำติด Hood (ลด Short circuit)
 *      ติด Hood แล้วยังเกิน → จุดอับลม แนะนำย้ายตำแหน่ง · เครื่องเป่าหน้า → ใบปรับทิศทางลม + ติดให้ใกล้ระแนงที่สุด
 * 4. ทางเลือกที่แย่กว่าอย่างชัดเจนติดป้าย "*** ไม่แนะนำ" ต่อท้ายหัวข้อ
 *
 * โมดูลนี้ไม่แตะ DOM — ทดสอบได้ด้วย node (tools/report-rules-test.mjs)
 */

import { L } from './i18n.js';
import { getModel } from './models.js';

/** อุณหภูมิลมด้านดูดสูงกว่าภายนอกได้ไม่เกิน (°C) — เกณฑ์ที่ Daikin แนะนำ */
export const SUCTION_RISE = 5;
/** เกินค่านี้คอยล์ร้อนระบายความร้อนไม่ได้ (°C) */
export const SUCTION_LIMIT = 46;
/** Free area ของระแนงที่แนะนำ (%) */
export const LOUVER_RECOMMENDED = 70;

const half = v => Math.round(v * 2) / 2;

/** เกณฑ์สีจากอุณหภูมิภายนอก: เขียว ≤ ภายนอก + 5 · แดง > 46 (อย่างน้อยเขียว + 1) */
export function autoBands(ambient) {
  const green = half((Number(ambient) || 35) + SUCTION_RISE);
  return { green, red: Math.max(SUCTION_LIMIT, green + 1) };
}

/** ถ้าตั้งเกณฑ์ตามอุณหภูมิภายนอก (bands.auto) ให้คำนวณค่าใหม่ในที่ — คืน bands */
export function syncBands(sc) {
  if (sc?.bands?.auto) Object.assign(sc.bands, autoBands(sc.site.ambient));
  return sc.bands;
}

export function bandOf(t, b) { return t <= b.green ? 'green' : t <= b.red ? 'yellow' : 'red'; }

/* ───────── ทิศลมเทียบหน้าอาคาร ───────── */

const isLouver = w => w.type === 'wall' && w.louver > 0;

/**
 * เวกเตอร์หน้าอาคาร (แนวนอน, ชี้ออกจากกลุ่ม CDU ไปทางระแนง) — ถ่วงด้วยความยาวผนัง
 * ใช้ผนัง louver ก่อน ถ้าไม่มีใช้ผนังทุกแบบ · ไม่มีผนังหรือ CDU คืน null
 */
export function facadeNormal(sc) {
  const cdus = sc.objects.filter(o => o.type === 'cdu');
  let walls = sc.objects.filter(isLouver);
  if (!walls.length) walls = sc.objects.filter(o => o.type === 'wall');
  if (!cdus.length || !walls.length) return null;
  const cx = cdus.reduce((s, o) => s + o.x, 0) / cdus.length;
  const cz = cdus.reduce((s, o) => s + o.z, 0) / cdus.length;
  let nx = 0, nz = 0;
  for (const w of walls) {
    const dx = w.x2 - w.x1, dz = w.z2 - w.z1, len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    let px = -dz / len, pz = dx / len;                       // ตั้งฉากกับแนวผนัง
    const mx = (w.x1 + w.x2) / 2 - cx, mz = (w.z1 + w.z2) / 2 - cz;
    if (px * mx + pz * mz < 0) { px = -px; pz = -pz; }        // ให้ชี้จาก CDU ออกไปทางผนัง
    nx += px * len; nz += pz * len;
  }
  const n = Math.hypot(nx, nz);
  return n > 1e-6 ? [nx / n, nz / n] : null;
}

/**
 * ลมปะทะด้านไหนของอาคาร: 'front' | 'side' | 'back' — null เมื่อไม่มีลมหรือหาหน้าอาคารไม่ได้
 * windDir = องศา "พัดมาจาก" (0 = จากทิศเหนือ −z) ตาม solver.js
 */
export function windFacing(sc, windDir, windSpeed = sc.site.windSpeed) {
  if (!(windSpeed > 0) || windDir < 0) return null;
  const n = facadeNormal(sc);
  if (!n) return null;
  const r = windDir * Math.PI / 180;
  const from = [Math.sin(r), -Math.cos(r)];                  // ทิศที่ลมพัดมา (ชี้ออกไปหาต้นลม)
  const c = from[0] * n[0] + from[1] * n[1];
  return c > Math.SQRT1_2 - 1e-9 ? 'front' : c < -Math.SQRT1_2 + 1e-9 ? 'back' : 'side';
}

export const FACING_TEXT = () => ({
  front: L('ปะทะด้านหน้า', 'hitting the front'),
  side: L('ปะทะด้านข้าง', 'hitting the side'),
  back: L('ปะทะด้านหลัง', 'hitting the back'),
});

/* ───────── Remark รายทางเลือก ───────── */

const names = (us, max = 6) => us.length > max ? `${us.slice(0, max).map(u => u.name).join(', ')} … (${us.length})` : us.map(u => u.name).join(', ');

/**
 * ข้อความ Remark/ข้อแนะนำของทางเลือกหนึ่ง (ตามสำนวนรายงานจริง)
 *   sc    = แบบของทางเลือก
 *   conds = [[{ name, Tin, TinMax? }]] — ผลรายเครื่องของทุกสภาพลมในทางเลือกนี้
 *   b     = { green, red }
 * คืน { lines: [ข้อความ], worst, red, yellow } — worst = T ลมกลับสูงสุด, red/yellow = จำนวนเครื่อง (นับเครื่องที่แย่สุดในทุกสภาพลม)
 */
export function optionAdvice(sc, conds, b) {
  const worstBy = new Map();
  for (const us of conds) for (const u of us || []) {
    const t = u.Tin;
    if (!Number.isFinite(t)) continue;
    if (!worstBy.has(u.name) || t > worstBy.get(u.name).Tin) worstBy.set(u.name, { name: u.name, Tin: t });
  }
  const all = [...worstBy.values()];
  const red = all.filter(u => bandOf(u.Tin, b) === 'red');
  const yellow = all.filter(u => bandOf(u.Tin, b) === 'yellow');
  const worst = all.length ? Math.max(...all.map(u => u.Tin)) : NaN;
  const cdus = sc.objects.filter(o => o.type === 'cdu');
  const front = cdus.filter(o => getModel(o.model).discharge === 'front');
  const top = cdus.filter(o => getModel(o.model).discharge !== 'front');
  const noHood = top.filter(o => !(o.duct > 0));
  const noDeflect = front.filter(o => !(o.duct > 0) && (!o.deflect || o.deflect === 'none'));
  const lowLv = [...new Set(sc.objects.filter(o => isLouver(o) && o.louver < LOUVER_RECOMMENDED).map(o => o.louver))].sort((x, y) => x - y);
  const lines = [];
  const bad = red.length > 0, warn = yellow.length > 0;

  if (lowLv.length && (bad || warn)) lines.push(L(
    `แนะนำให้ใช้ระแนงที่มี Free area มากกว่า ${LOUVER_RECOMMENDED}% (ตอนนี้ ${lowLv.map(v => `${v}%`).join(', ')})`,
    `Use a louver with more than ${LOUVER_RECOMMENDED}% free area (now ${lowLv.map(v => `${v}%`).join(', ')})`));
  else if (lowLv.length) lines.push(L(
    `ระแนง Free area ${lowLv.map(v => `${v}%`).join(', ')} ต่ำกว่าที่แนะนำ (มากกว่า ${LOUVER_RECOMMENDED}%) — ผลยังอยู่ในเกณฑ์ แต่ถ้าเพิ่มได้จะลดความเสี่ยง`,
    `Louver free area ${lowLv.map(v => `${v}%`).join(', ')} is below the recommended ${LOUVER_RECOMMENDED}% — results are within criteria, but more open area lowers the risk`));

  if (bad) {
    lines.push(L(
      `CDU ${names(red)} อุณหภูมิลมกลับเกิน ${b.red} °C (สูงสุด ${worst.toFixed(1)} °C) — คอยล์ร้อนระบายความร้อนไม่ได้`,
      `CDU ${names(red)}: return air above ${b.red} °C (max ${worst.toFixed(1)} °C) — the condensing units cannot reject heat`));
    if (noHood.length) lines.push(L(
      `แนะนำติดตั้ง Hood ที่ CDU ${noHood.length === top.length ? 'ทุกเครื่อง' : names(noHood)} เพื่อลดปริมาณความร้อนสะสมและลดความเสี่ยงที่คอยล์ร้อนจะเกิดการ Short circuit`,
      `Fit a hood on ${noHood.length === top.length ? 'every CDU' : `CDU ${names(noHood)}`} to reduce heat build-up and the risk of short-circuiting`));
    if (noDeflect.length) lines.push(L(
      'ติดตั้งใบปรับทิศทางลมที่ CDU ทุกเครื่อง และติดตั้ง CDU ให้ใกล้ระแนงมากที่สุด',
      'Fit discharge deflectors on every CDU and place the CDUs as close to the louver as possible'));
    if (!noHood.length && !noDeflect.length) lines.push(L(
      'เนื่องจากตำแหน่งพื้นที่ติดตั้งคอยล์ร้อนอยู่ในจุดอับลม ซึ่งมีความเสี่ยงที่คอยล์ร้อนจะระบายความร้อนไม่ได้ แนะนำให้ย้ายตำแหน่งที่วางคอยล์ร้อน',
      'The CDU area is in a dead-air zone with a risk that the units cannot reject heat — relocating the CDUs is recommended'));
  } else if (warn) {
    lines.push(L(
      `CDU ${names(yellow)} อุณหภูมิลมกลับ ${b.green}–${b.red} °C (สูงสุด ${worst.toFixed(1)} °C) — ทำงานได้ แต่ประสิทธิภาพลดลง`,
      `CDU ${names(yellow)}: return air ${b.green}–${b.red} °C (max ${worst.toFixed(1)} °C) — they operate, with reduced efficiency`));
    if (noHood.length) lines.push(L(
      'แนะนำติดตั้ง Hood ที่ CDU เพื่อลดปริมาณความร้อนสะสมและลดความเสี่ยงที่คอยล์ร้อนจะเกิดการ Short circuit',
      'A hood on the CDUs is recommended to reduce heat build-up and the risk of short-circuiting'));
    if (noDeflect.length) lines.push(L(
      'แนะนำติดตั้งใบปรับทิศทางลมที่ CDU และติดตั้ง CDU ให้ใกล้ระแนงมากที่สุด',
      'Discharge deflectors and placing the CDUs close to the louver are recommended'));
  } else if (all.length) {
    lines.push(L(
      `ทุกเครื่องอุณหภูมิลมกลับไม่เกิน ${b.green} °C (สูงสุด ${worst.toFixed(1)} °C) — คอยล์ร้อนระบายความร้อนได้ตามเกณฑ์ที่ Daikin แนะนำ`,
      `All units return air ≤ ${b.green} °C (max ${worst.toFixed(1)} °C) — heat rejection meets Daikin's recommended criterion`));
  }
  return { lines, worst, red: red.length, yellow: yellow.length };
}

/**
 * ติดป้าย "ไม่แนะนำ" ให้ทางเลือกที่แย่กว่าอย่างชัดเจน (ตามรายงาน Ocean view: Option 1 CDU ไม่มี Hood *** ไม่แนะนำ)
 *   advs = [{ worst, red }] — คืน [true/false] ตามลำดับ
 *   ไม่แนะนำเมื่อ: มีเครื่องเกินเกณฑ์แดงแต่มีทางเลือกอื่นไม่มีเลย หรือทุกทางเลือกเกินแดงแต่ T สูงสุดแย่กว่าทางเลือกที่ดีที่สุด ≥ 1 °C
 */
export function notRecommended(advs) {
  if (advs.length < 2) return advs.map(() => false);
  const clean = advs.some(a => a.red === 0);
  const best = Math.min(...advs.map(a => a.worst));
  return advs.map(a => a.red > 0 && (clean || a.worst - best >= 1));
}
