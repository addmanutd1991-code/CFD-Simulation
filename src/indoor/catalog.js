/*
 * catalog.js — คลังเครื่องปรับอากาศคอยล์เย็น (Indoor unit) สำหรับโหมด Indoor
 *
 * ประเภทเครื่อง 5 แบบ: wall (ติดผนัง) · cassette (ฝังฝ้าลมออกรอบทิศ) · cassette1 (ฝังฝ้าลมออกทางเดียว)
 *                     · ceiling (แขวนใต้ฝ้า) · duct (ต่อท่อลม)
 *
 * รุ่นจริง Daikin VRV จาก Engineering Data ที่แนบมา (ค่าตามเอกสาร ยกเว้นที่ระบุว่า "ประมาณ"/"อ้างอิง"):
 *   FXAQ-BVM   Wall Mounted                      EDTFMT392420B (2025-07)
 *   FXFQ-AVM   Ceiling Mounted Cassette (Round Flow) EDFMT391770C
 *   FXEQ-AV36  Ceiling Mounted Cassette (Single Flow) EDTFTH391860 (2018-06)
 *   FXHQ-AVMS  Ceiling Suspended                 EDTFTH391912B-TH
 *   FXVQ-N     Floor Standing Duct               EDTFTH391848
 * รุ่นทั่วไป (Generic, ตาม BTU) ยังเก็บไว้ท้ายตารางเพื่อเปิดโปรเจกต์เก่าได้
 *
 * หน่วย: kw = ความสามารถทำความเย็นรวมที่สภาวะมาตรฐาน (27 °CDB / 19 °CWB ภายใน, 35 °CDB ภายนอก)
 *        shc = ความเย็นสัมผัสที่สภาวะเดียวกัน (kW, จากตาราง Capacity "Te: Auto")
 *        cmm = อัตราลมความเร็วพัดลมสูงสุด H (m³/min) · fan = อัตราลมทุกระดับ [H, HM, M, ML, L] หรือ [H, M, L]
 *        body = ขนาดตัวเครื่อง W × H × D (mm) — W ตามแนวหน้าเครื่อง, D ลึกจากผนัง/ด้านหลัง
 *               (cassette/cassette1: ใช้ขนาดหน้ากาก Decoration panel เพราะเป็นส่วนที่อยู่ในห้อง)
 *        unit = ขนาดตัวเครื่องจริงตามเอกสาร H × W × D (mm) · panel = หน้ากาก H × W × D (mm)
 *        outlet = ช่องลมจ่าย [ยาว, กว้าง] mm ต่อช่อง (ประมาณจากแบบ Dimensions — ใช้หาความเร็วหน้าเครื่อง)
 *        cap = ตาราง Cooling capacity (Te: Auto) [TC, SHC] kW ที่อุณหภูมิลมเข้า CAP_TDB (°CDB)
 */

import { L } from '../i18n.js';

export const KINDS = ['wall', 'cassette', 'cassette1', 'ceiling', 'duct'];

export const KIND_INFO = {
  wall: {
    get label() { return L('ติดผนัง (Wall type)', 'Wall type'); },
    short: 'W',
    get note() { return L('ลมกลับด้านบน · ลมจ่ายใต้หน้าเครื่อง ปรับมุมบานสวิงได้', 'Return on top · supply under the front, adjustable louver angle'); },
    angle: 30,   // องศาลมจ่ายต่ำกว่าแนวนอน
    elev: 2.1,   // ระดับใต้เครื่อง (ม.)
  },
  cassette: {
    get label() { return L('ฝังฝ้าลมออกรอบทิศ (Round flow / 4-way cassette)', 'Round flow / 4-way cassette'); },
    short: 'C',
    get note() { return L('ฝังในฝ้า · ลมกลับตรงกลาง · ลมจ่ายออก 4 ด้าน (รอบทิศ 360°)', 'Recessed in ceiling · centre return · supply on 4 sides (360° round flow)'); },
    angle: 30,
  },
  cassette1: {
    get label() { return L('ฝังฝ้าลมออกทางเดียว (Single flow cassette)', 'Single flow cassette (1-way)'); },
    short: 'C1',
    get note() { return L('ฝังในฝ้า · ลมกลับครึ่งหลังของหน้ากาก · ลมจ่ายออกช่องเดียวด้านหน้า', 'Recessed in ceiling · return on the rear half of the panel · one supply slot at the front'); },
    angle: 40,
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
    get note() { return L('ตัวเครื่องซ่อนในฝ้า/ห้องเครื่อง · วางหัวจ่ายลมและหน้ากากลมกลับบนฝ้าเอง · เติม Fresh air ได้', 'Unit hidden above the ceiling / in a plant room · place supply diffusers and return grille · optional fresh air'); },
    angle: 30,
  },
};

/** อุณหภูมิลมเข้า (°CDB) ของคอลัมน์ในตาราง cap — คู่กับ 14/16/18/19/20/22/24 °CWB */
export const CAP_TDB = [20, 23, 26, 27, 28, 30, 32];

/**
 * ข้อมูลรายซีรีส์ — มุมลมจ่าย (องศาต่ำกว่าแนวนอน ขณะทำความเย็น) และเงื่อนไขติดตั้งที่มีผลต่อการจำลอง
 *   angle: { def, min, max, src } — src 'doc' = อ่านจากรูปในเอกสาร, 'ref' = ไม่มีในเอกสารที่แนบ ใช้ค่าอ้างอิงทั่วไป
 *   swingLR = บานปรับซ้าย-ขวา (± องศา จากแนวหน้าเครื่อง) · fanSteps = ระดับพัดลมตามคอลัมน์ fan
 *   ceilMax = ความสูงฝ้าสูงสุดที่ติดตั้งได้ (ม.) · ceilStd = สูงเกินค่านี้ต้องตั้ง High ceiling ที่รีโมท
 *   minH = ระดับติดตั้งต่ำสุดจากพื้น (ม.) · clear = ระยะว่างที่ต้องเว้น (mm)
 */
export const SERIES = {
  FXAQ: {
    kind: 'wall', doc: 'EDTFMT392420B', fanSteps: ['H', 'HM', 'M', 'ML', 'L'],
    get title() { return L('FXAQ-BVM ติดผนัง', 'FXAQ-BVM Wall mounted'); },
    angle: { def: 30, min: 15, max: 50, src: 'doc' },
    swingLR: 33, minH: 1.8,
    clear: { top: 30, side: 50, floor: 1800 },
    get angleNote() {
      return L('เอกสาร (Blade angle, หน้า 8–10): ทำความเย็น/พัดลม/Dry บานสวิงขึ้น-ลงช่วง 48°→73° ตามมาตรฐานรูปของ Daikin (ช่วงแกว่ง 25°) · ซ้าย-ขวา ±33° · ทำความร้อน 45°→110°, ±35° — รูป Movable range ในคู่มือใช้งาน: ลมเย็นออกประมาณ 15°–50° ต่ำกว่าแนวนอน',
        'Data book (Blade angle, p. 8–10): cool/fan/dry up-down blade 48°→73° on Daikin’s drawing datum (25° swing) · left-right ±33° · heating 45°→110°, ±35° — operation manual “Movable range”: cool air leaves about 15°–50° below horizontal');
    },
  },
  FXFQ: {
    kind: 'cassette', doc: 'EDFMT391770C', fanSteps: ['H', 'HM', 'M', 'ML', 'L'],
    get title() { return L('FXFQ-AVM ฝังฝ้าลมออกรอบทิศ (Round Flow)', 'FXFQ-AVM Round flow cassette'); },
    angle: { def: 30, min: 0, max: 60, src: 'ref' },
    ceilStd: 2.7, ceilMax: 3.5, ceilStdL: 3.2, ceilMaxL: 4.2, // รุ่น 100–140
    clear: { wall: 1500, floor: 2500 },
    get angleNote() {
      return L('เอกสารไม่ระบุองศาบานสวิง — ใช้ค่าอ้างอิงทั่วไป 5 ตำแหน่ง P0–P4 ≈ 0°–60° (ตรวจกับรีโมท/Daikin) · ลมออกรอบทิศ 360° เลือก All round / 4 ทาง / 3 ทาง / 2 ทาง ได้ด้วย Sealing material · ฝ้าสูงถึง 3.5 ม. (รุ่น 100–140 ถึง 4.2 ม.) สูงเกิน 2.7 ม. (3.2 ม.) ต้องตั้ง High ceiling · ห่างผนัง ≥ 1.5 ม.',
        'Blade angle is not given in the data book — reference value: 5 positions P0–P4 ≈ 0°–60° (check with Daikin) · 360° discharge; all-round / 4 / 3 / 2-way via sealing kit · ceiling up to 3.5 m (types 100–140: 4.2 m); above 2.7 m (3.2 m) set High ceiling · ≥ 1.5 m from walls');
    },
  },
  FXEQ: {
    kind: 'cassette1', doc: 'EDTFTH391860', fanSteps: ['H', 'HM', 'M', 'ML', 'L'],
    get title() { return L('FXEQ-AV36 ฝังฝ้าลมออกทางเดียว (Single Flow)', 'FXEQ-AV36 Single flow cassette'); },
    angle: { def: 40, min: 20, max: 70, src: 'doc' },
    swingLR: 45, ceilStd: 2.7, ceilMax: 3.5,
    get angleNote() {
      return L('เอกสาร (Adjusting the air flow direction, หน้า 6–8): ขึ้น-ลง 20°–70° ต่ำกว่าแนวนอน (ช่วงแกว่ง 50°) · ซ้าย-ขวา 90° (±45°) · ฝ้าสูงถึง 3.5 ม. สูงเกิน 2.7 ม. ต้องตั้งที่รีโมท',
        'Data book (Adjusting the air flow direction, p. 6–8): up-down 20°–70° below horizontal (50° swing) · left-right 90° (±45°) · ceiling up to 3.5 m; above 2.7 m set at the remote controller');
    },
  },
  FXHQ: {
    kind: 'ceiling', doc: 'EDTFTH391912B-TH', fanSteps: ['H', 'M', 'L'],
    get title() { return L('FXHQ-AVMS แขวนใต้ฝ้า', 'FXHQ-AVMS Ceiling suspended'); },
    angle: { def: 15, min: 0, max: 60, src: 'ref' },
    ceilStd: 2.7, ceilMax: 4.3, minH: 2.5,
    clear: { side: 30, front: 300, floor: 2500 },
    get angleNote() {
      return L('เอกสารไม่ระบุองศาบานสวิง — ใช้ค่าอ้างอิงทั่วไป ≈ 0°–60° (ทำความเย็นแนะนำใกล้แนวนอน) · ติดตั้งสูงจากพื้น ≥ 2.5 ม. · ฝ้าสูงถึง 4.3 ม. สูงเกิน 2.7 ม. ต้องตั้งที่รีโมท',
        'Blade angle is not given in the data book — reference ≈ 0°–60° (near horizontal recommended for cooling) · install ≥ 2.5 m above the floor · ceiling up to 4.3 m; above 2.7 m set at the remote controller');
    },
  },
  FXVQ: {
    kind: 'duct', doc: 'EDTFTH391848', fanSteps: ['H'],
    get title() { return L('FXVQ-N ตั้งพื้นต่อท่อลม (Floor standing duct)', 'FXVQ-N Floor standing duct'); },
    angle: { def: 30, min: 0, max: 80, src: 'ref' },
    get angleNote() {
      return L('เครื่องต่อท่อ — มุมลมขึ้นกับหัวจ่ายที่เลือก (ไม่ใช่ตัวเครื่อง) · อัตราลมตามเอกสารที่ External static pressure มาตรฐาน (Pulley มาตรฐาน) · ตั้งในห้องเครื่อง ต่อท่อจ่ายลม/ลมกลับเข้าห้อง',
        'Ducted unit — discharge angle depends on the diffuser, not the unit · airflow per data book at standard external static pressure (standard pulley) · sits in a plant room, ducted to the space');
    },
  },
};

const GEN_ANGLE = { wall: { def: 30, min: 0, max: 80, src: 'gen' }, cassette: { def: 30, min: 0, max: 80, src: 'gen' }, cassette1: { def: 40, min: 0, max: 80, src: 'gen' }, ceiling: { def: 15, min: 0, max: 80, src: 'gen' }, duct: { def: 30, min: 0, max: 80, src: 'gen' } };

/** ข้อมูลซีรีส์ของรุ่น (รุ่นทั่วไปคืนค่ากลางตามประเภท) */
export const seriesOf = (m) => (m && SERIES[m.series]) || null;
export const angleRange = (m) => seriesOf(m)?.angle || GEN_ANGLE[m?.kind] || GEN_ANGLE.wall;

/*
 * d(series, model, kw, shc, fan[], unit[H,W,D], opts)
 *   opts.panel [H,W,D], opts.mass kg, opts.db dB(A) ที่ H, opts.esp Pa, opts.outlet [ยาว, กว้าง] mm, opts.cap [[TC,SHC]×7]
 */
function d(series, id, kw, shc, fan, unit, o = {}) {
  const kind = SERIES[series].kind;
  const [uh, uw, ud] = unit;
  // ขนาดในห้องที่ใช้คำนวณ: cassette ใช้หน้ากาก, อื่น ๆ ใช้ตัวเครื่อง (W × H × D)
  const body = o.panel ? [o.panel[1], o.panel[0], o.panel[2]] : [uw, uh, ud];
  return {
    id, series, kind, kw, shc, shr: +(Math.min(1, shc / kw)).toFixed(3), btu: Math.round(kw * 3412 / 100) * 100,
    cmm: fan[0], fan, body, unit, panel: o.panel || null, mass: o.mass ?? null, db: o.db ?? null, esp: o.esp ?? null,
    outlet: o.outlet || null, cap: o.cap || null, generic: false,
    get name() { return `Daikin ${id}`; },
  };
}

const aq = (w) => [w - 110, 80];          // ช่องลมจ่ายติดผนัง ~ (W − 110) × 80 mm (ประมาณจากแบบ)
/** คลังรุ่น — Daikin ตามเอกสาร แล้วตามด้วยรุ่นทั่วไป */
export const MODELS = [
  // ── FXAQ-BVM Wall mounted (EDTFMT392420B) ──
  d('FXAQ', 'FXAQ20BVM', 2.2, 1.9, [7, 6.6, 6.2, 5.7, 5.3], [295, 858, 245], { mass: 12, db: 28.5, outlet: aq(858), cap: [[1.9, 1.9], [2.1, 2.0], [2.2, 2.0], [2.2, 1.9], [2.2, 1.8], [2.3, 1.8], [2.3, 1.8]] }),
  d('FXAQ', 'FXAQ25BVM', 2.8, 2.2, [8, 7.4, 6.8, 6.1, 5.5], [295, 858, 245], { mass: 12, db: 29, outlet: aq(858), cap: [[2.5, 2.2], [2.6, 2.4], [2.8, 2.4], [2.8, 2.2], [2.8, 2.1], [2.9, 2.1], [3.0, 2.0]] }),
  d('FXAQ', 'FXAQ32BVM', 3.6, 2.6, [10, 9.2, 8.3, 7.2, 6.5], [295, 858, 245], { mass: 12, db: 34, outlet: aq(858), cap: [[3.2, 2.7], [3.4, 2.8], [3.5, 2.8], [3.6, 2.6], [3.6, 2.5], [3.7, 2.5], [3.8, 2.4]] }),
  d('FXAQ', 'FXAQ40BVM', 4.5, 3.5, [13.5, 11.7, 11, 9.4, 7.7], [295, 858, 245], { mass: 12, db: 41, outlet: aq(858), cap: [[4.0, 3.6], [4.2, 3.8], [4.4, 3.7], [4.5, 3.5], [4.6, 3.4], [4.7, 3.3], [4.8, 3.0]] }),
  d('FXAQ', 'FXAQ50BVM', 5.6, 4.2, [14, 13, 12, 11, 10], [295, 1120, 245], { mass: 16, db: 39, outlet: aq(1120), cap: [[4.9, 4.2], [5.3, 4.5], [5.5, 4.5], [5.6, 4.2], [5.7, 4.2], [5.8, 4.0], [5.9, 3.6]] }),
  d('FXAQ', 'FXAQ63BVM', 7.1, 5.3, [18, 16.5, 14.9, 13.2, 11.8], [295, 1120, 245], { mass: 16, db: 41, outlet: aq(1120), cap: [[6.3, 5.4], [6.7, 5.5], [7.0, 5.6], [7.1, 5.3], [7.2, 5.2], [7.3, 5.0], [7.5, 4.5]] }),
  d('FXAQ', 'FXAQ71BVM', 8.0, 6.6, [19.5, 18.1, 16.7, 15.3, 13.8], [295, 1120, 245], { mass: 16, db: 47, outlet: aq(1120), cap: [[7.3, 6.8], [7.7, 7.1], [7.9, 7.1], [8.0, 6.6], [8.0, 6.3], [8.1, 6.1], [8.2, 5.7]] }),
  d('FXAQ', 'FXAQ80BVM', 9.0, 7.6, [27, 24, 21, 20, 19], [325, 1260, 260], { mass: 21, db: 47.5, outlet: aq(1260), cap: [[7.9, 7.2], [8.5, 7.5], [8.8, 8.1], [9.0, 7.6], [9.1, 7.4], [9.5, 7.3], [9.8, 6.8]] }),
  d('FXAQ', 'FXAQ100BVM', 11.2, 9.6, [31, 27, 23, 21, 19], [325, 1260, 260], { mass: 21, db: 53.5, outlet: aq(1260), cap: [[9.9, 8.9], [10.5, 9.4], [11.0, 10.2], [11.2, 9.6], [11.4, 9.3], [11.8, 9.2], [12.2, 8.5]] }),

  // ── FXFQ-AVM Round flow cassette (EDFMT391770C) · หน้ากาก BYCQ125EAF 50×950×950 ──
  ...[
    ['FXFQ25AVM', 2.8, 2.7, [13, 12.5, 11.5, 11, 10], 256, 19, 30, [[2.5, 2.5], [2.6, 2.6], [2.8, 2.8], [2.8, 2.7], [2.8, 2.6], [2.9, 2.5], [3.0, 2.4]]],
    ['FXFQ32AVM', 3.6, 3.2, [13, 12.5, 11.5, 11, 10], 256, 19, 30, [[3.2, 3.2], [3.4, 3.4], [3.5, 3.4], [3.6, 3.2], [3.6, 3.1], [3.7, 2.9], [3.8, 2.8]]],
    ['FXFQ40AVM', 4.5, 4.0, [17, 13.5, 13, 12, 11], 256, 19, 35, [[4.0, 4.0], [4.2, 4.2], [4.4, 4.4], [4.5, 4.0], [4.6, 4.0], [4.7, 3.8], [4.8, 3.7]]],
    ['FXFQ50AVM', 5.6, 4.7, [18, 17, 13.5, 12.5, 11], 256, 19, 35, [[4.9, 4.8], [5.3, 4.9], [5.5, 5.1], [5.6, 4.7], [5.7, 4.6], [5.8, 4.5], [5.9, 4.3]]],
    ['FXFQ63AVM', 7.1, 5.7, [21, 20, 16, 15, 13.5], 256, 22, 36, [[6.3, 5.8], [6.7, 6.2], [7.0, 6.2], [7.1, 5.7], [7.2, 5.6], [7.3, 5.3], [7.5, 5.0]]],
    ['FXFQ80AVM', 9.0, 6.8, [22.5, 21.5, 21, 20, 15], 256, 22, 37, [[7.9, 6.9], [8.5, 7.1], [8.8, 7.3], [9.0, 6.8], [9.1, 6.6], [9.3, 6.4], [9.5, 6.1]]],
    ['FXFQ100AVM', 11.2, 8.8, [32, 29, 26, 23, 21], 298, 25, 43, [[9.9, 9.0], [10.5, 9.4], [11.0, 9.6], [11.2, 8.8], [11.3, 8.6], [11.6, 8.4], [11.8, 8.1]]],
    ['FXFQ125AVM', 14.0, 10.3, [33, 30.5, 28, 25.5, 21], 298, 25, 44, [[12.3, 10.4], [13.2, 10.8], [13.8, 11.1], [14.0, 10.3], [14.2, 10.2], [14.5, 9.8], [14.8, 9.4]]],
    ['FXFQ140AVM', 16.0, 11.6, [35.5, 32.5, 29.5, 26.5, 23], 298, 26, 46, [[14.1, 11.8], [15.0, 12.3], [15.7, 12.5], [16.0, 11.6], [16.2, 11.5], [16.5, 11.1], [16.9, 10.5]]],
  ].map(([id, kw, shc, fan, h, mass, db, cap]) => d('FXFQ', id, kw, shc, fan, [h, 840, 840], { panel: [50, 950, 950], mass, db, outlet: [590, 80], cap })),

  // ── FXEQ-AV36 Single flow cassette (EDTFTH391860) · หน้ากาก BYEP40AW1 80×950×550 / BYEP63AW1 80×1350×550 ──
  ...[
    ['FXEQ20AV36', 2.2, 1.9, [6.0, 5.4, 4.9, 4.4, 4.0], 840, 17, 30, [[1.9, 1.7], [2.1, 1.8], [2.2, 1.8], [2.2, 1.9], [2.2, 1.7], [2.3, 1.6], [2.3, 1.5]]],
    ['FXEQ25AV36', 2.8, 2.2, [6.9, 6.4, 5.8, 5.3, 4.8], 840, 17, 32, [[2.5, 2.1], [2.6, 2.2], [2.8, 2.3], [2.8, 2.2], [2.8, 2.1], [2.9, 2.0], [3.0, 1.9]]],
    ['FXEQ32AV36', 3.6, 2.7, [8.0, 7.5, 7.0, 6.3, 5.5], 840, 17, 35, [[3.2, 2.7], [3.4, 2.8], [3.5, 2.8], [3.6, 2.7], [3.6, 2.6], [3.7, 2.5], [3.8, 2.4]]],
    ['FXEQ40AV36', 4.5, 3.5, [9.8, 8.8, 7.8, 7.0, 6.2], 840, 18, 38, [[4.0, 3.2], [4.2, 3.4], [4.4, 3.4], [4.5, 3.5], [4.6, 3.1], [4.7, 3.1], [4.8, 2.9]]],
    ['FXEQ50AV36', 5.6, 4.2, [12.5, 11.4, 10.4, 9.5, 8.7], 1240, 23, 38, [[4.9, 4.1], [5.3, 4.2], [5.5, 4.3], [5.6, 4.2], [5.7, 4.0], [5.8, 3.8], [5.9, 3.7]]],
    ['FXEQ63AV36', 7.1, 5.3, [15.0, 13.6, 12.2, 11.0, 9.8], 1240, 23, 43, [[6.3, 5.0], [6.7, 5.3], [7.0, 5.4], [7.1, 5.3], [7.2, 4.9], [7.3, 4.8], [7.5, 4.6]]],
  ].map(([id, kw, shc, fan, w, mass, db, cap]) => d('FXEQ', id, kw, shc, fan, [200, w, 470],
    { panel: [80, w + 110, 550], mass, db, outlet: [w === 840 ? 700 : 1100, 75], cap })),

  // ── FXHQ-AVMS Ceiling suspended (EDTFTH391912B-TH) ──
  d('FXHQ', 'FXHQ125AVMS', 14.1, 10.2, [34, 26, 20], [235, 1590, 690], { mass: 41, db: 46, outlet: [1400, 100], cap: [[12.4, 10.3], [13.2, 10.8], [13.9, 11.0], [14.1, 10.2], [14.3, 10.1], [14.6, 9.8], [14.9, 9.4]] }),
  d('FXHQ', 'FXHQ140AVMS', 15.5, 11.2, [36, 27, 20], [235, 1590, 690], { mass: 41, db: 48, outlet: [1400, 100], cap: [[13.7, 11.3], [14.6, 11.8], [15.2, 12.0], [15.5, 11.2], [15.7, 11.0], [16.0, 10.7], [16.4, 10.3]] }),

  // ── FXVQ-N Floor standing duct (EDTFTH391848) — ขนาด H × W × D ตั้งพื้น · esp = External static pressure มาตรฐาน ──
  d('FXVQ', 'FXVQ125NY1', 14.0, 10.9, [43], [1670, 750, 510], { mass: 118, db: 52, esp: 152, cap: [[12.3, 10.6], [13.2, 11.5], [13.8, 11.9], [14.0, 10.9], [14.2, 10.5], [14.5, 9.8], [14.8, 9.0]] }),
  d('FXVQ', 'FXVQ200NY1', 22.4, 16.9, [69], [1670, 950, 510], { mass: 144, db: 56, esp: 217, cap: [[19.8, 17.0], [21.0, 18.4], [22.0, 18.4], [22.4, 16.9], [22.7, 16.4], [23.2, 15.3], [23.7, 14.0]] }),
  d('FXVQ', 'FXVQ250NY1', 28.0, 21.2, [86], [1670, 1170, 510], { mass: 169, db: 60, esp: 281, cap: [[24.7, 21.2], [26.3, 22.8], [27.5, 22.9], [28.0, 21.2], [28.3, 20.4], [29.0, 19.1], [29.6, 17.5]] }),
  d('FXVQ', 'FXVQ400NY1', 45.0, 34.1, [134], [1900, 1170, 720], { mass: 236, db: 65, esp: 420, cap: [[39.7, 33.6], [42.3, 36.3], [44.2, 36.9], [45.0, 34.1], [45.5, 33.0], [46.5, 30.9], [47.5, 28.6]] }),
  d('FXVQ', 'FXVQ500NY1', 56.0, 44.2, [165], [1900, 1470, 720], { mass: 281, db: 62, esp: 142, cap: [[49.4, 41.7], [52.6, 45.0], [55.1, 47.7], [56.0, 44.2], [56.7, 42.7], [57.9, 39.8], [59.1, 37.1]] }),
  d('FXVQ', 'FXVQ500NY16', 56.0, 44.7, [172], [1900, 1470, 720], { mass: 306, db: 66, esp: 390, cap: [[49.4, 42.4], [52.6, 45.9], [55.1, 48.0], [56.0, 44.7], [56.7, 42.9], [57.9, 40.0], [59.1, 37.4]] }),

  // ── รุ่นทั่วไป (Generic) — เก็บไว้ให้โปรเจกต์เก่าเปิดได้ ──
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

function g(kind, btu, kw, cmm, body) {
  return {
    id: `GEN-${KIND_INFO[kind].short}${Math.round(btu / 1000)}`,
    kind, btu, kw, cmm, fan: [cmm], body, shr: null, generic: true,
    get name() { return L(`รุ่นทั่วไป ${btu.toLocaleString('en-US')} BTU/h`, `Generic ${btu.toLocaleString('en-US')} BTU/h`); },
  };
}

export const modelsOf = (kind) => MODELS.filter(m => m.kind === kind);
export const getModel = (id) => MODELS.find(m => m.id === id) || null;
/** รุ่นเริ่มต้นของแต่ละประเภท (รุ่นจริง Daikin) */
const DEFAULT_ID = { wall: 'FXAQ32BVM', cassette: 'FXFQ63AVM', cassette1: 'FXEQ32AV36', ceiling: 'FXHQ125AVMS', duct: 'FXVQ125NY1' };
export const defaultModel = (kind) => getModel(DEFAULT_ID[kind]) || modelsOf(kind)[0];

/** ชื่อระดับพัดลมของรุ่น (ตามจำนวนค่าใน fan) */
export function fanSteps(m) {
  const s = seriesOf(m)?.fanSteps;
  return s && s.length === m.fan.length ? s : m.fan.length === 1 ? ['H'] : ['H', 'HM', 'M', 'ML', 'L'].slice(0, m.fan.length);
}

/**
 * ความสามารถทำความเย็นที่อุณหภูมิลมเข้า Tdb (°C) — เส้นตรงระหว่างคอลัมน์ของตาราง cap (นอกช่วงใช้ค่าขอบ)
 * คืน { tc, shc } kW หรือ null ถ้ารุ่นไม่มีตาราง
 */
export function capacityAt(m, Tdb) {
  if (!m?.cap) return null;
  const T = CAP_TDB;
  if (Tdb <= T[0]) return { tc: m.cap[0][0], shc: Math.min(m.cap[0][1], m.cap[0][0]) };
  for (let i = 1; i < T.length; i++) if (Tdb <= T[i]) {
    const f = (Tdb - T[i - 1]) / (T[i] - T[i - 1]), a = m.cap[i - 1], b = m.cap[i];
    const tc = a[0] + f * (b[0] - a[0]), shc = a[1] + f * (b[1] - a[1]);
    return { tc, shc: Math.min(shc, tc) };
  }
  const l = m.cap.at(-1);
  return { tc: l[0], shc: Math.min(l[1], l[0]) };
}

/** พื้นที่ช่องลมจ่ายรวม (m²) ตามรุ่น — null ถ้าไม่ทราบ (duct/generic) */
export function outletArea(m) {
  if (!m?.outlet) return null;
  const n = m.kind === 'cassette' ? 4 : 1;
  return n * m.outlet[0] * m.outlet[1] / 1e6;
}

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
