/*
 * scene.js — ข้อมูลแบบจำลองห้อง (โหมด Indoor) แยกจากโหมด Outdoor ทั้งหมด
 *
 * พิกัด (เมตร): ห้องกว้าง x ∈ [0, W], ลึก z ∈ [0, D], สูง y ∈ [0, H] — มุมห้อง (0,0,0) อยู่ซ้ายบนของแปลน
 * วัตถุ
 *   unit    {kind, model, x, z, rot, elev, angle, fan, cmm, kw, shr, setpoint, filter, on, oa, diffusers[], ret}
 *           — x, z = กึ่งกลางตัวเครื่อง (duct: ไม่มีตัวเครื่องในห้อง ใช้ diffusers/ret บนฝ้า)
 *           — rot 0/90/180/270: ด้านหน้าเครื่องหันไป +z เมื่อ rot = 0
 *           — fan = ระดับพัดลม 'H'|'HM'|'M'|'ML'|'L' (อัตราลมตามรุ่น) · angle = มุมลมจ่ายต่ำกว่าแนวนอน (ค่าเริ่มต้นตามซีรีส์)
 *           — cmm/kw/shr = null ใช้ค่าตามรุ่น (shr รุ่นจริง = SHC/TC ที่ 27/19 °C) · filter = % ประสิทธิภาพกรอง PM2.5
 *           — oa = Fresh air ที่เครื่อง duct ดึงจากภายนอก (m³/h) ลมกลับจากห้องจึงน้อยกว่าลมจ่ายเท่ากับ oa
 *   person  {x, z, posture 'sit'|'stand', activity}
 *   source  {x, z, y, w, d, h, heat W, pm mg/h, co2 L/h, solid}
 *   block   {x, z, y, w, d, h}            — เฟอร์นิเจอร์ / ฉากกั้น (ทึบ)
 *   opening {face, pos, y, w, h, kind 'supply'|'exhaust'|'open', flow m³/h, filter %}
 *           — face 'xmin'|'xmax'|'zmin'|'zmax' (ผนัง) หรือ 'ymax' (ฝ้า: pos = x, y = z, h = ความลึก)
 *           — supply = พัดลมเติมอากาศ, exhaust = พัดลมดูดอากาศทิ้ง, open = ช่องเปิด/ช่องใต้ประตู (ความดันบรรยากาศ)
 */

import { L } from '../i18n.js';
import { KIND_INFO, defaultModel, getModel, angleRange, fanSteps, seriesOf, outletArea, capacityAt, ACTIVITY, RHO, CP } from './catalog.js';

export const FACES = ['zmin', 'xmax', 'zmax', 'xmin', 'ymax'];
export const faceLabel = (f) => ({
  zmin: L('ผนังทิศเหนือ (บน)', 'North wall (top)'), zmax: L('ผนังทิศใต้ (ล่าง)', 'South wall (bottom)'),
  xmin: L('ผนังทิศตะวันตก (ซ้าย)', 'West wall (left)'), xmax: L('ผนังทิศตะวันออก (ขวา)', 'East wall (right)'),
  ymax: L('ฝ้าเพดาน', 'Ceiling'),
}[f]);

export function newProject() {
  return {
    mode: 'indoor', version: 1,
    name: L('ห้องใหม่', 'New room'),
    room: { w: 6, d: 5, h: 2.7 },
    // envelope = ความร้อนผ่านผนัง/หลังคา/กระจก (W) กระจายบนผิวผนังและฝ้า · lights = ไฟแสงสว่าง (W) ที่ฝ้า
    loads: { envelope: 600, lights: 300 },
    site: { tOut: 35, co2Out: 420, pmOut: 50 },
    init: { t: 26, co2: 420, pm: 25 },   // t ใช้เฉพาะห้องที่ไม่มีเครื่องปรับอากาศ (มีเครื่อง: เริ่มที่ setpoint)
    pmDecay: 0.2,       // 1/h — การตกสะสมของฝุ่นบนพื้นผิว
    limits: { co2: 1000, pm25: 37.5, vDraft: 0.25, tLow: 23, tHigh: 26 },
    sim: { cell: 0, tFlow: 600, tOcc: 60, steady: true, zoneLow: 0.1, zoneHigh: 1.8 },
    objects: [],
  };
}

export const nextId = (p) => p.objects.reduce((m, o) => Math.max(m, +o.id || 0), 0) + 1;

const PREFIX = { unit: 'AC-', person: 'P-', source: 'S-', block: 'B-', opening: 'O-' };
export function nextName(p, type) {
  const pre = PREFIX[type] || 'X-';
  const names = new Set(p.objects.map(o => o.name));
  let n = 1;
  while (names.has(pre + n)) n++;
  return pre + n;
}

/** สร้างวัตถุพร้อมค่าตั้งต้น (ตำแหน่งเริ่มต้นกลางห้อง) */
export function makeObject(p, type, input = {}) {
  const { w, d, h } = p.room;
  const base = { id: nextId(p), name: nextName(p, type), type };
  let o;
  if (type === 'unit') {
    const kind = input.kind || 'wall';
    const m = defaultModel(kind);
    o = {
      ...base, kind, model: m.id, x: w / 2, z: kind === 'wall' ? m.body[2] / 2000 : d / 2, rot: 0,
      elev: KIND_INFO.wall.elev, angle: angleRange(m).def, fan: 'H', cmm: null, kw: null, shr: null,
      setpoint: 25, filter: 30, on: true, oa: 0, diffusers: [], ret: null,
    };
    if (kind === 'ceiling') o.z = m.body[2] / 2000;
    if (kind === 'duct') {
      o.diffusers = [{ x: w * 0.3, z: d / 2, w: 0.6, d: 0.6 }, { x: w * 0.7, z: d / 2, w: 0.6, d: 0.6 }];
      o.ret = { x: w / 2, z: d * 0.15, w: 0.6, d: 0.6 };
      o.filter = 50;
    }
  } else if (type === 'person') {
    o = { ...base, x: w / 2, z: d / 2, posture: 'sit', activity: 'office' };
  } else if (type === 'source') {
    o = { ...base, x: w / 2, z: d / 2, y: 0.75, w: 0.4, d: 0.4, h: 0.3, heat: 150, pm: 0, co2: 0, solid: true };
  } else if (type === 'block') {
    o = { ...base, x: w / 2, z: d / 2, y: 0, w: 1.6, d: 0.8, h: 0.75 };
  } else if (type === 'opening') {
    o = { ...base, face: 'zmax', pos: w / 2, y: 0.02, w: 0.8, h: 0.02, kind: 'open', flow: 0, filter: 0 };
  } else throw new Error('unknown type ' + type);
  return normalizeObject({ ...o, ...input, id: input.id ?? base.id, name: input.name ?? base.name, type });
}

const num = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);

export function normalizeObject(o) {
  if (o.type === 'unit') {
    if (!KIND_INFO[o.kind]) o.kind = 'wall';
    if (!getModel(o.model) || getModel(o.model).kind !== o.kind) o.model = defaultModel(o.kind).id;
    o.rot = ((Math.round(num(o.rot, 0) / 90) * 90) % 360 + 360) % 360;
    const m = getModel(o.model);
    o.angle = Math.max(0, Math.min(80, num(o.angle, angleRange(m).def)));
    if (!fanSteps(m).includes(o.fan)) o.fan = 'H';
    o.shr = o.shr == null || o.shr === '' ? null : Math.max(0.5, Math.min(1, +o.shr));
    o.setpoint = num(o.setpoint, 25);
    o.filter = Math.max(0, Math.min(99.97, num(o.filter, 30)));
    o.oa = Math.max(0, num(o.oa, 0));
    o.cmm = o.cmm == null || o.cmm === '' ? null : Math.max(0.5, +o.cmm);
    o.kw = o.kw == null || o.kw === '' ? null : Math.max(0, +o.kw);
    o.on = o.on !== false;
    if (o.kind === 'duct') {
      o.diffusers = (o.diffusers || []).map(q => ({ x: num(q.x, 1), z: num(q.z, 1), w: Math.max(0.1, num(q.w, 0.6)), d: Math.max(0.1, num(q.d, 0.6)) }));
      if (!o.ret) o.ret = { x: 1, z: 1, w: 0.6, d: 0.6 };
    }
  }
  return o;
}

/**
 * ข้อมูลรุ่นที่ใช้คำนวณจริง (ค่าแก้ไขรายเครื่องแทนค่าตามรุ่น)
 *   tOut = อุณหภูมิภายนอก (°C) — รุ่นที่มีตาราง Capacity ตามอุณหภูมิภายนอก (capO) ใช้ค่านี้ ไม่ส่งมา = ตารางที่ 35 °C
 */
export function unitSpec(o, tOut) {
  const m = getModel(o.model) || defaultModel(o.kind);
  const fi = Math.max(0, fanSteps(m).indexOf(o.fan));
  const cmm = o.cmm ?? m.fan?.[fi] ?? m.cmm, kw = o.kw ?? m.kw;
  const shr = o.shr ?? m.shr ?? 0.75;
  const aOut = outletArea(m);
  // ความเย็นสัมผัส: ถ้าไม่ได้แก้ kW/SHR เอง และรุ่นมีตาราง Capacity → ใช้ SHC ที่อุณหภูมิลมเข้า ≈ setpoint (ลมกลับ)
  // ปรับตามสัดส่วนอัตราลมที่ระดับพัดลมที่เลือกเทียบกับ H (ตาราง Capacity เป็นค่าที่พัดลม H)
  const capT = o.kw == null && o.shr == null ? capacityAt(m, o.setpoint ?? 27, tOut) : null;
  const fanRatio = m.fan?.[0] ? Math.min(1, cmm / m.fan[0]) : 1;
  const sens = capT ? capT.shc * 1000 * Math.pow(fanRatio, 0.5) : kw * 1000 * shr;
  return {
    model: m, series: seriesOf(m), cmm, q: cmm / 60, kw, shr, sens, capAt: capT, setpoint: o.setpoint ?? 27, body: m.body.map(v => v / 1000),
    tOut: capT?.tOut ?? null, pi: capT?.pi != null ? capT.pi * 1000 : null,   // กำลังไฟฟ้าระบบ (W) จากตาราง Capacity
    aOut, vOut: aOut ? cmm / 60 / aOut : null,   // ความเร็วลมที่หน้าช่องจ่าย (ประมาณ, m/s)
  };
}

/**
 * ตำแหน่งตัวเครื่อง (กล่องทึบ) ในห้อง [x0, x1, y0, y1, z0, z1] — duct/cassette ไม่มีตัวเครื่องในห้อง
 * (cassette: หน้ากากเรียบกับฝ้า)
 */
export function unitBox(o, room) {
  const { body } = unitSpec(o);
  const [bw, bh, bd] = body;
  const along = o.rot % 180 === 0;
  const sx = along ? bw : bd, sz = along ? bd : bw;
  if (o.kind === 'wall') return [o.x - sx / 2, o.x + sx / 2, o.elev, o.elev + bh, o.z - sz / 2, o.z + sz / 2];
  if (o.kind === 'ceiling') return [o.x - sx / 2, o.x + sx / 2, room.h - bh, room.h, o.z - sz / 2, o.z + sz / 2];
  return null;
}

/** ทิศหน้าเครื่องเป็นเวกเตอร์ในระนาบ (x, z) */
export function frontDir(rot) {
  return [[0, 1], [1, 0], [0, -1], [-1, 0]][(rot / 90) % 4];
}

/** ขนาดคนตามท่าทาง [กว้าง, ลึก, สูง] (ม.) */
export const personBox = (o) => (o.posture === 'stand' ? [0.45, 0.3, 1.7] : [0.45, 0.45, 1.25]);

/** ตรวจความถูกต้องก่อนคำนวณ — คืนรายการข้อความ (errors = คำนวณไม่ได้, warns = ควรตรวจ) */
export function validate(p) {
  const errors = [], warns = [];
  const units = p.objects.filter(o => o.type === 'unit');
  const ops = p.objects.filter(o => o.type === 'opening');
  if (!units.length) warns.push(L('ยังไม่มีเครื่องปรับอากาศในห้อง', 'There is no indoor unit in the room'));
  const oaIn = ops.filter(o => o.kind === 'supply').reduce((s, o) => s + o.flow, 0)
    + units.filter(u => u.on && u.kind === 'duct').reduce((s, u) => s + u.oa, 0);
  const oaOut = ops.filter(o => o.kind === 'exhaust').reduce((s, o) => s + o.flow, 0);
  const hasOpen = ops.some(o => o.kind === 'open');
  if (!hasOpen && Math.abs(oaIn - oaOut) > 1)
    errors.push(L(`ลมเข้า (${oaIn.toFixed(0)} m³/h) ไม่เท่ากับลมออก (${oaOut.toFixed(0)} m³/h) และห้องไม่มีช่องเปิด — เพิ่มช่องเปิด (ประตู/ช่องระบาย) หรือปรับให้เท่ากัน`,
      `Air in (${oaIn.toFixed(0)} m³/h) ≠ air out (${oaOut.toFixed(0)} m³/h) and the room has no opening — add a relief opening (door gap / grille) or balance the flows`));
  if (oaIn < 1 && !hasOpen && p.objects.some(o => o.type === 'person'))
    warns.push(L('ไม่มีอากาศบริสุทธิ์เข้าห้อง — CO2 จากคนจะสะสมเพิ่มขึ้นเรื่อย ๆ (ผลขึ้นกับระยะเวลาใช้งาน)', 'No outdoor air enters the room — CO2 from occupants keeps rising (result depends on occupancy time)'));
  const { w, d, h } = p.room;
  for (const o of p.objects) {
    if (o.type === 'unit' && o.kind === 'duct') {
      if (!o.diffusers.length) errors.push(L(`${o.name}: ยังไม่มีหัวจ่ายลม`, `${o.name}: no supply diffuser`));
      if (o.oa > unitSpec(o).q * 3600 * 0.9) errors.push(L(`${o.name}: Fresh air มากกว่าลมจ่ายของเครื่อง`, `${o.name}: fresh air exceeds the unit airflow`));
    }
    const inside = (x, z) => x >= -1e-6 && x <= w + 1e-6 && z >= -1e-6 && z <= d + 1e-6;
    if ('x' in o && !inside(o.x, o.z)) warns.push(L(`${o.name} อยู่นอกห้อง`, `${o.name} is outside the room`));
    if (o.type === 'unit' && o.kind === 'wall' && o.elev + unitSpec(o).body[1] > h + 1e-6)
      errors.push(L(`${o.name}: ตัวเครื่องสูงเกินฝ้า`, `${o.name}: unit is above the ceiling`));
    if (o.type === 'unit') warns.push(...unitChecks(o, p.room, p.site.tOut));
  }
  if (units.some(u => u.on)) {
    const z = sizing(p);
    if (z.ratio < 1) warns.push(L(`Sizing: ความเย็นสัมผัสของเครื่อง ${(z.cap / 1000).toFixed(2)} kW น้อยกว่าภาระโดยประมาณ ${(z.load / 1000).toFixed(2)} kW — ห้องอาจไม่ถึง setpoint`,
      `Sizing: installed sensible capacity ${(z.cap / 1000).toFixed(2)} kW is below the estimated load ${(z.load / 1000).toFixed(2)} kW — the room may not reach the setpoint`));
  }
  return { errors, warns };
}

/**
 * Sizing — ประมาณภาระความร้อนสัมผัสของห้อง (W) เทียบกับความเย็นสัมผัสของเครื่องที่ติดตั้ง
 *   ภาระ = ผนัง/หลังคา/กระจก + ไฟ + คน (ตามกิจกรรม) + แหล่งความร้อน + อากาศภายนอก (ช่องเติมอากาศ/Fresh air ของ duct)
 *   ความเย็นสัมผัสของเครื่อง = SHC ที่ setpoint จากตาราง Capacity (หรือ kW × SHR) ที่ระดับพัดลมที่เลือก
 *   แนะนำ: รุ่นเล็กสุดในซีรีส์เดียวกันที่ SHC ≥ ภาระที่แบ่งให้เครื่องนั้น × (1 + เผื่อ 10 %)
 */
export function sizing(p) {
  const units = p.objects.filter(o => o.type === 'unit' && o.on);
  const people = p.objects.filter(o => o.type === 'person');
  const srcs = p.objects.filter(o => o.type === 'source');
  const sp0 = units.length ? units.reduce((a, u) => a + u.setpoint, 0) / units.length : p.init.t;
  const dT = Math.max(0, p.site.tOut - sp0);
  const oaFlow = p.objects.filter(o => o.type === 'opening' && o.kind === 'supply').reduce((a, o) => a + o.flow, 0)
    + units.filter(u => u.kind === 'duct').reduce((a, u) => a + u.oa, 0);
  const parts = {
    envelope: p.loads.envelope, lights: p.loads.lights,
    people: people.reduce((a, o) => a + (ACTIVITY[o.activity]?.heat ?? 75), 0),
    sources: srcs.reduce((a, o) => a + (o.heat || 0), 0),
    oa: RHO * CP * oaFlow / 3600 * dT,
  };
  const load = Object.values(parts).reduce((a, b) => a + b, 0);
  const cap = units.reduce((a, u) => a + unitSpec(u, p.site.tOut).sens, 0);
  const tc = units.reduce((a, u) => { const s = unitSpec(u, p.site.tOut); return a + (s.capAt ? s.capAt.tc * 1000 : s.kw * 1000); }, 0);
  const area = p.room.w * p.room.d;
  return { parts, load, cap, tc, ratio: load > 0 ? cap / load : Infinity, area, wPerM2: load / area, btuPerM2: load * 3.412 / area, setpoint: sp0, oaFlow };
}

/** รุ่นเล็กสุดในซีรีส์เดียวกันที่รับภาระสัมผัส need (W) ได้ — null ถ้าไม่มี */
export function suggestModel(o, need, models, tOut) {
  const m = getModel(o.model);
  if (!m || m.generic) return null;
  const list = models.filter(x => x.series === m.series).sort((a, b) => a.kw - b.kw);
  return list.find(x => (capacityAt(x, o.setpoint, tOut)?.shc ?? x.kw * (x.shr ?? 0.75)) * 1000 >= need) || null;
}

/** ตรวจเงื่อนไขติดตั้งตามเอกสารผู้ผลิต (ความสูงฝ้า ระดับติดตั้ง ระยะว่าง ช่วงมุมลม ช่วงใช้งาน) — คืนรายการคำเตือน */
export function unitChecks(o, room, tOut) {
  const out = [];
  const sp = unitSpec(o, tOut), m = sp.model, se = sp.series;
  if (!se) return out;
  const big = !!se.bigRe?.test(m.id);
  const cMax = big ? se.ceilMaxL : se.ceilMax, cStd = big ? se.ceilStdL : se.ceilStd;
  if (cMax && room.h > cMax + 1e-6)
    out.push(L(`${o.name}: ฝ้าสูง ${room.h} ม. เกินที่ ${m.id} ติดตั้งได้ (≤ ${cMax} ม.)`, `${o.name}: ceiling ${room.h} m exceeds the ${m.id} limit (≤ ${cMax} m)`));
  else if (cStd && room.h > cStd + 1e-6)
    out.push(L(`${o.name}: ฝ้าสูงเกิน ${cStd} ม. — ต้องตั้ง High ceiling ที่รีโมท (อัตราลมจริงสูงกว่าค่ามาตรฐานที่ใช้คำนวณ)`, `${o.name}: ceiling above ${cStd} m — set High ceiling at the remote controller (real airflow is higher than the rated value used)`));
  const yLow = o.kind === 'wall' ? o.elev : o.kind === 'ceiling' ? room.h - sp.body[1] : null;
  if (se.minH && yLow != null && yLow < se.minH - 1e-6)
    out.push(L(`${o.name}: ใต้เครื่องสูงจากพื้น ${yLow.toFixed(2)} ม. ต่ำกว่าที่ผู้ผลิตกำหนด (≥ ${se.minH} ม.)`, `${o.name}: unit bottom ${yLow.toFixed(2)} m above the floor, below the manufacturer minimum (≥ ${se.minH} m)`));
  // ระยะว่างของเครื่องติดผนัง: ใต้ฝ้า (top) และด้านข้าง (side) ตามแบบ Required space
  if (o.kind === 'wall' && se.clear) {
    const b = unitBox(o, room);
    const gapTop = room.h - b[3];
    if (se.clear.top && gapTop < se.clear.top / 1000 - 1e-6)
      out.push(L(`${o.name}: ห่างฝ้า ${(gapTop * 1000).toFixed(0)} มม. น้อยกว่าที่ผู้ผลิตกำหนด (≥ ${se.clear.top} มม.) — ลมกลับด้านบนไม่พอ`, `${o.name}: ${(gapTop * 1000).toFixed(0)} mm below the ceiling, less than the manufacturer minimum (≥ ${se.clear.top} mm) — top return starved`));
    const along = o.rot % 180 === 0;
    const gapSide = along ? Math.min(b[0], room.w - b[1]) : Math.min(b[4], room.d - b[5]);
    if (se.clear.side && gapSide < se.clear.side / 1000 - 1e-6)
      out.push(L(`${o.name}: ห่างผนังด้านข้าง ${(gapSide * 1000).toFixed(0)} มม. น้อยกว่าที่ผู้ผลิตกำหนด (≥ ${se.clear.side} มม.)`, `${o.name}: ${(gapSide * 1000).toFixed(0)} mm from the side wall, less than the manufacturer minimum (≥ ${se.clear.side} mm)`));
  }
  // ช่วงใช้งาน (Operation limit) ของ Split type: ภายนอก 19.4–46 °CDB
  if (m.capO && Number.isFinite(tOut) && (tOut < 19.4 || tOut > 46))
    out.push(L(`${o.name}: อุณหภูมิภายนอก ${tOut} °C อยู่นอกช่วงใช้งานของ ${m.id} (19.4–46 °CDB)`, `${o.name}: outdoor ${tOut} °C is outside the ${m.id} operation limit (19.4–46 °CDB)`));
  const a = angleRange(m);
  if (o.kind !== 'duct' && (o.angle < a.min - 1e-6 || o.angle > a.max + 1e-6))
    out.push(L(`${o.name}: มุมลมจ่าย ${o.angle}° อยู่นอกช่วงของ ${se.title} (${a.min}°–${a.max}°)`, `${o.name}: discharge angle ${o.angle}° is outside the ${se.title} range (${a.min}°–${a.max}°)`));
  return out;
}

/** ตัวอย่างสำเร็จรูป */
export const PRESETS = [
  {
    get name() { return L('ห้องประชุม 8 คน — Cassette + Fresh air', 'Meeting room, 8 people — cassette + fresh air'); },
    build() {
      const p = newProject();
      p.name = L('ห้องประชุม 8 คน', 'Meeting room (8 people)');
      p.room = { w: 7, d: 5, h: 2.7 };
      p.loads = { envelope: 900, lights: 350 };
      const add = (t, i) => p.objects.push(makeObject(p, t, i));
      add('unit', { kind: 'cassette', model: 'FXFQ63AVM', x: 3.5, z: 2.5 });
      add('block', { name: L('โต๊ะประชุม', 'Table'), x: 3.5, z: 2.5, w: 3.6, d: 1.4, h: 0.75 });
      for (let i = 0; i < 4; i++) {
        add('person', { x: 2.15 + i * 0.9, z: 1.45, posture: 'sit', activity: 'seated' });
        add('person', { x: 2.15 + i * 0.9, z: 3.55, posture: 'sit', activity: 'seated' });
      }
      add('source', { name: L('ทีวี/จอ', 'Display'), x: 6.85, z: 2.5, y: 1.0, w: 0.1, d: 1.4, h: 0.8, heat: 200 });
      add('opening', { name: L('Fresh air', 'Fresh air'), face: 'ymax', pos: 1.0, y: 1.0, w: 0.3, h: 0.3, kind: 'supply', flow: 150, filter: 60 });
      add('opening', { name: L('ใต้ประตู', 'Door gap'), face: 'zmax', pos: 0.8, y: 0.01, w: 0.9, h: 0.02, kind: 'open' });
      return p;
    },
  },
  {
    get name() { return L('ห้องนอน — Wall type ไม่มี Fresh air', 'Bedroom — wall type, no fresh air'); },
    build() {
      const p = newProject();
      p.name = L('ห้องนอน', 'Bedroom');
      p.room = { w: 4, d: 4, h: 2.6 };
      p.loads = { envelope: 450, lights: 60 };
      p.sim.steady = false; p.sim.tOcc = 480;
      const add = (t, i) => p.objects.push(makeObject(p, t, i));
      add('unit', { kind: 'wall', model: 'FXAQ32BVM', x: 2, z: 0.13, elev: 2.05 });
      add('block', { name: L('เตียง', 'Bed'), x: 2, z: 2.9, w: 1.6, d: 2.0, h: 0.45 });
      add('person', { x: 1.6, z: 2.6, posture: 'sit', activity: 'seated' });
      add('person', { x: 2.4, z: 2.6, posture: 'sit', activity: 'seated' });
      add('opening', { name: L('ใต้ประตู', 'Door gap'), face: 'xmax', pos: 3.4, y: 0.01, w: 0.8, h: 0.02, kind: 'open' });
      return p;
    },
  },
  {
    get name() { return L('สำนักงาน — Duct type + Fresh air', 'Office — duct type + fresh air'); },
    build() {
      const p = newProject();
      p.name = L('สำนักงาน', 'Office');
      p.room = { w: 10, d: 7, h: 2.8 };
      p.loads = { envelope: 2200, lights: 900 };
      p.site.pmOut = 65;
      const add = (t, i) => p.objects.push(makeObject(p, t, i));
      add('unit', {
        kind: 'duct', model: 'FXVQ125NY1', x: 5, z: 3.5, oa: 400, filter: 80,
        diffusers: [{ x: 2.5, z: 2, w: 0.6, d: 0.6 }, { x: 7.5, z: 2, w: 0.6, d: 0.6 }, { x: 2.5, z: 5, w: 0.6, d: 0.6 }, { x: 7.5, z: 5, w: 0.6, d: 0.6 }],
        ret: { x: 5, z: 3.5, w: 1.2, d: 0.6 },
      });
      for (let r = 0; r < 2; r++)
        for (let c = 0; c < 4; c++) {
          const x = 1.6 + c * 2.25, z = 1.8 + r * 3.4;
          add('block', { name: L('โต๊ะ', 'Desk') + `-${r * 4 + c + 1}`, x, z, w: 1.4, d: 0.7, h: 0.75 });
          add('person', { x, z: z + 0.65, posture: 'sit', activity: 'office' });
          add('source', { name: 'PC-' + (r * 4 + c + 1), x: x + 0.45, z: z - 0.1, y: 0.75, w: 0.2, d: 0.3, h: 0.4, heat: 120 });
        }
      add('source', { name: L('เครื่องพิมพ์', 'Printer'), x: 9.6, z: 0.5, y: 0, w: 0.6, d: 0.6, h: 1.0, heat: 250, pm: 0.5 });
      add('opening', { name: L('ดูดอากาศห้องน้ำ', 'Toilet exhaust'), face: 'xmax', pos: 6.5, y: 2.4, w: 0.3, h: 0.3, kind: 'exhaust', flow: 150 });
      add('opening', { name: L('ใต้ประตู', 'Door gap'), face: 'zmin', pos: 9, y: 0.01, w: 0.9, h: 0.02, kind: 'open' });
      return p;
    },
  },
  {
    get name() { return L('ร้านค้าเปิดประตูหน้าร้าน — Ceiling suspended', 'Shop with open front door — ceiling suspended'); },
    build() {
      const p = newProject();
      p.name = L('ร้านค้า', 'Shop');
      p.room = { w: 8, d: 6, h: 3.0 };
      p.loads = { envelope: 2500, lights: 700 };
      const add = (t, i) => p.objects.push(makeObject(p, t, i));
      add('unit', { kind: 'ceiling', model: 'FXHQ125AVMS', x: 2.5, z: 0.35 });
      add('unit', { kind: 'ceiling', model: 'FXHQ125AVMS', x: 5.5, z: 0.35 });
      add('block', { name: L('ชั้นวางของ', 'Shelf') + '-1', x: 2, z: 3.5, w: 0.5, d: 2.5, h: 1.8 });
      add('block', { name: L('ชั้นวางของ', 'Shelf') + '-2', x: 4, z: 3.5, w: 0.5, d: 2.5, h: 1.8 });
      add('block', { name: L('เคาน์เตอร์', 'Counter'), x: 6.8, z: 4.5, w: 1.6, d: 0.6, h: 1.0 });
      for (const [x, z] of [[3, 2], [5, 4.2], [6.8, 5.2], [1.2, 5.2], [3, 5.5]])
        add('person', { x, z, posture: 'stand', activity: 'standing' });
      add('opening', { name: L('ประตูหน้าร้าน', 'Shop door'), face: 'zmax', pos: 4, y: 1.05, w: 1.8, h: 2.1, kind: 'open' });
      return p;
    },
  },  {
    get name() { return L('ห้องทำงานผู้บริหาร — Single flow cassette (FXEQ)', 'Executive office — single flow cassette (FXEQ)'); },
    build() {
      const p = newProject();
      p.name = L('ห้องทำงานผู้บริหาร', 'Executive office');
      p.room = { w: 5, d: 4, h: 2.7 };
      p.loads = { envelope: 900, lights: 120 };
      const add = (t, i) => p.objects.push(makeObject(p, t, i));
      add('unit', { kind: 'cassette1', model: 'FXEQ40AV36', x: 2.5, z: 0.9, rot: 0 });
      add('block', { name: L('โต๊ะทำงาน', 'Desk'), x: 2.5, z: 2.8, w: 1.8, d: 0.8, h: 0.75 });
      add('person', { x: 2.5, z: 3.45, posture: 'sit', activity: 'office' });
      add('person', { x: 2.1, z: 2.0, posture: 'sit', activity: 'seated' });
      add('person', { x: 2.9, z: 2.0, posture: 'sit', activity: 'seated' });
      add('source', { name: 'PC', x: 3.0, z: 2.65, y: 0.75, w: 0.2, d: 0.3, h: 0.4, heat: 120 });
      add('opening', { name: L('Fresh air', 'Fresh air'), face: 'ymax', pos: 4.3, y: 3.4, w: 0.25, h: 0.25, kind: 'supply', flow: 60, filter: 60 });
      add('opening', { name: L('ใต้ประตู', 'Door gap'), face: 'xmax', pos: 0.8, y: 0.01, w: 0.9, h: 0.02, kind: 'open' });
      return p;
    },
  },  {
    get name() { return L('ห้องนอนคอนโด — Split type ติดผนัง (FTKC-Z)', 'Condo bedroom — split wall type (FTKC-Z)'); },
    build() {
      const p = newProject();
      p.name = L('ห้องนอนคอนโด', 'Condo bedroom');
      p.room = { w: 3.5, d: 4, h: 2.5 };
      p.loads = { envelope: 1500, lights: 60 };
      p.sim.steady = false; p.sim.tOcc = 480;
      const add = (t, i) => p.objects.push(makeObject(p, t, i));
      // เว้นใต้ฝ้า ≥ 30 มม. ตามแบบ Required space · ข้างเครื่อง ≥ 50 มม.
      add('unit', { kind: 'wall', model: 'FTKC12ZV2S', x: 1.75, z: 0.122, elev: 2.15, angle: 25, setpoint: 26 });
      add('block', { name: L('เตียง', 'Bed'), x: 1.75, z: 2.95, w: 1.6, d: 2.0, h: 0.45 });
      add('person', { x: 1.4, z: 2.7, posture: 'sit', activity: 'seated' });
      add('person', { x: 2.1, z: 2.7, posture: 'sit', activity: 'seated' });
      add('source', { name: L('ทีวี', 'TV'), x: 1.75, z: 0.1, y: 0.9, w: 1.0, d: 0.1, h: 0.6, heat: 90 });
      add('opening', { name: L('ใต้ประตู', 'Door gap'), face: 'xmax', pos: 3.4, y: 0.01, w: 0.8, h: 0.02, kind: 'open' });
      return p;
    },
  },
];

/** อ่านไฟล์โปรเจกต์ — ตรวจว่าเป็นไฟล์ Indoor ไม่ใช่ Outdoor */
export function parseProject(text) {
  const raw = JSON.parse(text);
  if (raw?.mode !== 'indoor') {
    throw new Error(L('ไฟล์นี้ไม่ใช่โปรเจกต์ Indoor (อาจเป็นไฟล์ของโหมด Outdoor — เปิดในโปรแกรม CDU Airflow CFD)',
      'This is not an Indoor project file (it may be an Outdoor project — open it in CDU Airflow CFD)'));
  }
  const p = newProject();
  for (const k of ['room', 'loads', 'site', 'init', 'limits', 'sim']) Object.assign(p[k], raw[k] || {});
  p.name = raw.name || p.name;
  p.pmDecay = num(raw.pmDecay, p.pmDecay);
  p.objects = (raw.objects || []).filter(o => PREFIX[o.type]).map(o => normalizeObject({ ...o }));
  return p;
}
