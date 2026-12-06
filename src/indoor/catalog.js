/*
 * catalog.js — คลังเครื่องปรับอากาศคอยล์เย็น (Indoor unit) สำหรับโหมด Indoor
 *
 * ประเภทเครื่อง 4 แบบ: wall (ติดผนัง) · cassette (ฝังฝ้า 4 ทิศ) · ceiling (แขวนใต้ฝ้า) · duct (ต่อท่อลม ซ่อนในฝ้า)
 *
 * ⚠ รุ่นในคลังตอนนี้เป็น "รุ่นทั่วไป (Generic)" ตามขนาด BTU ที่ใช้กันทั่วไป — ขนาดตัวเครื่องและอัตราลม
 *   เป็นค่าประมาณเพื่อเริ่มใช้งานได้ก่อน รายละเอียดรุ่นจริงจะเพิ่มทีหลังในตาราง MODELS ด้านล่าง
 *   (เพิ่มแถวใหม่ได้เลย ไม่ต้องแก้ส่วนอื่น: id ต้องไม่ซ้ำ, kind ตรงกับประเภท)
 *
 * หน่วย: kw = ความสามารถทำความเย็นรวม (kW), cmm = อัตราลมที่ความเร็วพัดลมสูง (m³/min),
 *        body = ขนาดตัวเครื่อง/หน้ากาก W × H × D (mm) — W ตามแนวหน้าเครื่อง, D ลึกจากผนัง/ด้านหลัง
 */

import { L } from '../i18n.js';

export const KINDS = ['wall', 'cassette', 'ceiling', 'duct'];

export const KIND_INFO = {
  wall: {
    get label() { return L('ติดผนัง (Wall type)', 'Wall type'); },
    short: 'W',
    get note() { return L('ลมกลับด้านบน · ลมจ่ายใต้หน้าเครื่อง ปรับมุมบานสวิงได้', 'Return on top · supply under the front, adjustable louver angle'); },
    angle: 35,   // องศาลมจ่ายต่ำกว่าแนวนอน
    elev: 2.1,   // ระดับใต้เครื่อง (ม.)
  },
  cassette: {
    get label() { return L('ฝังฝ้า 4 ทิศ (Cassette type)', 'Cassette type (4-way)'); },
    short: 'C',
    get note() { return L('ฝังในฝ้า · ลมกลับตรงกลาง · ลมจ่ายออก 4 ทิศ', 'Recessed in ceiling · centre return · 4-way supply'); },
    angle: 30,
  },
  ceiling: {
    get label() { return L('แขวนใต้ฝ้า (Ceiling suspended)', 'Ceiling suspended'); },
    short: 'S',
    get note() { return L('แขวนชิดฝ้า · ลมกลับใต้เครื่องด้านหลัง · ลมจ่ายหน้าเครื่อง', 'Hung under ceiling · return under the rear · supply from the front'); },
    angle: 15,
  },
  duct: {
    get label() { return L('ต่อท่อลม (Duct type)', 'Duct type (concealed)'); },
    short: 'D',
    get note() { return L('ตัวเครื่องซ่อนในฝ้า · วางหัวจ่ายลมและหน้ากากลมกลับบนฝ้าเอง · เติม Fresh air ได้', 'Unit hidden above ceiling · place supply diffusers and return grille · optional fresh air'); },
    angle: 30,
  },
};

const g = (kind, btu, kw, cmm, body) => ({
  id: `GEN-${KIND_INFO[kind].short}${Math.round(btu / 1000)}`,
  kind, btu, kw, cmm, body, generic: true,
  get name() { return L(`รุ่นทั่วไป ${btu.toLocaleString('en-US')} BTU/h`, `Generic ${btu.toLocaleString('en-US')} BTU/h`); },
});

/** คลังรุ่น — เพิ่มรุ่นจริงต่อท้ายได้ (generic: false) */
export const MODELS = [
  g('wall', 9000, 2.6, 9.0, [800, 290, 230]),
  g('wall', 12000, 3.5, 10.5, [800, 290, 230]),
  g('wall', 18000, 5.3, 15.0, [1000, 320, 250]),
  g('wall', 24000, 7.0, 18.0, [1100, 330, 260]),
  g('cassette', 18000, 5.3, 19.0, [950, 250, 950]),
  g('cassette', 24000, 7.0, 21.0, [950, 250, 950]),
  g('cassette', 36000, 10.6, 30.0, [950, 290, 950]),
  g('cassette', 48000, 14.1, 33.0, [950, 290, 950]),
  g('ceiling', 18000, 5.3, 16.0, [960, 235, 690]),
  g('ceiling', 24000, 7.0, 20.0, [1270, 235, 690]),
  g('ceiling', 36000, 10.6, 28.0, [1590, 235, 690]),
  g('ceiling', 48000, 14.1, 32.0, [1590, 235, 690]),
  g('duct', 18000, 5.3, 16.0, [1000, 250, 700]),
  g('duct', 24000, 7.0, 21.0, [1000, 250, 700]),
  g('duct', 36000, 10.6, 30.0, [1400, 250, 700]),
  g('duct', 48000, 14.1, 38.0, [1400, 250, 700]),
];

export const modelsOf = (kind) => MODELS.filter(m => m.kind === kind);
export const getModel = (id) => MODELS.find(m => m.id === id) || null;
export const defaultModel = (kind) => modelsOf(kind)[1] || modelsOf(kind)[0];

/** ค่าคงที่อากาศ */
export const RHO = 1.18;     // kg/m³ ที่ ~25 °C
export const CP = 1006;      // J/(kg·K)

/** อัตราการปล่อยจากคน ตามกิจกรรม (ASHRAE 55 / 62.1 โดยประมาณ) — W sensible, L/h CO2 */
export const ACTIVITY = {
  seated: { met: 1.0, heat: 70, co2: 16, get label() { return L('นั่งพัก / ประชุม', 'Seated, quiet'); } },
  office: { met: 1.2, heat: 75, co2: 19, get label() { return L('งานสำนักงาน', 'Office work'); } },
  standing: { met: 1.6, heat: 90, co2: 25, get label() { return L('ยืน / เดินเบา ๆ', 'Standing, light activity'); } },
  active: { met: 3.0, heat: 130, co2: 47, get label() { return L('ออกกำลังกาย', 'Exercise'); } },
};

/** เกณฑ์ประเมินผล (ค่าเริ่มต้น — แก้ได้ในหน้า ตั้งค่า) */
export const LIMITS = {
  co2: 1000,       // ppm — ASHRAE 62.1 / แนวทางกรมอนามัย
  pm25: 37.5,      // µg/m³ — ค่ามาตรฐานเฉลี่ย 24 ชม. ของประเทศไทย (พ.ศ. 2566)
  vDraft: 0.25,    // m/s — ลมกระทบผู้อยู่อาศัย (ASHRAE 55 ฤดูร้อนยอมถึง ~0.8 เมื่อควบคุมเองได้)
  tLow: 23, tHigh: 26,
};
