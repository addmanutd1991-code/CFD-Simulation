/*
 * fieldmap.js — ตัดระนาบผลลัพธ์ (slice) และกำหนดช่วงสเกลสีของตัวแปรในโหมด Indoor
 * ใช้ร่วมกันทั้งภาพ 2D และ 3D
 */

import { L } from '../i18n.js';
import { rgb } from '../colormap.js';

export const IFIELDS = {
  V: { get label() { return L('ความเร็วลม', 'Air velocity'); }, unit: 'm/s', digits: 2 },
  T: { get label() { return L('อุณหภูมิอากาศ', 'Air temperature'); }, unit: '°C', digits: 1 },
  C: { get label() { return 'CO2'; }, unit: 'ppm', digits: 0 },
  P: { get label() { return 'PM2.5'; }, unit: 'µg/m³', digits: 1 },
};

/** ช่วงสเกลสีของแต่ละตัวแปร (อิงเกณฑ์และค่าในโซน) */
export function fieldRange(key, res, project) {
  const z = res.report.zone, lim = project.limits;
  if (key === 'V') return [0, Math.max(0.5, Math.ceil(Math.min(z.V.max * 1.2, 3) * 10) / 10)];
  if (key === 'T') {
    const lo = Math.floor(Math.min(z.T.min, project.limits.tLow) - 0.5), hi = Math.ceil(Math.max(z.T.max, project.limits.tHigh) + 0.5);
    return [lo, Math.max(lo + 2, hi)];
  }
  if (key === 'C') {
    const lo = Math.floor(project.site.co2Out / 100) * 100;
    return [lo, Math.max(lim.co2 * 1.5, Math.ceil(z.C.max / 100) * 100)];
  }
  return [0, Math.max(lim.pm25 * 1.5, Math.ceil(z.P.max / 5) * 5)];
}

/**
 * ตัดระนาบ — plane 'y' (แนวนอน ที่ความสูง pos), 'x' (แนวตั้งที่ x = pos), 'z' (แนวตั้งที่ z = pos)
 * คืน {w, h, val: Float32Array(w·h), a: [ux, uy] ความเร็วในระนาบ, du, dv: ขนาดเซลล์ในระนาบ}
 * แถวที่ 0 ของผลคือ: 'y' → z = 0 (ด้านบนของแปลน) · 'x'/'z' → y สูงสุด (ฝ้า)
 */
export function slice(res, key, plane, pos) {
  const g = res.grid, f = res.fields[key];
  const { nx, ny, nz, hx, hy, hz, sy, sz } = g;
  const id = (i, j, k) => i + j * sy + k * sz;
  let w, h, at, cu, cv, du, dv;
  if (plane === 'y') {
    const j = Math.max(1, Math.min(ny, Math.floor(pos / hy) + 1));
    w = nx; h = nz; du = hx; dv = hz;
    at = (a, b) => id(a + 1, j, b + 1);
    cu = res.fields.u; cv = res.fields.w;
  } else if (plane === 'x') {
    const i = Math.max(1, Math.min(nx, Math.floor(pos / hx) + 1));
    w = nz; h = ny; du = hz; dv = hy;
    at = (a, b) => id(i, ny - b, a + 1);
    cu = res.fields.w; cv = res.fields.v;
  } else {
    const k = Math.max(1, Math.min(nz, Math.floor(pos / hz) + 1));
    w = nx; h = ny; du = hx; dv = hy;
    at = (a, b) => id(a + 1, ny - b, k);
    cu = res.fields.u; cv = res.fields.v;
  }
  const val = new Float32Array(w * h), au = new Float32Array(w * h), av = new Float32Array(w * h);
  for (let b = 0; b < h; b++)
    for (let a = 0; a < w; a++) {
      const c = at(a, b), q = a + b * w;
      val[q] = f[c];
      au[q] = cu[c];
      // ระนาบแนวตั้ง: แถวเรียงจากบนลงล่าง จึงกลับเครื่องหมายแกนตั้งของลูกศรตอนวาด
      av[q] = cv[c];
    }
  return { w, h, val, au, av, du, dv, plane };
}

/** ภาพ ImageData ของ slice ตามช่วงสเกล — เซลล์ที่ไม่ใช่อากาศโปร่งใส */
export function sliceImage(s, range, levels = 0) {
  const img = new ImageData(s.w, s.h);
  const [lo, hi] = range, span = hi - lo || 1;
  for (let q = 0; q < s.val.length; q++) {
    const x = s.val[q];
    if (!Number.isFinite(x)) { img.data[q * 4 + 3] = 0; continue; }
    let t = (x - lo) / span;
    if (levels > 0) t = (Math.floor(Math.max(0, Math.min(0.9999, t)) * levels) + 0.5) / levels;
    const [r, gg, b] = rgb(t);
    img.data[q * 4] = r; img.data[q * 4 + 1] = gg; img.data[q * 4 + 2] = b; img.data[q * 4 + 3] = 255;
  }
  return img;
}

/** ค่าที่จุด (x, y, z) ในห้อง (เซลล์ที่ใกล้ที่สุด) */
export function probe(res, key, x, y, z) {
  const g = res.grid;
  const i = Math.max(1, Math.min(g.nx, Math.floor(x / g.hx) + 1));
  const j = Math.max(1, Math.min(g.ny, Math.floor(y / g.hy) + 1));
  const k = Math.max(1, Math.min(g.nz, Math.floor(z / g.hz) + 1));
  return res.fields[key][i + j * g.sy + k * g.sz];
}
