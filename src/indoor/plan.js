/*
 * plan.js — ภาพ 2D ของโหมด Indoor: แปลนห้อง (แก้ไข/ลากวัตถุ) และภาพตัดผลลัพธ์ (แนวนอน / แนวตั้ง)
 * ล้อเมาส์ = ซูม · ลากด้วยปุ่มขวา/กลาง = เลื่อนภาพ · ดับเบิลคลิกพื้นที่ว่าง = พอดีจอ
 */

import { L } from '../i18n.js';
import { unitSpec, unitBox, frontDir, personBox } from './scene.js';
import { slice, sliceImage, fieldRange, probe, IFIELDS } from './fieldmap.js';

const COL = {
  unit: '#4fc3f7', person: '#f0a04b', source: '#ef6b5b', block: '#8a9aa8',
  supply: '#3fbf7f', exhaust: '#b07cf0', open: '#e6c84a', ret: '#7fa7c0',
};

export function createPlan(canvas, api) {
  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, dpr = 1;
  let zoom = 1, panX = 0, panY = 0;
  let drag = null, hover = null;
  const off = document.createElement('canvas');

  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  function resize() {
    const r = canvas.getBoundingClientRect();
    dpr = window.devicePixelRatio || 1;
    W = r.width; H = r.height;
    canvas.width = Math.max(1, Math.round(W * dpr)); canvas.height = Math.max(1, Math.round(H * dpr));
    draw();
  }

  // ระบบพิกัดภาพ: แนวนอน a (ม.), แนวตั้ง b (ม.) — แปลน: a = x, b = z · ตัด X: a = z, b = H − y · ตัด Z: a = x, b = H − y
  function view() {
    const p = api.project(), st = api.view();
    const room = p.room;
    const plane = st.results ? st.plane : 'y';
    const A = plane === 'x' ? room.d : room.w, B = plane === 'y' ? room.d : room.h;
    const top = 60, pad = 46;
    const s = Math.min((W - 2 * pad) / A, (H - top - pad - (st.results ? 60 : 0)) / B) * zoom;
    const ox = (W - A * s) / 2 + panX, oy = top + (H - top - pad - (st.results ? 60 : 0) - B * s) / 2 + panY;
    return { p, st, plane, A, B, s, ox, oy, X: (a) => ox + a * s, Y: (b) => oy + b * s };
  }

  function draw() {
    if (!W) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const v = view();
    const { p, st, plane, A, B, s, X, Y } = v;
    const ink = css('--text'), muted = css('--muted'), line = css('--line-2');
    // พื้นห้อง
    ctx.fillStyle = css('--panel');
    ctx.fillRect(X(0), Y(0), A * s, B * s);
    // ผลลัพธ์
    const res = st.results ? api.result() : null;
    if (res) {
      const range = fieldRange(st.field, res, p);
      const pos = st.pos;
      const sl = slice(res, st.field, plane, pos);
      off.width = sl.w; off.height = sl.h;
      off.getContext('2d').putImageData(sliceImage(sl, range), 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, X(0), Y(0), A * s, B * s);
      if (st.arrows) drawArrows(sl, v, range, res);
    } else {
      // เส้นกริด 0.5 ม.
      ctx.strokeStyle = css('--line'); ctx.lineWidth = 1;
      ctx.beginPath();
      for (let a = 0.5; a < A; a += 0.5) { ctx.moveTo(X(a), Y(0)); ctx.lineTo(X(a), Y(B)); }
      for (let b = 0.5; b < B; b += 0.5) { ctx.moveTo(X(0), Y(b)); ctx.lineTo(X(A), Y(b)); }
      ctx.stroke();
    }
    // ผนังห้อง
    ctx.strokeStyle = ink; ctx.lineWidth = 3;
    ctx.strokeRect(X(0), Y(0), A * s, B * s);
    // ขนาดห้อง
    ctx.fillStyle = muted; ctx.font = '12px ' + css('--mono');
    ctx.textAlign = 'center';
    ctx.fillText(`${A.toFixed(2)} m`, X(A / 2), Y(B) + 20);
    ctx.save(); ctx.translate(X(0) - 16, Y(B / 2)); ctx.rotate(-Math.PI / 2);
    ctx.fillText(`${B.toFixed(2)} m`, 0, 0); ctx.restore();
    ctx.textAlign = 'left';
    if (plane === 'y') {
      ctx.fillText(L('N ↑', 'N ↑'), X(A) + 8, Y(0) + 4);
      drawPlanObjects(v, res);
    } else drawSectionObjects(v);
    void line;
  }

  function drawArrows(sl, v, range, res) {
    const { s, X, Y, plane } = v;
    const step = Math.max(1, Math.round(26 / (Math.min(sl.du, sl.dv) * s)));
    const vmax = Math.max(0.3, res.report.zone.V.max);
    const len = Math.min(sl.du, sl.dv) * step * s * 0.9;
    ctx.strokeStyle = 'rgba(15,25,35,.75)'; ctx.fillStyle = 'rgba(15,25,35,.75)'; ctx.lineWidth = 1.2;
    for (let b = Math.floor(step / 2); b < sl.h; b += step)
      for (let a = Math.floor(step / 2); a < sl.w; a += step) {
        const q = a + b * sl.w;
        if (!Number.isFinite(sl.val[q])) continue;
        const du = sl.au[q], dv = plane === 'y' ? sl.av[q] : -sl.av[q];
        const m = Math.hypot(du, dv);
        if (m < 0.02) continue;
        const L2 = len * Math.min(1, Math.sqrt(m / vmax));
        const cx = X((a + 0.5) * sl.du), cy = Y((b + 0.5) * sl.dv);
        const ux = du / m, uy = dv / m;
        const x1 = cx - ux * L2 / 2, y1 = cy - uy * L2 / 2, x2 = cx + ux * L2 / 2, y2 = cy + uy * L2 / 2;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        const hs = Math.min(5, L2 * 0.4);
        ctx.beginPath(); ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - ux * hs - uy * hs * 0.6, y2 - uy * hs + ux * hs * 0.6);
        ctx.lineTo(x2 - ux * hs + uy * hs * 0.6, y2 - uy * hs - ux * hs * 0.6);
        ctx.closePath(); ctx.fill();
      }
    void range;
  }

  function label(text, x, y, color) {
    ctx.font = '11.5px ' + css('--sans');
    ctx.fillStyle = color || css('--text');
    ctx.fillText(text, x, y);
  }

  function rect(x0, z0, x1, z1, v, fill, stroke, dash) {
    const { X, Y } = v;
    ctx.beginPath(); ctx.rect(X(x0), Y(z0), X(x1) - X(x0), Y(z1) - Y(z0));
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.setLineDash(dash || []); ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]); }
  }

  function drawPlanObjects(v, res) {
    const { p, X, Y, s } = v;
    const sel = api.selected();
    const alpha = res ? 0.35 : 0.85;
    const order = ['block', 'source', 'person', 'unit', 'opening'];
    const objs = [...p.objects].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
    for (const o of objs) {
      const isSel = sel && sel.id === o.id;
      const hi = isSel ? css('--accent') : null;
      if (o.type === 'block') {
        rect(o.x - o.w / 2, o.z - o.d / 2, o.x + o.w / 2, o.z + o.d / 2, v, res ? null : hexA(COL.block, 0.35), hi || COL.block);
        if (!res) label(o.name, X(o.x - o.w / 2) + 3, Y(o.z - o.d / 2) + 13, css('--muted'));
      } else if (o.type === 'source') {
        rect(o.x - o.w / 2, o.z - o.d / 2, o.x + o.w / 2, o.z + o.d / 2, v, hexA(COL.source, alpha * 0.6), hi || COL.source, o.solid ? null : [4, 3]);
        label(`${o.name}${o.heat ? ` ${o.heat} W` : ''}`, X(o.x + o.w / 2) + 3, Y(o.z) + 4, res ? '#111' : null);
      } else if (o.type === 'person') {
        const [pw] = personBox(o);
        ctx.beginPath(); ctx.arc(X(o.x), Y(o.z), pw / 2 * s, 0, Math.PI * 2);
        ctx.fillStyle = hexA(COL.person, alpha); ctx.fill();
        ctx.strokeStyle = hi || '#a8651f'; ctx.lineWidth = isSel ? 2.5 : 1.2; ctx.stroke();
      } else if (o.type === 'unit') drawUnit(o, v, isSel, res);
      else if (o.type === 'opening') drawOpening(o, v, isSel);
    }
  }

  function drawUnit(o, v, isSel, res) {
    const { X, Y, s, p } = v;
    const sp = unitSpec(o);
    const hi = isSel ? css('--accent') : COL.unit;
    const fill = hexA(COL.unit, res ? 0.25 : 0.3);
    ctx.lineWidth = isSel ? 2.5 : 1.5;
    if (o.kind === 'wall' || o.kind === 'ceiling') {
      const b = unitBox(o, p.room);
      rect(b[0], b[4], b[1], b[5], v, fill, hi);
      // ลูกศรทิศลมจ่าย
      const [fx, fz] = frontDir(o.rot);
      const cx = (b[0] + b[1]) / 2 + fx * (b[1] - b[0]) / 2, cz = (b[4] + b[5]) / 2 + fz * (b[5] - b[4]) / 2;
      arrow(X(cx), Y(cz), fx, fz, Math.max(18, 0.6 * s), hi);
      label(`${o.name} · ${KIND_SHORT(o.kind)}`, X(b[1]) + 4, Y(b[4]) + 11, res ? '#111' : null);
    } else if (o.kind === 'cassette') {
      const h = sp.body[0] / 2;
      rect(o.x - h, o.z - h, o.x + h, o.z + h, v, fill, hi);
      const r = Math.min(0.3, h * 0.55);
      rect(o.x - r, o.z - r, o.x + r, o.z + r, v, hexA(COL.ret, 0.35), COL.ret);
      for (const [fx, fz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) arrow(X(o.x + fx * h), Y(o.z + fz * h), fx, fz, Math.max(14, 0.4 * s), hi);
      label(`${o.name} · C`, X(o.x + h) + 4, Y(o.z - h) + 11, res ? '#111' : null);
    } else if (o.kind === 'cassette1') {
      // หน้ากาก W × D, ช่องจ่ายด้านหน้า, ลมกลับครึ่งหลัง
      const [pw, , pd] = sp.body;
      const along = o.rot % 180 === 0, sx = along ? pw : pd, sz = along ? pd : pw;
      rect(o.x - sx / 2, o.z - sz / 2, o.x + sx / 2, o.z + sz / 2, v, fill, hi);
      const [fx, fz] = frontDir(o.rot);
      const rOff = -pd * 0.22, rl = pw * 0.85, rd = pd * 0.42;
      const rx = o.x + fx * rOff, rz = o.z + fz * rOff, rsx = along ? rl : rd, rsz = along ? rd : rl;
      rect(rx - rsx / 2, rz - rsz / 2, rx + rsx / 2, rz + rsz / 2, v, hexA(COL.ret, 0.35), COL.ret);
      arrow(X(o.x + fx * sx / 2), Y(o.z + fz * sz / 2), fx, fz, Math.max(16, 0.5 * s), hi);
      label(`${o.name} · C1`, X(o.x + sx / 2) + 4, Y(o.z - sz / 2) + 11, res ? '#111' : null);
    } else if (o.kind === 'duct') {
      // ตัวเครื่องซ่อนในฝ้า (เส้นประ) + ท่อไปหัวจ่าย
      const [bw, , bd] = sp.body;
      rect(o.x - bw / 2, o.z - bd / 2, o.x + bw / 2, o.z + bd / 2, v, null, hi, [5, 4]);
      ctx.setLineDash([3, 4]); ctx.strokeStyle = hexA(COL.unit, 0.7); ctx.lineWidth = 1;
      for (const q of [...o.diffusers, o.ret]) { ctx.beginPath(); ctx.moveTo(X(o.x), Y(o.z)); ctx.lineTo(X(q.x), Y(q.z)); ctx.stroke(); }
      ctx.setLineDash([]);
      const sel = api.selected();
      o.diffusers.forEach((q, n) => {
        const on = sel && sel.id === o.id && sel.sub === n;
        rect(q.x - q.w / 2, q.z - q.d / 2, q.x + q.w / 2, q.z + q.d / 2, v, fill, on ? css('--accent') : COL.unit);
        ctx.strokeStyle = COL.unit; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(X(q.x - q.w / 2), Y(q.z - q.d / 2)); ctx.lineTo(X(q.x + q.w / 2), Y(q.z + q.d / 2));
        ctx.moveTo(X(q.x + q.w / 2), Y(q.z - q.d / 2)); ctx.lineTo(X(q.x - q.w / 2), Y(q.z + q.d / 2)); ctx.stroke();
      });
      const r = o.ret, on = sel && sel.id === o.id && sel.sub === 'ret';
      rect(r.x - r.w / 2, r.z - r.d / 2, r.x + r.w / 2, r.z + r.d / 2, v, hexA(COL.ret, 0.35), on ? css('--accent') : COL.ret);
      ctx.strokeStyle = COL.ret; ctx.lineWidth = 1; ctx.beginPath();
      for (let t = 0.2; t < 1; t += 0.2) { ctx.moveTo(X(r.x - r.w / 2 + t * r.w), Y(r.z - r.d / 2)); ctx.lineTo(X(r.x - r.w / 2 + t * r.w), Y(r.z + r.d / 2)); }
      ctx.stroke();
      label(`${o.name} · D`, X(o.x + bw / 2) + 4, Y(o.z - bd / 2) + 11, res ? '#111' : null);
    }
  }

  function drawOpening(o, v, isSel) {
    const { X, Y, p } = v;
    const col = COL[o.kind] || COL.open;
    ctx.lineWidth = isSel ? 7 : 5;
    ctx.strokeStyle = isSel ? css('--accent') : col;
    const { w, d } = p.room;
    ctx.beginPath();
    if (o.face === 'ymax') {
      rect(o.pos - o.w / 2, o.y - o.h / 2, o.pos + o.w / 2, o.y + o.h / 2, v, hexA(col, 0.4), isSel ? css('--accent') : col);
      label(`${o.name}${o.flow ? ` ${o.flow} m³/h` : ''}`, X(o.pos + o.w / 2) + 4, Y(o.y) + 4);
      return;
    }
    const a0 = o.pos - o.w / 2, a1 = o.pos + o.w / 2;
    if (o.face === 'zmin') { ctx.moveTo(X(a0), Y(0)); ctx.lineTo(X(a1), Y(0)); }
    if (o.face === 'zmax') { ctx.moveTo(X(a0), Y(d)); ctx.lineTo(X(a1), Y(d)); }
    if (o.face === 'xmin') { ctx.moveTo(X(0), Y(a0)); ctx.lineTo(X(0), Y(a1)); }
    if (o.face === 'xmax') { ctx.moveTo(X(w), Y(a0)); ctx.lineTo(X(w), Y(a1)); }
    ctx.stroke();
    const lx = o.face === 'xmin' ? X(0) + 6 : o.face === 'xmax' ? X(w) - 90 : X(a1) + 4;
    const ly = o.face === 'zmin' ? Y(0) + 14 : o.face === 'zmax' ? Y(d) - 6 : Y(o.pos) + 4;
    label(`${o.name}${o.flow && o.kind !== 'open' ? ` ${o.flow} m³/h` : ''}`, lx, ly);
  }

  function drawSectionObjects(v) {
    const { p, plane, st, X, Y } = v;
    const H = p.room.h, pos = st.pos;
    ctx.lineWidth = 1.2;
    for (const o of p.objects) {
      let box = null;
      if (o.type === 'block' || o.type === 'source') box = [o.x - o.w / 2, o.x + o.w / 2, o.y, o.y + o.h, o.z - o.d / 2, o.z + o.d / 2];
      else if (o.type === 'person') { const [pw, pd, ph] = personBox(o); box = [o.x - pw / 2, o.x + pw / 2, 0, ph, o.z - pd / 2, o.z + pd / 2]; }
      else if (o.type === 'unit') box = unitBox(o, p.room);
      if (!box) continue;
      const cut = plane === 'x' ? pos >= box[0] && pos <= box[1] : pos >= box[4] && pos <= box[5];
      const a0 = plane === 'x' ? box[4] : box[0], a1 = plane === 'x' ? box[5] : box[1];
      ctx.beginPath(); ctx.rect(X(a0), Y(H - box[3]), X(a1) - X(a0), Y(H - box[2]) - Y(H - box[3]));
      if (cut) { ctx.fillStyle = 'rgba(60,70,80,.85)'; ctx.fill(); }
      else { ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(40,50,60,.6)'; ctx.stroke(); ctx.setLineDash([]); }
    }
    // แนวโซนผู้อยู่อาศัย
    ctx.setLineDash([6, 4]); ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1;
    for (const y of [p.sim.zoneHigh]) { ctx.beginPath(); ctx.moveTo(X(0), Y(H - y)); ctx.lineTo(X(v.A), Y(H - y)); ctx.stroke(); }
    ctx.setLineDash([]);
    label(L(`โซนผู้อยู่อาศัย ≤ ${p.sim.zoneHigh} ม.`, `Occupied zone ≤ ${p.sim.zoneHigh} m`), X(0) + 6, Y(H - p.sim.zoneHigh) - 5, '#fff');
  }

  function arrow(x, y, fx, fz, len, col) {
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 2;
    const x2 = x + fx * len, y2 = y + fz * len;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x2 + fx * 4, y2 + fz * 4);
    ctx.lineTo(x2 - fz * 4, y2 + fx * 4); ctx.lineTo(x2 + fz * 4, y2 - fx * 4); ctx.closePath(); ctx.fill();
  }

  /* ───────── เมาส์ ───────── */

  function world(e) {
    const r = canvas.getBoundingClientRect(), v = view();
    return { a: (e.clientX - r.left - v.ox) / v.s, b: (e.clientY - r.top - v.oy) / v.s, v };
  }

  function hit(a, b, v) {
    const p = v.p;
    const tol = 8 / v.s;
    const inR = (x0, z0, x1, z1) => a >= x0 - tol && a <= x1 + tol && b >= z0 - tol && b <= z1 + tol;
    const objs = [...p.objects].reverse();
    // ลำดับความสำคัญ: ช่องเปิด → หัวจ่ายของ duct → เครื่อง → คน → แหล่ง → เฟอร์นิเจอร์
    for (const o of objs) if (o.type === 'opening') {
      const { w, d } = p.room, a0 = o.pos - o.w / 2, a1 = o.pos + o.w / 2;
      if (o.face === 'ymax' && inR(o.pos - o.w / 2, o.y - o.h / 2, o.pos + o.w / 2, o.y + o.h / 2)) return { o };
      if (o.face === 'zmin' && inR(a0, 0, a1, 0)) return { o };
      if (o.face === 'zmax' && inR(a0, d, a1, d)) return { o };
      if (o.face === 'xmin' && inR(0, a0, 0, a1)) return { o };
      if (o.face === 'xmax' && inR(w, a0, w, a1)) return { o };
    }
    for (const o of objs) if (o.type === 'unit' && o.kind === 'duct') {
      for (let n = 0; n < o.diffusers.length; n++) { const q = o.diffusers[n]; if (inR(q.x - q.w / 2, q.z - q.d / 2, q.x + q.w / 2, q.z + q.d / 2)) return { o, sub: n }; }
      const r = o.ret;
      if (inR(r.x - r.w / 2, r.z - r.d / 2, r.x + r.w / 2, r.z + r.d / 2)) return { o, sub: 'ret' };
    }
    for (const o of objs) if (o.type === 'unit') {
      const sp = unitSpec(o);
      let bx;
      if (o.kind === 'cassette') { const h = sp.body[0] / 2; bx = [o.x - h, o.z - h, o.x + h, o.z + h]; }
      else if (o.kind === 'cassette1') { const al = o.rot % 180 === 0, sx = (al ? sp.body[0] : sp.body[2]) / 2, sz = (al ? sp.body[2] : sp.body[0]) / 2; bx = [o.x - sx, o.z - sz, o.x + sx, o.z + sz]; }
      else if (o.kind === 'duct') bx = [o.x - sp.body[0] / 2, o.z - sp.body[2] / 2, o.x + sp.body[0] / 2, o.z + sp.body[2] / 2];
      else { const b = unitBox(o, p.room); bx = [b[0], b[4], b[1], b[5]]; }
      if (inR(...bx)) return { o };
    }
    for (const o of objs) if (o.type === 'person') { if (Math.hypot(a - o.x, b - o.z) < personBox(o)[0] / 2 + tol) return { o }; }
    for (const t of ['source', 'block']) for (const o of objs) if (o.type === t && inR(o.x - o.w / 2, o.z - o.d / 2, o.x + o.w / 2, o.z + o.d / 2)) return { o };
    return null;
  }

  const snap = (x, e) => +(e.shiftKey ? x : Math.round(x / 0.05) * 0.05).toFixed(3);

  canvas.addEventListener('pointerdown', (e) => {
    const { a, b, v } = world(e);
    if (e.button === 1 || e.button === 2) { drag = { pan: true, x: e.clientX, y: e.clientY, px: panX, py: panY }; canvas.setPointerCapture(e.pointerId); return; }
    if (v.st.results || v.plane !== 'y') return;
    const h = hit(a, b, v);
    api.select(h ? h.o.id : null, h?.sub);
    if (h) {
      const ref = h.sub === undefined ? h.o : h.sub === 'ret' ? h.o.ret : h.o.diffusers[h.sub];
      const ax = h.o.type === 'opening' ? null : [ref.x - a, ref.z - b];
      drag = { o: h.o, sub: h.sub, ax, moved: false };
      canvas.setPointerCapture(e.pointerId);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const { a, b, v } = world(e);
    if (drag?.pan) { panX = drag.px + e.clientX - drag.x; panY = drag.py + e.clientY - drag.y; draw(); return; }
    if (drag?.o) {
      const o = drag.o, room = v.p.room;
      if (o.type === 'opening') {
        if (o.face === 'ymax') api.move(o.id, { pos: snap(a, e), y: snap(b, e) });
        else {
          // ลากไปผนังที่ใกล้ที่สุด
          const dd = { zmin: Math.abs(b), zmax: Math.abs(b - room.d), xmin: Math.abs(a), xmax: Math.abs(a - room.w) };
          const face = Object.entries(dd).sort((x, y) => x[1] - y[1])[0][0];
          const along = face === 'zmin' || face === 'zmax' ? a : b, len = face === 'zmin' || face === 'zmax' ? room.w : room.d;
          api.move(o.id, { face, pos: Math.max(o.w / 2, Math.min(len - o.w / 2, snap(along, e))) });
        }
      } else {
        const x = snap(a + drag.ax[0], e), z = snap(b + drag.ax[1], e);
        if (drag.sub === undefined) api.move(o.id, { x, z });
        else api.moveSub(o.id, drag.sub, { x, z });
      }
      drag.moved = true;
      return;
    }
    api.hover(v.st.results ? { a, b, v, e } : null);
    const h = !v.st.results && v.plane === 'y' ? hit(a, b, v) : null;
    canvas.style.cursor = h ? 'move' : 'default';
    void hover;
  });
  const end = (e) => {
    if (drag?.o && drag.moved) api.commit();
    drag = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* ไม่ได้จับไว้ */ }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => api.hover(null));
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const v0 = view();
    const k = Math.exp(-e.deltaY * 0.0015);
    const nz = Math.max(0.3, Math.min(8, zoom * k));
    const a = (mx - v0.ox) / v0.s, b = (my - v0.oy) / v0.s;
    zoom = nz;
    const v1 = view();
    panX += mx - (v1.ox + a * v1.s); panY += my - (v1.oy + b * v1.s);
    draw();
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => {
    const { a, b, v } = world(e);
    if (!hit(a, b, v)) { zoom = 1; panX = panY = 0; draw(); }
  });

  /** ค่าที่ตำแหน่งเมาส์ (ภาพผลลัพธ์) */
  function probeAt(a, b, v) {
    const res = api.result();
    if (!res) return null;
    const { p, plane, st } = v;
    if (a < 0 || b < 0 || a > v.A || b > v.B) return null;
    let x, y, z;
    if (plane === 'y') { x = a; z = b; y = st.pos; }
    else if (plane === 'x') { z = a; y = p.room.h - b; x = st.pos; }
    else { x = a; y = p.room.h - b; z = st.pos; }
    const out = { x, y, z };
    for (const k of Object.keys(IFIELDS)) out[k] = probe(res, k, x, y, z);
    return out;
  }

  new ResizeObserver(resize).observe(canvas);
  return { draw, resize, probeAt, resetView() { zoom = 1; panX = panY = 0; draw(); } };
}

const KIND_SHORT = (k) => ({ wall: 'W', cassette: 'C', cassette1: 'C1', ceiling: 'S', duct: 'D' }[k]);

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

export { COL };
