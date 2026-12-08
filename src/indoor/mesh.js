/*
 * mesh.js — แปลงแบบจำลองห้องเป็นกริดคำนวณ (โหมด Indoor)
 *
 * กริด rectilinear สม่ำเสมอ แบบ staggered (MAC) มีเซลล์เงา 1 ชั้นรอบห้อง
 *   ดัชนีเซลล์ c = i + j·sy + k·sz,  i = 1..nx (เซลล์ i ครอบคลุม x ∈ [(i−1)hx, i·hx])
 *   u[c] คือความเร็วบนหน้า x ด้านลบของเซลล์ c (ทำนองเดียวกัน v → y, w → z)
 * ชนิดเซลล์: FLUID อากาศ · SOLID ผนัง/วัตถุทึบ/ตัวเครื่อง · OPEN ช่องเปิดสู่ภายนอก (ความดันบรรยากาศ)
 *
 * เครื่องปรับอากาศ/พัดลม = "patch" บนผิวของเซลล์ทึบ: หน้าที่ติดกับอากาศกำหนดความเร็วตั้งฉาก (อัตราลมตรงตามจริง)
 * ส่วนทิศทางลมจ่าย (มุมบานสวิง) บังคับที่ความเร็วแนวขนานของเซลล์อากาศชั้นแรก (jet forcing)
 * ค่าอุณหภูมิ / CO2 / PM2.5 ของลมจ่ายเก็บไว้ในเซลล์ทึบหลัง patch — การพา (transport) ใช้เป็นค่าต้นลม
 */

import { unitSpec, unitBox, frontDir, personBox } from './scene.js';
import { ACTIVITY, RHO, CP } from './catalog.js';

export const FLUID = 0, SOLID = 1, OPEN = 2;
const AX = { u: 0, v: 1, w: 2 };

/** ขนาดเซลล์อัตโนมัติ: ราว 25,000 เซลล์ (คำนวณในเบราว์เซอร์ราว 1–3 นาที) ไม่หยาบกว่า 0.3 ม. ไม่ละเอียดกว่า 0.08 ม. */
export function autoCell(room) {
  const vol = room.w * room.d * room.h;
  const c = Math.cbrt(vol / 25000);
  return Math.min(0.3, Math.max(0.08, Math.round(c * 100) / 100));
}

export function buildMesh(p) {
  const { room } = p;
  const cell = p.sim.cell > 0 ? p.sim.cell : autoCell(room);
  const nx = Math.max(4, Math.round(room.w / cell)), ny = Math.max(4, Math.round(room.h / cell)), nz = Math.max(4, Math.round(room.d / cell));
  const hx = room.w / nx, hy = room.h / ny, hz = room.d / nz;
  const NX = nx + 2, NY = ny + 2, NZ = nz + 2, sy = NX, sz = NX * NY, N = NX * NY * NZ;
  const type = new Uint8Array(N).fill(SOLID);
  const id = (i, j, k) => i + j * sy + k * sz;
  for (let k = 1; k <= nz; k++) for (let j = 1; j <= ny; j++) for (let i = 1; i <= nx; i++) type[id(i, j, k)] = FLUID;
  const vcell = hx * hy * hz;
  const H = [hx, hy, hz], n3 = [nx, ny, nz], S3 = [1, sy, sz];

  // ช่วงเซลล์ที่จุดกึ่งกลางอยู่ในช่วง [a, b] (อย่างน้อยหนึ่งเซลล์ — เซลล์ที่ใกล้ที่สุด)
  const range = (a, b, ax) => {
    const h = H[ax], n = n3[ax];
    let i0 = Math.ceil(a / h - 0.5 + 1e-9) + 1, i1 = Math.floor(b / h - 0.5 - 1e-9) + 1;
    if (i1 < i0) { i0 = i1 = Math.round((a + b) / 2 / h - 0.5) + 1; }
    return [Math.max(1, Math.min(n, i0)), Math.max(1, Math.min(n, i1))];
  };
  const boxCells = (x0, x1, y0, y1, z0, z1) => {
    const [i0, i1] = range(x0, x1, 0), [j0, j1] = range(y0, y1, 1), [k0, k1] = range(z0, z1, 2);
    return { i0, i1, j0, j1, k0, k1 };
  };
  const forBox = (b, fn) => {
    for (let k = b.k0; k <= b.k1; k++) for (let j = b.j0; j <= b.j1; j++) for (let i = b.i0; i <= b.i1; i++) fn(id(i, j, k), i, j, k);
  };

  // ── วัตถุทึบ ──
  const solidObjs = [];
  for (const o of p.objects) {
    let b = null;
    if (o.type === 'block' || (o.type === 'source' && o.solid)) b = boxCells(o.x - o.w / 2, o.x + o.w / 2, o.y, o.y + o.h, o.z - o.d / 2, o.z + o.d / 2);
    else if (o.type === 'person') {
      const [pw, pd, ph] = personBox(o);
      b = boxCells(o.x - pw / 2, o.x + pw / 2, 0, ph, o.z - pd / 2, o.z + pd / 2);
    } else if (o.type === 'unit' && o.on !== undefined) {
      const bx = unitBox(o, room);
      if (bx) b = boxCells(...bx);
    }
    if (b) { forBox(b, c => { type[c] = SOLID; }); solidObjs.push({ o, b }); }
  }

  // ── patch: หน้าของเซลล์ที่ติดอากาศ ──
  // หน้า (ax, dir) ของบล็อกเซลล์ b: dir = +1 คือด้านบวกของบล็อก อากาศอยู่ฝั่งบวก
  // คืนรายการ {f: ดัชนีหน้า, cell: เซลล์อากาศ, solid: เซลล์ทึบ, area}
  const facesOf = (b, ax, dir, filter) => {
    const out = [];
    const lo = [b.i0, b.j0, b.k0], hi = [b.i1, b.j1, b.k1];
    const s = S3[ax];
    const ranges = [0, 1, 2].map(a => (a === ax ? [dir > 0 ? hi[a] : lo[a], dir > 0 ? hi[a] : lo[a]] : [lo[a], hi[a]]));
    const area = H[(ax + 1) % 3] * H[(ax + 2) % 3];
    for (let k = ranges[2][0]; k <= ranges[2][1]; k++)
      for (let j = ranges[1][0]; j <= ranges[1][1]; j++)
        for (let i = ranges[0][0]; i <= ranges[0][1]; i++) {
          const sc = id(i, j, k), fc = sc + dir * s;
          if (type[fc] !== FLUID) continue;
          if (filter && !filter(i, j, k)) continue;
          out.push({ f: dir > 0 ? fc : sc, cell: fc, solid: sc, area });
        }
    return out;
  };
  // patch บนผิวห้อง (ผนัง/ฝ้า): เซลล์เงาเป็นด้านทึบ
  const roomFaces = (face, a0, a1, b0, b1) => {
    const out = [];
    if (face === 'ymax' || face === 'ymin') {
      const [i0, i1] = range(a0, a1, 0), [k0, k1] = range(b0, b1, 2);
      const j = face === 'ymax' ? ny : 1, g = face === 'ymax' ? ny + 1 : 0;
      for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
        const c = id(i, j, k), sc = id(i, g, k);
        if (type[c] !== FLUID) continue;
        out.push({ f: face === 'ymax' ? sc : c, cell: c, solid: sc, area: hx * hz, ax: 1, dir: face === 'ymax' ? -1 : 1 });
      }
    } else {
      const xw = face === 'xmin' || face === 'xmax';
      const [t0, t1] = range(a0, a1, xw ? 2 : 0), [j0, j1] = range(b0, b1, 1);
      for (let t = t0; t <= t1; t++) for (let j = j0; j <= j1; j++) {
        let c, sc, f;
        if (face === 'xmin') { c = id(1, j, t); sc = id(0, j, t); f = c; }
        else if (face === 'xmax') { c = id(nx, j, t); sc = id(nx + 1, j, t); f = sc; }
        else if (face === 'zmin') { c = id(t, j, 1); sc = id(t, j, 0); f = c; }
        else { c = id(t, j, nz); sc = id(t, j, nz + 1); f = sc; }
        if (type[c] !== FLUID) continue;
        out.push({ f, cell: c, solid: sc, area: xw ? hy * hz : hx * hy, ax: xw ? 0 : 2, dir: face === 'xmin' || face === 'zmin' ? 1 : -1 });
      }
    }
    return out;
  };

  /*
   * fixed[ax]: Map ดัชนีหน้า → ความเร็ว (m/s, เครื่องหมายตามแกน)
   * jets: รายการ {cell, d:[dx,dy,dz], speed} บังคับความเร็วแนวขนานของเซลล์อากาศหน้าช่องลมจ่าย
   * supplies: เซลล์ทึบที่เก็บค่าลมจ่าย → ดัชนีแหล่ง (src)
   */
  const fixed = [new Map(), new Map(), new Map()];
  const jets = [];
  const supplyCells = [];   // {solid, src}
  const units = [];
  const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };

  const unitObjs = p.objects.filter(o => o.type === 'unit');
  for (const o of unitObjs) {
    if (!o.on) continue;
    const sp = unitSpec(o, p.site.tOut);
    const src = units.length;
    const U = { o, src, q: sp.q, oa: o.kind === 'duct' ? Math.min(o.oa / 3600, sp.q * 0.9) : 0, sens: sp.sens, kw: sp.kw, ret: [], sup: [], vSup: 0, vRet: 0 };
    const ang = o.angle * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang);
    const [fx, fz] = frontDir(o.rot);
    const fAx = fx !== 0 ? 0 : 2, fDir = fx + fz;   // แกนและทิศด้านหน้า
    let supFaces = [], retFaces = [];
    if (o.kind === 'wall' || o.kind === 'ceiling') {
      const so = solidObjs.find(s => s.o === o);
      if (!so) continue;
      const b = so.b;
      const jMid = (b.j0 + b.j1) / 2;
      // ช่องลมจ่ายตามรุ่น (outlet ยาว, mm): ใช้เฉพาะหน้าเซลล์ช่วงกลางตามแนวยาวเครื่อง (อย่างน้อยหนึ่งเซลล์)
      const limitLen = (fs) => {
        const ol = (sp.model.outlet?.[0] || 0) / 1000;
        if (!ol) return fs;
        const lat = (i, k) => (fAx === 2 ? Math.abs(i - (b.i0 + b.i1) / 2) * hx : Math.abs(k - (b.k0 + b.k1) / 2) * hz);
        const hl = fAx === 2 ? hx : hz;
        const keep = fs.filter(f => lat(f.cell % sy, Math.floor(f.cell / sz)) <= Math.max(ol / 2, hl * 0.5) + 1e-9);
        return keep.length ? keep : fs;
      };
      const along = (i, k) => (fAx === 2 ? (k - (b.k0 + b.k1) / 2) * fDir : (i - (b.i0 + b.i1) / 2) * fDir);
      if (o.kind === 'wall') {
        retFaces = facesOf(b, 1, +1).map(f => ({ ...f, ax: 1, dir: 1 }));
        if (!retFaces.length) retFaces = facesOf(b, fAx, fDir, (i, j) => j >= jMid).map(f => ({ ...f, ax: fAx, dir: fDir }));
        const dvec = norm([fx * ca, -sa, fz * ca]);
        if (o.angle < 45) {
          supFaces = facesOf(b, fAx, fDir, (i, j) => j < jMid || b.j0 === b.j1).map(f => ({ ...f, ax: fAx, dir: fDir }));
        } else {
          supFaces = facesOf(b, 1, -1, (i, j, k) => along(i, k) >= 0).map(f => ({ ...f, ax: 1, dir: -1 }));
        }
        if (!supFaces.length) supFaces = facesOf(b, fAx, fDir).map(f => ({ ...f, ax: fAx, dir: fDir }));
        supFaces = limitLen(supFaces);
        supFaces.forEach(f => { f.d = dvec; });
      } else {
        retFaces = facesOf(b, 1, -1, (i, j, k) => along(i, k) < 0).map(f => ({ ...f, ax: 1, dir: -1 }));
        supFaces = limitLen(facesOf(b, fAx, fDir).map(f => ({ ...f, ax: fAx, dir: fDir, d: norm([fx * ca, -sa, fz * ca]) })));
      }
    } else if (o.kind === 'cassette') {
      const pan = sp.body[0], half = pan / 2;
      const r = Math.min(0.3, half * 0.55);                 // หน้ากากลมกลับกลางเครื่อง
      retFaces = roomFaces('ymax', o.x - r, o.x + r, o.z - r, o.z + r);
      const ow = (sp.model.outlet?.[1] || 80) / 1000;
      const slot = Math.max(ow, Math.min(hx, hz));          // ช่องลมจ่ายกว้างอย่างน้อยหนึ่งเซลล์
      const off = half - slot / 2 - 0.04, len = sp.model.outlet ? sp.model.outlet[0] / 1000 : pan * 0.62;
      const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (const [sx, sz2] of sides) {
        const cx = o.x + sx * off, cz = o.z + sz2 * off;
        const fs = sx ? roomFaces('ymax', cx - slot / 2, cx + slot / 2, cz - len / 2, cz + len / 2)
          : roomFaces('ymax', cx - len / 2, cx + len / 2, cz - slot / 2, cz + slot / 2);
        const d = norm([sx * ca, -sa, sz2 * ca]);
        for (const f of fs) if (!retFaces.some(g => g.f === f.f)) supFaces.push({ ...f, d });
      }
    } else if (o.kind === 'cassette1') {
      // ฝังฝ้าลมออกทางเดียว: หน้ากาก W × D — ช่องจ่ายยาวตามแนว W ชิดขอบด้านหน้า, ลมกลับครึ่งหลังของหน้ากาก
      const [pw, , pd] = sp.body;
      const along = o.rot % 180 === 0;
      const ol = (sp.model.outlet?.[0] || pw * 1000 * 0.75) / 1000, ow = (sp.model.outlet?.[1] || 75) / 1000;
      const slot = Math.max(ow, fAx === 2 ? hz : hx);
      const off = pd / 2 - slot / 2 - 0.03;                 // จากกึ่งกลางไปทางหน้าเครื่อง
      const cx = o.x + fx * off, cz = o.z + fz * off;
      const sx = along ? ol : slot, sz2 = along ? slot : ol;
      const d = norm([fx * ca, -sa, fz * ca]);
      supFaces = roomFaces('ymax', cx - sx / 2, cx + sx / 2, cz - sz2 / 2, cz + sz2 / 2).map(f => ({ ...f, d }));
      const rl = pw * 0.85, rd = pd * 0.42, rOff = -pd * 0.22;   // หน้ากากลมกลับ (ครึ่งหลัง)
      const rx = o.x + fx * rOff, rz = o.z + fz * rOff;
      const rsx = along ? rl : rd, rsz = along ? rd : rl;
      retFaces = roomFaces('ymax', rx - rsx / 2, rx + rsx / 2, rz - rsz / 2, rz + rsz / 2).filter(f => !supFaces.some(g => g.f === f.f));
    } else if (o.kind === 'duct') {
      for (const q of o.diffusers) {
        const fs = roomFaces('ymax', q.x - q.w / 2, q.x + q.w / 2, q.z - q.d / 2, q.z + q.d / 2);
        for (const f of fs) {
          // หัวจ่าย 4 ทิศ: ลมออกจากจุดกึ่งกลางไปทุกทิศตามมุมที่ตั้ง
          const ci = f.cell % sy, ck = Math.floor(f.cell / sz);
          const cx = (ci - 0.5) * hx - q.x, cz = (ck - 0.5) * hz - q.z;
          const l = Math.hypot(cx, cz);
          const d = l < Math.min(hx, hz) * 0.5 ? [0, -1, 0] : norm([cx / l * ca, -sa, cz / l * ca]);
          supFaces.push({ ...f, d });
        }
      }
      const r = o.ret;
      retFaces = roomFaces('ymax', r.x - r.w / 2, r.x + r.w / 2, r.z - r.d / 2, r.z + r.d / 2)
        .filter(f => !supFaces.some(g => g.f === f.f));
    }
    if (!supFaces.length || !retFaces.length) continue;
    // อัตราลมแยกตามแกนของ patch (patch หนึ่งอาจมีหลายแกน — แต่ละหน้ารับส่วนตามพื้นที่)
    const Asup = supFaces.reduce((s, f) => s + f.area, 0), Aret = retFaces.reduce((s, f) => s + f.area, 0);
    U.vSup = U.q / Asup; U.vRet = (U.q - U.oa) / Aret;
    for (const f of supFaces) {
      fixed[f.ax].set(f.f, f.dir * U.vSup);
      supplyCells.push({ solid: f.solid, src });
      const dn = Math.abs(f.d[f.ax]);
      jets.push({ cell: f.cell, d: f.d, speed: U.vSup / Math.max(0.35, dn), ax: f.ax });
    }
    for (const f of retFaces) fixed[f.ax].set(f.f, -f.dir * U.vRet);
    U.ret = retFaces.map(f => ({ cell: f.cell, w: f.area }));
    U.sup = supFaces.map(f => f.solid);
    U.Asup = Asup; U.Aret = Aret;
    units.push(U);
  }

  // ── ช่องเปิด / พัดลมเติม-ดูดอากาศ ──
  const openings = [];
  for (const o of p.objects.filter(q => q.type === 'opening')) {
    let faces;
    if (o.face === 'ymax') faces = roomFaces('ymax', o.pos - o.w / 2, o.pos + o.w / 2, o.y - o.h / 2, o.y + o.h / 2);
    else faces = roomFaces(o.face, o.pos - o.w / 2, o.pos + o.w / 2, o.y - o.h / 2, o.y + o.h / 2);
    if (!faces.length) continue;
    const src = 1000 + openings.length;
    const A = faces.reduce((s, f) => s + f.area, 0);
    const O = { o, kind: o.kind, src, q: o.flow / 3600, A, faces: faces.map(f => f.cell) };
    if (o.kind === 'open') {
      for (const f of faces) type[f.solid] = OPEN;
    } else {
      const vn = O.q / A, sign = o.kind === 'supply' ? 1 : -1;
      for (const f of faces) {
        fixed[f.ax].set(f.f, sign * f.dir * vn);
        if (o.kind === 'supply') {
          supplyCells.push({ solid: f.solid, src });
          jets.push({ cell: f.cell, d: f.ax === 1 ? [0, f.dir, 0] : f.ax === 0 ? [f.dir, 0, 0] : [0, 0, f.dir], speed: vn, ax: f.ax });
        }
      }
    }
    openings.push(O);
  }

  // ── แหล่งความร้อน / CO2 / PM2.5 (ต่อเซลล์: W, m³/s CO2, µg/s) ──
  const qT = new Float32Array(N), qC = new Float32Array(N), qP = new Float32Array(N);
  const neighbors = (b, top) => {
    // เซลล์อากาศที่ติดกับบล็อก (top: เฉพาะส่วนบน 30 % ของความสูง — ศีรษะ)
    const set = new Set();
    const jTop = top ? Math.max(b.j0, Math.round(b.j1 - (b.j1 - b.j0 + 1) * 0.3)) : b.j0;
    for (let k = b.k0 - 1; k <= b.k1 + 1; k++) for (let j = jTop - (top ? 0 : 1); j <= b.j1 + 1; j++) for (let i = b.i0 - 1; i <= b.i1 + 1; i++) {
      const inI = i >= b.i0 && i <= b.i1, inJ = j >= b.j0 && j <= b.j1, inK = k >= b.k0 && k <= b.k1;
      if ((inI ? 0 : 1) + (inJ ? 0 : 1) + (inK ? 0 : 1) !== 1) continue;   // เฉพาะเซลล์ที่ติดหน้า
      const c = id(i, j, k);
      if (c >= 0 && c < N && type[c] === FLUID) set.add(c);
    }
    return [...set];
  };
  const spread = (cells, arr, total) => { if (!cells.length) return; const a = total / cells.length; for (const c of cells) arr[c] += a; };
  const people = [];
  let heatPeople = 0, co2People = 0;
  for (const s of solidObjs) {
    const o = s.o;
    if (o.type === 'person') {
      const act = ACTIVITY[o.activity] || ACTIVITY.office;
      const around = neighbors(s.b, false), head = neighbors(s.b, true);
      spread(around, qT, act.heat);
      spread(head.length ? head : around, qC, act.co2 / 1000 / 3600);
      heatPeople += act.heat; co2People += act.co2;
      people.push({ o, cells: head.length ? head : around });
    } else if (o.type === 'source') {
      const around = neighbors(s.b, false);
      spread(around, qT, o.heat); spread(around, qC, (o.co2 || 0) / 1000 / 3600); spread(around, qP, (o.pm || 0) * 1000 / 3600);
    }
  }
  for (const o of p.objects.filter(q => q.type === 'source' && !q.solid)) {
    const b = boxCells(o.x - o.w / 2, o.x + o.w / 2, o.y, o.y + o.h, o.z - o.d / 2, o.z + o.d / 2);
    const cells = [];
    forBox(b, c => { if (type[c] === FLUID) cells.push(c); });
    spread(cells, qT, o.heat); spread(cells, qC, (o.co2 || 0) / 1000 / 3600); spread(cells, qP, (o.pm || 0) * 1000 / 3600);
  }
  // ความร้อนผ่านผนัง/ฝ้า กระจายตามพื้นที่ผิว · ไฟแสงสว่างที่ชั้นใต้ฝ้า
  const env = [], envA = [];
  let Aenv = 0, Aceil = 0;
  const ceil = [];
  for (let k = 1; k <= nz; k++) for (let j = 1; j <= ny; j++) for (let i = 1; i <= nx; i++) {
    const c = id(i, j, k);
    if (type[c] !== FLUID) continue;
    let a = 0;
    if (i === 1 && type[c - 1] === SOLID) a += hy * hz;
    if (i === nx && type[c + 1] === SOLID) a += hy * hz;
    if (k === 1 && type[c - sz] === SOLID) a += hx * hy;
    if (k === nz && type[c + sz] === SOLID) a += hx * hy;
    if (j === ny && type[c + sy] === SOLID) { a += hx * hz; ceil.push(c); Aceil += hx * hz; }
    if (a > 0) { env.push(c); envA.push(a); Aenv += a; }
  }
  const envW = p.loads.envelope || 0, lightW = p.loads.lights || 0;
  env.forEach((c, n) => { qT[c] += envW * envA[n] / Aenv; });
  for (const c of ceil) qT[c] += lightW * hx * hz / Aceil;

  // หน้าที่กำหนดความเร็ว → บิตต่อเซลล์ + รายการ
  const fix = new Uint8Array(N);
  const fixList = [0, 1, 2].map(ax => {
    const m = fixed[ax];
    const idx = Int32Array.from(m.keys()), val = Float32Array.from(m.values());
    for (const f of idx) fix[f] |= 1 << ax;
    return { idx, val };
  });

  let nFluid = 0;
  for (let c = 0; c < N; c++) if (type[c] === FLUID) nFluid++;
  return {
    nx, ny, nz, hx, hy, hz, NX, NY, NZ, sy, sz, N, vcell, cell,
    type, fix, fixList, jets, supplyCells, units, openings, people,
    qT, qC, qP, nFluid, volume: nFluid * vcell,
    heatTotal: heatPeople + envW + lightW + p.objects.filter(o => o.type === 'source').reduce((s, o) => s + (o.heat || 0), 0),
    heatPeople, co2People,
    pmSource: p.objects.filter(o => o.type === 'source').reduce((s, o) => s + (o.pm || 0), 0),
    co2Source: co2People + p.objects.filter(o => o.type === 'source').reduce((s, o) => s + (o.co2 || 0), 0),
    rho: RHO, cp: CP,
  };
}

export { AX };
