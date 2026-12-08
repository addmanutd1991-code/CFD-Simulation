/*
 * app.js — หน้าจอหลักของโหมด Indoor (จำลองอากาศภายในห้อง: ความเร็วลม อุณหภูมิ PM2.5 CO2)
 * แยกจากโหมด Outdoor ทั้งหมด: โปรเจกต์ ไฟล์บันทึก ที่เก็บในเบราว์เซอร์ และตัวคำนวณเป็นของตัวเอง
 */

import { L, getLang, setLang } from '../i18n.js';
import { cssGradient } from '../colormap.js';
import { KINDS, KIND_INFO, MODELS, modelsOf, getModel, ACTIVITY, angleRange, fanSteps, capTemps } from './catalog.js';
import {
  newProject, makeObject, normalizeObject, unitSpec, unitChecks, validate, sizing, suggestModel, PRESETS, parseProject, FACES, faceLabel,
} from './scene.js';
import { autoCell } from './mesh.js';
import { IFIELDS, fieldRange } from './fieldmap.js';
import { createPlan } from './plan.js';
import { createView3D } from './view3d.js';
import { createIndoorEngine } from './engine.js';
import { guideHTML } from './guide.js';

const STORE = 'indoor-cfd-project';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '–');

/* ───────── สถานะ ───────── */

let project = load() || PRESETS[0].build();
let sel = null;              // {id, sub}
let page = 'model';
let viewMode = '2d';
let sideTab = 'obj';
let result = null;           // {report, fields, grid, snap}
let running = false;
const vs = { field: 'V', plane: 'y', pos: { y: 1.1, x: 0, z: 0 }, arrows: true };
const undo = [], redo = [];
let lastSnap = JSON.stringify(project);

function load() {
  try {
    const t = localStorage.getItem(STORE);
    return t ? parseProject(t) : null;
  } catch { return null; }
}
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(project)); } catch { /* เต็ม/ถูกบล็อก */ }
}

/** บันทึกจุดเลิกทำ — เรียกหลังแก้ไขเสร็จหนึ่งครั้ง */
function commit() {
  const s = JSON.stringify(project);
  if (s === lastSnap) return;
  undo.push(lastSnap); if (undo.length > 100) undo.shift();
  redo.length = 0;
  lastSnap = s;
  save();
  if (result) result.stale = true;
  refresh();
}
function restore(s) {
  project = parseProject(s);
  lastSnap = s;
  if (sel && !project.objects.some(o => o.id === sel.id)) sel = null;
  save(); if (result) result.stale = true;
  refresh(true);
}

const objById = (id) => project.objects.find(o => o.id === id);

/* ───────── ภาษา / ธีม ───────── */

function applyStaticLang() {
  document.documentElement.lang = getLang();
  document.querySelectorAll('[data-en]').forEach(el => {
    if (el.dataset.th === undefined) el.dataset.th = el.textContent;
    el.textContent = getLang() === 'en' ? el.dataset.en : el.dataset.th;
  });
  document.querySelectorAll('[data-en-title]').forEach(el => {
    if (el.dataset.thTitle === undefined) el.dataset.thTitle = el.title;
    el.title = getLang() === 'en' ? el.dataset.enTitle : el.dataset.thTitle;
  });
  $('lang-chip').textContent = getLang() === 'en' ? 'EN' : 'TH';
  document.querySelectorAll('#seg-lang button').forEach(b => b.classList.toggle('on', b.dataset.v === getLang()));
  document.title = 'Indoor Air CFD — ' + L('จำลองอากาศภายในห้อง', 'Indoor air simulation');
}
function themePref() { try { return localStorage.getItem('cfd-theme') || 'system'; } catch { return 'system'; } }
function applyTheme(t) {
  try { localStorage.setItem('cfd-theme', t); } catch { /* ถูกบล็อก */ }
  const light = t === 'light' || (t === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
  document.querySelectorAll('#seg-theme button').forEach(b => b.classList.toggle('on', b.dataset.v === t));
  plan?.draw(); if (viewMode === '3d') v3d?.rebuild();
}

/* ───────── ภาพ ───────── */

const viewState = () => ({ results: page === 'results' && !!result, field: vs.field, plane: vs.plane, pos: vs.pos[vs.plane], arrows: vs.arrows });
const api = {
  project: () => project,
  view: viewState,
  result: () => result,
  selected: () => sel,
  select(id, sub) { sel = id == null ? null : { id, sub }; if (id != null) sideTab = 'obj'; refresh(); },
  move(id, patch) { Object.assign(objById(id), patch); plan.draw(); renderSide(); },
  moveSub(id, sub, patch) {
    const o = objById(id);
    Object.assign(sub === 'ret' ? o.ret : o.diffusers[sub], patch);
    plan.draw();
  },
  commit,
  hover(h) {
    const el = $('probe');
    if (!h || !result) { el.hidden = true; return; }
    const v = plan.probeAt(h.a, h.b, h.v);
    if (!v || !Number.isFinite(v.T)) { el.hidden = true; return; }
    el.hidden = false;
    el.textContent = `x ${v.x.toFixed(2)}  y ${v.y.toFixed(2)}  z ${v.z.toFixed(2)} m\n`
      + `${L('ความเร็ว', 'Speed')} ${v.V.toFixed(2)} m/s\nT ${v.T.toFixed(1)} °C\nCO2 ${v.C.toFixed(0)} ppm\nPM2.5 ${v.P.toFixed(1)} µg/m³`;
    const r = $('stage').getBoundingClientRect();
    el.style.left = Math.min(r.width - 200, h.e.clientX - r.left + 14) + 'px';
    el.style.top = Math.min(r.height - 110, h.e.clientY - r.top + 14) + 'px';
  },
};
const plan = createPlan($('plan'), api);
let v3d = null;
function ensure3D() {
  if (!v3d) v3d = createView3D($('three'), api);
  return v3d;
}

/* ───────── วาดใหม่ทั้งหมด ───────── */

function refresh(rebuild3d = true) {
  $('proj-name').value = project.name;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.page === page));
  $('tab-results').disabled = !result;
  $('guide').hidden = page !== 'guide';
  $('res-ctl').hidden = !(page === 'results' && result);
  $('legend').hidden = !(page === 'results' && result);
  $('side-res').hidden = !result;
  $('tools').style.visibility = page === 'model' ? 'visible' : 'hidden';
  document.querySelectorAll('#seg-view button').forEach(b => b.classList.toggle('on', b.dataset.v === viewMode));
  $('plan').hidden = viewMode !== '2d';
  $('three').hidden = viewMode !== '3d';
  $('btn-undo').disabled = !undo.length; $('btn-redo').disabled = !redo.length;
  updateResCtl();
  plan.draw();
  if (viewMode === '3d' && rebuild3d) ensure3D().rebuild();
  renderSide();
  updateHint();
  updateStatus();
}

function updateHint() {
  const h = $('hint');
  if (page === 'results' && result) {
    h.textContent = result.stale
      ? L('⚠ แบบจำลองถูกแก้ไขหลังคำนวณ — ผลนี้เป็นของแบบเดิม กด คำนวณ ใหม่', '⚠ Model changed after this run — results belong to the previous model. Run again')
      : L('เลื่อนเมาส์บนภาพเพื่ออ่านค่า · เลือกตัวแปรและระนาบด้านบน', 'Hover to read values · choose the variable and plane above');
  } else if (viewMode === '2d') {
    h.textContent = L('เพิ่มวัตถุจากแถบซ้าย · ลากเพื่อย้าย (กด Shift ไม่ดูดกริด 5 ซม.) · R หมุน · Del ลบ · ล้อเมาส์ซูม',
      'Add objects from the left bar · drag to move (Shift = no 5 cm snap) · R rotate · Del delete · wheel to zoom');
  } else h.textContent = L('ลากซ้าย = หมุน · ลากขวา = เลื่อน · ล้อ = ซูม', 'Left-drag rotate · right-drag pan · wheel zoom');
  h.hidden = page === 'guide';
}

function updateStatus() {
  const r = project.room;
  const cell = project.sim.cell > 0 ? project.sim.cell : autoCell(r);
  const n = Math.round(r.w / cell) * Math.round(r.d / cell) * Math.round(r.h / cell);
  const cnt = (t) => project.objects.filter(o => o.type === t).length;
  $('status').innerHTML = [
    `<span>${L('ห้อง', 'Room')} ${r.w} × ${r.d} × ${r.h} m · ${(r.w * r.d * r.h).toFixed(1)} m³</span>`,
    `<span>${L('เครื่อง', 'Units')} ${cnt('unit')} · ${L('คน', 'People')} ${cnt('person')} · ${L('แหล่ง', 'Sources')} ${cnt('source')} · ${L('ช่องเปิด', 'Openings')} ${cnt('opening')}</span>`,
    `<span>${L('เซลล์', 'Cell')} ${cell.toFixed(2)} m ≈ ${n.toLocaleString()} ${L('เซลล์', 'cells')}</span>`,
    result ? `<span>${L('ผลล่าสุด', 'Last run')} ${(result.report.wallMs / 1000).toFixed(0)} s${result.stale ? ' · ' + L('ล้าสมัย', 'stale') : ''}</span>` : '',
  ].join('');
}

function updateResCtl() {
  if (!(page === 'results' && result)) return;
  $('sel-field').value = vs.field; $('sel-plane').value = vs.plane;
  const r = project.room, max = vs.plane === 'y' ? r.h : vs.plane === 'x' ? r.w : r.d;
  const rng = $('rng-pos');
  rng.max = max; rng.step = 0.01; rng.value = vs.pos[vs.plane];
  $('pos-val').textContent = `${vs.plane === 'y' ? 'y' : vs.plane} = ${(+vs.pos[vs.plane]).toFixed(2)} m`;
  $('chk-arrows').checked = vs.arrows;
  const f = IFIELDS[vs.field], range = fieldRange(vs.field, result, result.snap);
  $('lg-name').textContent = f.label; $('lg-unit').textContent = f.unit;
  $('lg-bar').style.background = cssGradient();
  const n = 5;
  $('lg-scale').innerHTML = Array.from({ length: n + 1 }, (_, i) => `<span>${(range[0] + (range[1] - range[0]) * i / n).toFixed(f.digits === 0 ? 0 : Math.max(1, f.digits - (range[1] > 50 ? 1 : 0)))}</span>`).join('');
}

/* ───────── แผงขวา ───────── */

function renderSide() {
  document.querySelectorAll('#side-tabs button').forEach(b => b.classList.toggle('on', b.dataset.side === sideTab));
  const body = $('side-body');
  const scroll = body.scrollTop;
  body.innerHTML = '';
  if (sideTab === 'obj') sideObject(body);
  else if (sideTab === 'room') sideRoom(body);
  else if (sideTab === 'sim') sideSim(body);
  else if (sideTab === 'res') sideResults(body);
  body.scrollTop = scroll;
}

function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }

function section(parent, title, extra = '') {
  const s = el(`<div class="sec"><h3>${title}<span class="spacer"></span>${extra}</h3></div>`);
  parent.appendChild(s);
  return s;
}

/**
 * แถวกรอกค่า — opts: {type 'number'|'select'|'check'|'text', unit, step, min, max, options [[v, label]], note, placeholder}
 * set(v) ถูกเรียกเมื่อค่าเปลี่ยน (แล้ว commit)
 */
function field(parent, label, value, set, opts = {}) {
  const row = el(`<label class="row${opts.wide ? ' wide' : ''}"><span>${label}${opts.note ? `<small>${opts.note}</small>` : ''}</span><div class="unit"></div></label>`);
  const box = row.querySelector('.unit');
  let inp;
  if (opts.type === 'select') {
    inp = document.createElement('select');
    for (const [v, t] of opts.options) { const o = document.createElement('option'); o.value = v; o.textContent = t; inp.appendChild(o); }
    inp.value = String(value);
    inp.addEventListener('change', () => { set(inp.value); commit(); });
  } else if (opts.type === 'check') {
    inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = !!value;
    inp.addEventListener('change', () => { set(inp.checked); commit(); });
  } else {
    inp = document.createElement('input');
    inp.type = opts.type === 'text' ? 'text' : 'number';
    if (opts.step) inp.step = opts.step;
    if (opts.min !== undefined) inp.min = opts.min;
    if (opts.max !== undefined) inp.max = opts.max;
    if (opts.placeholder !== undefined) inp.placeholder = opts.placeholder;
    inp.value = typeof value === 'number' ? +value.toFixed(4) : value ?? '';
    inp.addEventListener('change', () => {
      if (inp.type === 'number') {
        if (inp.value === '' && opts.allowEmpty) { set(null); commit(); return; }
        let v = +inp.value;
        if (!Number.isFinite(v)) { inp.value = value ?? ''; return; }
        if (opts.min !== undefined) v = Math.max(+opts.min, v);
        if (opts.max !== undefined) v = Math.min(+opts.max, v);
        set(v);
      } else set(inp.value);
      commit();
    });
  }
  box.appendChild(inp);
  if (opts.unit) { const i = document.createElement('i'); i.textContent = opts.unit; box.appendChild(i); }
  parent.appendChild(row);
  return inp;
}

const note = (parent, html, cls = '') => parent.appendChild(el(`<p class="note ${cls}">${html}</p>`));

const TYPE_LABEL = () => ({
  unit: L('เครื่องปรับอากาศ', 'Indoor unit'), person: L('คน', 'Person'), source: L('แหล่งความร้อน/มลพิษ', 'Heat / pollutant source'),
  block: L('เฟอร์นิเจอร์/สิ่งกีดขวาง', 'Furniture / obstacle'), opening: L('ช่องเปิด/พัดลม', 'Opening / fan'),
});
const DOT = { unit: '#4fc3f7', person: '#f0a04b', source: '#ef6b5b', block: '#8a9aa8', opening: '#3fbf7f' };

function sideObject(body) {
  const o = sel ? objById(sel.id) : null;
  if (!o) {
    const s = section(body, L('วัตถุในห้อง', 'Objects in the room'));
    if (!project.objects.length) note(s, L('ยังไม่มีวัตถุ — เพิ่มเครื่องปรับอากาศ คน แหล่งความร้อน และช่องเปิด จากแถบเครื่องมือด้านซ้าย', 'No objects yet — add indoor units, people, sources and openings from the left toolbar'));
    const list = el('<div class="list"></div>');
    for (const t of ['unit', 'opening', 'person', 'source', 'block']) {
      for (const q of project.objects.filter(x => x.type === t)) {
        const b = el(`<button><span class="dot" style="background:${DOT[t]}"></span><span>${esc(q.name)}</span><span class="spacer"></span>${q.type === 'unit' ? `<span class="chip">${KIND_INFO[q.kind].short}</span>` : t === 'opening' ? `<span class="chip">${q.kind}</span>` : ''}</button>`);
        b.onclick = () => api.select(q.id);
        list.appendChild(b);
      }
    }
    s.appendChild(list);
    const v = validate(project);
    if (v.errors.length || v.warns.length) {
      const c = section(body, L('ตรวจแบบ', 'Model check'));
      v.errors.forEach(t => note(c, '✖ ' + esc(t), 'err'));
      v.warns.forEach(t => note(c, '⚠ ' + esc(t), 'warn'));
    }
    return;
  }
  const head = el(`<div class="obj-head"><span class="dot" style="width:12px;height:12px;border-radius:4px;background:${DOT[o.type]}"></span><input value="${esc(o.name)}"></div>`);
  head.querySelector('input').addEventListener('change', (e) => { o.name = e.target.value || o.name; commit(); });
  body.appendChild(head);
  note(body, TYPE_LABEL()[o.type]);
  const num = (s, label, key, unit, opts = {}) => field(s, label, o[key], v => { o[key] = v; normalizeObject(o); }, { unit, step: 0.05, ...opts });
  if (o.type === 'unit') sideUnit(body, o, num);
  else if (o.type === 'person') {
    const s = section(body, L('ตำแหน่ง', 'Position'));
    num(s, 'X', 'x', 'm'); num(s, 'Z', 'z', 'm');
    const a = section(body, L('กิจกรรม', 'Activity'));
    field(a, L('ท่าทาง', 'Posture'), o.posture, v => { o.posture = v; }, { type: 'select', options: [['sit', L('นั่ง', 'Seated')], ['stand', L('ยืน', 'Standing')]] });
    field(a, L('กิจกรรม', 'Activity'), o.activity, v => { o.activity = v; }, { type: 'select', wide: true, options: Object.entries(ACTIVITY).map(([k, x]) => [k, `${x.label} (${x.met} met)`]) });
    const act = ACTIVITY[o.activity];
    note(a, L(`ความร้อนสัมผัส ${act.heat} W · CO2 ${act.co2} L/h (ปล่อยรอบศีรษะ)`, `Sensible heat ${act.heat} W · CO2 ${act.co2} L/h (released around the head)`));
  } else if (o.type === 'source') {
    const s = section(body, L('ตำแหน่งและขนาด', 'Position and size'));
    num(s, 'X', 'x', 'm'); num(s, 'Z', 'z', 'm'); num(s, L('ระดับล่าง Y', 'Bottom Y'), 'y', 'm', { min: 0 });
    num(s, L('กว้าง (X)', 'Width (X)'), 'w', 'm', { min: 0.05 }); num(s, L('ลึก (Z)', 'Depth (Z)'), 'd', 'm', { min: 0.05 }); num(s, L('สูง', 'Height'), 'h', 'm', { min: 0.05 });
    const e = section(body, L('การปล่อย', 'Emission'));
    num(e, L('ความร้อน', 'Heat'), 'heat', 'W', { step: 10, min: 0 });
    num(e, 'PM2.5', 'pm', 'mg/h', { step: 0.1, min: 0, note: L('เช่น เครื่องพิมพ์เลเซอร์ ~0.1–1, ทอด/ย่าง 5–50', 'e.g. laser printer ~0.1–1, frying 5–50') });
    num(e, 'CO2', 'co2', 'L/h', { step: 1, min: 0, note: L('เช่น เตาแก๊สเล็ก ~100–300', 'e.g. small gas stove ~100–300') });
    field(e, L('ทึบ (ลมผ่านไม่ได้)', 'Solid (blocks air)'), o.solid, v => { o.solid = v; }, { type: 'check' });
  } else if (o.type === 'block') {
    const s = section(body, L('ตำแหน่งและขนาด', 'Position and size'));
    num(s, 'X', 'x', 'm'); num(s, 'Z', 'z', 'm'); num(s, L('ระดับล่าง Y', 'Bottom Y'), 'y', 'm', { min: 0 });
    num(s, L('กว้าง (X)', 'Width (X)'), 'w', 'm', { min: 0.05 }); num(s, L('ลึก (Z)', 'Depth (Z)'), 'd', 'm', { min: 0.05 }); num(s, L('สูง', 'Height'), 'h', 'm', { min: 0.05 });
  } else if (o.type === 'opening') {
    const s = section(body, L('ชนิด', 'Type'));
    field(s, L('ชนิด', 'Type'), o.kind, v => { o.kind = v; if (v !== 'open' && !o.flow) o.flow = 100; }, {
      type: 'select', wide: true, options: [['open', L('ช่องเปิด / ใต้ประตู (ความดันบรรยากาศ)', 'Opening / door gap (atmospheric)')],
        ['supply', L('พัดลมเติมอากาศ (Fresh air)', 'Fresh-air supply fan')], ['exhaust', L('พัดลมดูดอากาศทิ้ง', 'Exhaust fan')]],
    });
    if (o.kind !== 'open') num(s, L('อัตราลม', 'Airflow'), 'flow', 'm³/h', { step: 10, min: 0 });
    if (o.kind === 'supply') num(s, L('ฟิลเตอร์ PM2.5', 'PM2.5 filter'), 'filter', '%', { step: 5, min: 0, max: 99.97, note: L('MERV 13 ≈ 50–75 %, HEPA ≈ 99.97 %', 'MERV 13 ≈ 50–75 %, HEPA ≈ 99.97 %') });
    if (o.kind === 'open') note(s, L('อากาศไหลเข้า-ออกตามความดันและแรงลอยตัว อากาศที่เข้ามีอุณหภูมิ CO2 และ PM2.5 เท่าภายนอก', 'Air flows in/out by pressure and buoyancy; incoming air has the outdoor temperature, CO2 and PM2.5'));
    const g = section(body, L('ตำแหน่ง', 'Location'));
    field(g, L('ผนัง/ฝ้า', 'Wall / ceiling'), o.face, v => { o.face = v; }, { type: 'select', wide: true, options: FACES.map(f => [f, faceLabel(f)]) });
    if (o.face === 'ymax') {
      num(g, 'X', 'pos', 'm'); num(g, 'Z', 'y', 'm');
      num(g, L('กว้าง (X)', 'Width (X)'), 'w', 'm', { min: 0.05 }); num(g, L('ลึก (Z)', 'Depth (Z)'), 'h', 'm', { min: 0.02 });
    } else {
      num(g, L('ตำแหน่งตามแนวผนัง', 'Position along wall'), 'pos', 'm');
      num(g, L('ความสูงกึ่งกลาง', 'Centre height'), 'y', 'm', { min: 0 });
      num(g, L('กว้าง', 'Width'), 'w', 'm', { min: 0.05 }); num(g, L('สูง', 'Height'), 'h', 'm', { min: 0.01 });
      note(g, L('ช่องใต้ประตู: สูง 0.02 ม. ที่ความสูง 0.01 ม. (กริดจะปัดเป็นอย่างน้อยหนึ่งเซลล์)', 'Door gap: 0.02 m high at 0.01 m (the grid rounds up to at least one cell)'));
    }
  }
  const act = el(`<div style="display:flex;gap:6px;margin-top:8px"><button class="btn sm" data-a="dup">${L('ทำสำเนา', 'Duplicate')}</button><button class="btn sm danger" data-a="del">${L('ลบ', 'Delete')}</button><span class="spacer"></span><button class="btn sm" data-a="done">${L('เสร็จ', 'Done')}</button></div>`);
  act.querySelector('[data-a=dup]').onclick = duplicate;
  act.querySelector('[data-a=del]').onclick = removeSel;
  act.querySelector('[data-a=done]').onclick = () => api.select(null);
  body.appendChild(act);
}

function sideUnit(body, o, num) {
  const sp = unitSpec(o, project.site.tOut);
  const t = section(body, L('ประเภทและรุ่น', 'Type and model'));
  field(t, L('ประเภทเครื่อง', 'Unit type'), o.kind, v => {
    const fresh = makeObject(project, 'unit', { kind: v, x: o.x, z: o.z });
    Object.assign(o, { kind: v, model: fresh.model, angle: fresh.angle, fan: 'H', shr: null, diffusers: fresh.diffusers, ret: fresh.ret, filter: fresh.filter });
    if (v === 'wall' || v === 'ceiling') o.z = Math.max(o.z, sp.body[2] / 2);
  }, { type: 'select', wide: true, options: KINDS.map(k => [k, KIND_INFO[k].label]) });
  field(t, L('รุ่น', 'Model'), o.model, v => {
    const prev = getModel(o.model), next = getModel(v);
    o.model = v;
    const ra = angleRange(prev), rb = angleRange(next);
    if (prev?.series !== next?.series || ra.min !== rb.min || ra.max !== rb.max) o.angle = rb.def;
    if (!fanSteps(next).includes(o.fan)) o.fan = 'H';
  }, { type: 'select', wide: true, options: modelsOf(o.kind).map(m => [m.id, `${m.name} · ${m.kw} kW · ${m.btu.toLocaleString('en-US')} BTU/h`]) });
  const m = getModel(o.model);
  note(t, `${KIND_INFO[o.kind].note}${m?.generic ? '<br>' + L('รุ่นทั่วไป (Generic) — ขนาดและอัตราลมเป็นค่าประมาณ ควรเลือกรุ่นจริง Daikin', 'Generic model — size and airflow are typical values; prefer a real Daikin model') : ''}`);
  if (m && !m.generic) modelSheet(body, m, sp);
  field(t, L('เปิดเครื่อง', 'Running'), o.on, v => { o.on = v; }, { type: 'check' });
  const g = section(body, L('ตำแหน่ง', 'Position'));
  num(g, 'X', 'x', 'm'); num(g, 'Z', 'z', 'm');
  if (o.kind === 'wall' || o.kind === 'ceiling' || o.kind === 'cassette1') {
    field(g, L('ทิศหน้าเครื่อง', 'Facing'), o.rot, v => { o.rot = +v; }, {
      type: 'select', options: [[0, L('ใต้ (ลง)', 'South (down)')], [90, L('ตะวันออก (ขวา)', 'East (right)')], [180, L('เหนือ (ขึ้น)', 'North (up)')], [270, L('ตะวันตก (ซ้าย)', 'West (left)')]],
    });
  }
  if (o.kind === 'wall') num(g, L('ระดับใต้เครื่อง', 'Unit bottom height'), 'elev', 'm', { min: 0.5 });
  if (o.kind === 'duct') {
    note(g, L('X, Z = ตำแหน่งตัวเครื่องเหนือฝ้า (ใช้แสดงผลเท่านั้น) — ลากหัวจ่าย/หน้ากากลมกลับบนแปลนได้', 'X, Z = unit position above the ceiling (display only) — drag diffusers / return grille on the plan'));
    const d = section(body, L('หัวจ่ายลม (บนฝ้า)', 'Supply diffusers (ceiling)'), `<button class="btn sm" id="add-diff">+ ${L('เพิ่ม', 'Add')}</button>`);
    d.appendChild(el(`<div class="diff-row small muted"><span>X</span><span>Z</span><span>${L('กว้าง', 'W')}</span><span>${L('ลึก', 'D')}</span><span></span></div>`));
    o.diffusers.forEach((q, n) => {
      const r = el(`<div class="diff-row"><input type="number" step="0.05" value="${+q.x.toFixed(3)}"><input type="number" step="0.05" value="${+q.z.toFixed(3)}"><input type="number" step="0.05" value="${+q.w.toFixed(3)}"><input type="number" step="0.05" value="${+q.d.toFixed(3)}"><button title="${L('ลบ', 'Remove')}">✕</button></div>`);
      const ins = r.querySelectorAll('input');
      ['x', 'z', 'w', 'd'].forEach((k, i) => ins[i].addEventListener('change', () => { q[k] = +ins[i].value; normalizeObject(o); commit(); }));
      r.querySelector('button').onclick = () => { o.diffusers.splice(n, 1); commit(); };
      d.appendChild(r);
    });
    d.querySelector('#add-diff').onclick = () => { const l = o.diffusers.at(-1) || { x: o.x, z: o.z, w: 0.6, d: 0.6 }; o.diffusers.push({ ...l, x: Math.min(project.room.w - 0.4, l.x + 1) }); commit(); };
    const r = section(body, L('หน้ากากลมกลับ (บนฝ้า)', 'Return grille (ceiling)'));
    for (const [k, lab] of [['x', 'X'], ['z', 'Z'], ['w', L('กว้าง', 'Width')], ['d', L('ลึก', 'Depth')]])
      field(r, lab, o.ret[k], v => { o.ret[k] = v; }, { unit: 'm', step: 0.05 });
  }
  const a = section(body, L('ลมและความเย็น', 'Airflow and cooling'));
  const ar = angleRange(m);
  num(a, L('มุมลมจ่าย (ต่ำกว่าแนวนอน)', 'Discharge angle (below horizontal)'), 'angle', '°', {
      step: 5, min: 0, max: 80,
      note: o.kind === 'duct' ? L('ตามหัวจ่ายลม', 'per diffuser')
        : `${L('ผู้ผลิต', 'maker')} ${ar.min}°–${ar.max}° · ${L('ค่าเริ่มต้น', 'default')} ${ar.def}°${ar.src === 'ref' ? ' · ' + L('ค่าอ้างอิง', 'reference') : ar.src === 'gen' ? '' : ' · ' + L('ตามเอกสาร', 'data book')}`,
    });
  if (m.fan.length > 1) {
    const st = fanSteps(m);
    field(a, L('ระดับพัดลม', 'Fan speed'), o.fan, v => { o.fan = v; }, { type: 'select', options: st.map((k, i) => [k, `${k} · ${m.fan[i]} m³/min`]) });
  }
  field(a, L('อัตราลม', 'Airflow'), o.cmm, v => { o.cmm = v; normalizeObject(o); }, { unit: 'm³/min', step: 0.5, allowEmpty: true, placeholder: `${unitSpec({ ...o, cmm: null }).cmm} (${L('ตามรุ่น', 'model')})` });
  field(a, L('ความสามารถทำความเย็น', 'Cooling capacity'), o.kw, v => { o.kw = v; normalizeObject(o); }, { unit: 'kW', step: 0.1, allowEmpty: true, placeholder: `${m.kw} (${L('ตามรุ่น', 'model')})` });
  field(a, 'SHR', o.shr, v => { o.shr = v; normalizeObject(o); }, {
    step: 0.01, min: 0.5, max: 1, allowEmpty: true, placeholder: `${(m.shr ?? 0.75).toFixed(2)} (${m.shr ? L('ตามรุ่น', 'model') : L('ทั่วไป', 'typical')})`,
    note: L('สัดส่วนความเย็นสัมผัส (ส่วนที่ลดอุณหภูมิ) — รุ่นจริง = SHC/TC ที่ 27 °CDB/19 °CWB', 'Sensible heat ratio — real models: SHC/TC at 27 °CDB/19 °CWB'),
  });
  num(a, L('ตั้งอุณหภูมิ', 'Setpoint'), 'setpoint', '°C', { step: 0.5, min: 16, max: 32, note: L('วัดที่ลมกลับ', 'Measured at the return') });
  num(a, L('ฟิลเตอร์ PM2.5', 'PM2.5 filter'), 'filter', '%', { step: 5, min: 0, max: 99.97, note: L('ฟิลเตอร์ธรรมดา ~10–30 %, PM2.5 filter ~50–90 %', 'Standard mesh ~10–30 %, PM2.5 filter ~50–90 %') });
  if (o.kind === 'duct') num(a, 'Fresh air', 'oa', 'm³/h', { step: 10, min: 0, note: L('ดึงอากาศภายนอกผสมก่อนเข้าคอยล์ (ห้องต้องมีช่องระบาย)', 'Outdoor air mixed before the coil (room needs a relief path)') });
  note(a, L(`อัตราลม ${(sp.q * 3600).toFixed(0)} m³/h · ความเย็นสัมผัส ${(sp.sens / 1000).toFixed(2)} kW`, `Airflow ${(sp.q * 3600).toFixed(0)} m³/h · sensible cooling ${(sp.sens / 1000).toFixed(2)} kW`)
    + (sp.vOut ? L(` · ความเร็วลมหน้าช่องจ่าย ≈ ${sp.vOut.toFixed(1)} m/s`, ` · outlet face velocity ≈ ${sp.vOut.toFixed(1)} m/s`) : ''));
  for (const w of unitChecks(o, project.room, project.site.tOut)) note(a, w, 'warn');
  // Sizing รายเครื่อง: ภาระที่แบ่งให้ตามสัดส่วนความเย็นสัมผัส เทียบกับรุ่นในซีรีส์เดียวกัน
  const z = sizing(project);
  if (o.on && z.cap > 0 && !m.generic) {
    const need = z.load * sp.sens / z.cap * 1.1, sug = suggestModel(o, need, MODELS, project.site.tOut);
    const txt = L(`Sizing: ภาระที่เครื่องนี้รับ ≈ ${(z.load * sp.sens / z.cap / 1000).toFixed(2)} kW (เผื่อ 10 % = ${(need / 1000).toFixed(2)} kW) · ความเย็นสัมผัสเครื่อง ${(sp.sens / 1000).toFixed(2)} kW`,
      `Sizing: load share ≈ ${(z.load * sp.sens / z.cap / 1000).toFixed(2)} kW (+10 % = ${(need / 1000).toFixed(2)} kW) · unit sensible ${(sp.sens / 1000).toFixed(2)} kW`)
      + (sug && sug.id !== m.id ? L(` → แนะนำ ${sug.id} (${sug.kw} kW)`, ` → suggest ${sug.id} (${sug.kw} kW)`) : !sug ? L(' → รุ่นใหญ่สุดของซีรีส์ยังไม่พอ ควรเพิ่มจำนวนเครื่อง', ' → even the largest size is short; add units') : L(' → ขนาดเหมาะสม', ' → size OK'));
    note(a, txt, sug && sug.kw <= m.kw ? '' : 'warn');
  }
}

const sp0 = (sp) => sp.setpoint;

/** ตารางข้อมูลรุ่นตามเอกสารผู้ผลิต (ใช้ในการจำลอง) */
function modelSheet(body, m, sp) {
  const se = sp.series;
  const s = section(body, L('ข้อมูลรุ่น (Engineering Data)', 'Model data (Engineering Data)'));
  const dim = (a) => a ? `${a[1].toLocaleString('en-US')} × ${a[0].toLocaleString('en-US')} × ${a[2].toLocaleString('en-US')}` : '—';
  const st = fanSteps(m);
  const ar = angleRange(m);
  const rows = [
    [L('เอกสาร', 'Document'), `${se.doc}`],
    [L('ตัวเครื่อง W × H × D', 'Unit W × H × D'), `${dim(m.unit)} mm`],
    m.panel ? [L('หน้ากาก W × H × D', 'Panel W × H × D'), `${dim(m.panel)} mm`] : null,
    [L('ความเย็นรวม / สัมผัส', 'Total / sensible'), `${m.kw} / ${m.shc} kW · SHR ${m.shr.toFixed(2)}`],
    m.bf != null ? [L('Bypass factor คอยล์', 'Coil bypass factor'), `${m.bf}`] : null,
    m.moist != null ? [L('ความชื้นที่ดึงออก (ภาระแฝง)', 'Moisture removal (latent)'), `${m.moist} L/h · ≈ ${(m.moist * 2450 / 3600).toFixed(2)} kW`] : null,
    [L('อัตราลม', 'Airflow') + ` (${st.join('/')})`, `${m.fan.join(' / ')} m³/min`],
    m.esp != null ? [L('แรงดันสถิตภายนอก (มาตรฐาน)', 'Ext. static pressure (std)'), `${m.esp} Pa${m.espRange ? ` · ${L('ปรับได้', 'adjustable')} ${m.espRange[0]}–${m.espRange[1]} Pa` : ''}`] : null,
    m.outlet ? [L('ช่องลมจ่าย (ประมาณจากแบบ)', 'Supply outlet (approx. from drawing)'), `${m.kind === 'cassette' ? '4 × ' : ''}${m.outlet[0]} × ${m.outlet[1]} mm · ≈ ${sp.vOut.toFixed(1)} m/s`] : null,
    [L('มุมลมจ่าย ขณะทำความเย็น', 'Cooling discharge angle'), `${ar.min}°–${ar.max}° ${L('ต่ำกว่าแนวนอน', 'below horizontal')}${ar.src === 'ref' ? ' (' + L('อ้างอิง', 'reference') + ')' : ''}`
      + (m.flaps ? ` · ${m.flaps === 2 ? L('บานสวิงคู่', 'dual flaps') : L('บานสวิงเดี่ยว', 'single flap')}` : '')],
    se.swingLR ? [L('บานปรับซ้าย-ขวา', 'Left-right swing'), `±${se.swingLR}°${se.swingLRManual ? ' (' + L('ปรับด้วยมือ', 'manual') + ')' : ''}`] : null,
    se.ceilMax ? [L('ความสูงฝ้า', 'Ceiling height'), se.bigRe?.test(m.id)
      ? `≤ ${se.ceilStdL} ${L('ม. (มาตรฐาน)', 'm (std)')} · ≤ ${se.ceilMaxL} ${L('ม. (High ceiling)', 'm (high ceiling)')} — ${se.bigLabel}`
      : `≤ ${se.ceilStd} ${L('ม. (มาตรฐาน)', 'm (std)')} · ≤ ${se.ceilMax} ${L('ม. (High ceiling)', 'm (high ceiling)')}`] : null,
    se.clear ? [L('ระยะว่างที่ต้องเว้น', 'Required clearance'), [
      se.clear.wall ? L(`ห่างผนัง ≥ ${se.clear.wall} มม.`, `walls ≥ ${se.clear.wall} mm`) : '',
      se.clear.side ? L(`ด้านข้าง ≥ ${se.clear.side} มม.`, `sides ≥ ${se.clear.side} mm`) : '',
      se.clear.front ? L(`หน้าเครื่อง ≥ ${se.clear.front} มม.`, `front ≥ ${se.clear.front} mm`) : '',
      se.clear.top ? L(`ด้านบน ≥ ${se.clear.top} มม.`, `top ≥ ${se.clear.top} mm`) + (se.clear.topRec ? L(` (แนะนำ ${se.clear.topRec})`, ` (${se.clear.topRec} recommended)`) : '') : '',
    ].filter(Boolean).join(' · ')] : null,
    se.minH ? [L('ระดับติดตั้งจากพื้น', 'Install height'), `≥ ${se.minH} ${L('ม.', 'm')}`] : null,
    m.capO ? [L('ช่วงใช้งาน (Operation limit)', 'Operation limit'), L('ภายนอก 19.4–46 °CDB · ภายใน 14–23 °CWB (ถึง 28 °CWB ช่วง Pull-down)', 'outdoor 19.4–46 °CDB · indoor 14–23 °CWB (28 °CWB during pull-down)')] : null,
    m.motor != null ? [L('มอเตอร์พัดลม', 'Fan motor'), `${m.motor} W`] : null,
    m.db != null ? [L('ระดับเสียง', 'Sound pressure') + (m.dbSteps ? ` (${st.join('/')})` : ' (H)'), `${(m.dbSteps || [m.db]).join(' / ')} dB(A)`] : null,
    sp.capAt ? [L('ความเย็นที่ใช้จำลอง', 'Capacity used in simulation'), L(`SHC ${(sp.sens / 1000).toFixed(2)} kW (TC ${sp.capAt.tc.toFixed(2)} kW) ที่ลมเข้า ${sp0(sp)} °C${sp.tOut != null ? ` ภายนอก ${sp.tOut} °C` : ''} ระดับพัดลมที่เลือก`, `SHC ${(sp.sens / 1000).toFixed(2)} kW (TC ${sp.capAt.tc.toFixed(2)} kW) at ${sp0(sp)} °C entering air${sp.tOut != null ? `, outdoor ${sp.tOut} °C` : ''}, selected fan speed`)
      + (sp.pi != null ? L(` · กำลังไฟฟ้าระบบ ≈ ${(sp.pi / 1000).toFixed(2)} kW (COP ${(sp.capAt.tc * 1000 / sp.pi).toFixed(2)})`, ` · system power ≈ ${(sp.pi / 1000).toFixed(2)} kW (COP ${(sp.capAt.tc * 1000 / sp.pi).toFixed(2)})`) : '')] : null,
    m.mass != null ? [L('น้ำหนัก', 'Mass'), `${m.mass} kg`] : null,
  ].filter(Boolean);
  s.appendChild(el(`<table class="tbl spec">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`));
  if (m.capO) {
    const O = m.capO, T = capTemps(m), wb = [14, 16, 18, 19, 22, 24];
    s.appendChild(el(`<details class="small"><summary>${L('ตาราง Capacity TC / SHC kW ตามลมเข้าและอุณหภูมิภายนอก', 'Capacity TC / SHC kW vs. entering air and outdoor temperature')}</summary><div style="overflow-x:auto"><table class="tbl"><tr><th>°CDB/°CWB</th>${O.tout.map(t => `<th>${L('นอก', 'out')} ${t}</th>`).join('')}</tr>${T.map((t, i) => `<tr><td>${t}/${wb[i]}</td>${O.tout.map((_, j) => `<td>${O.tc[i][j]} / ${O.shc[i][j]}</td>`).join('')}</tr>`).join('')}</table></div></details>`));
  } else if (m.cap) s.appendChild(el(`<details class="small"><summary>${m.capT ? L('ตารางความเย็นตามอุณหภูมิลมเข้า (ภายนอก 35 °CDB)', 'Capacity vs. entering air (outdoor 35 °CDB)') : L('ตารางความเย็นตามอุณหภูมิลมเข้า (Te: Auto)', 'Capacity vs. entering air (Te: Auto)')}</summary><table class="tbl"><tr><th>°CDB</th><th>TC kW</th><th>SHC kW</th></tr>${capTemps(m).map((T, i) => `<tr><td>${T}</td><td>${m.cap[i][0]}</td><td>${m.cap[i][1]}</td></tr>`).join('')}</table></details>`));
  note(s, se.angleNote);
}

/** สรุป Sizing: ภาระความเย็นสัมผัสโดยประมาณของห้อง เทียบกับเครื่องที่ติดตั้ง */
function sizingPanel(body) {
  const z = sizing(project);
  const s = section(body, L('Sizing (ภาระความเย็นโดยประมาณ)', 'Sizing (estimated cooling load)'));
  const kw = (w) => `${(w / 1000).toFixed(2)} kW`;
  const rows = [
    [L('ผนัง/หลังคา/กระจก', 'Envelope'), kw(z.parts.envelope)],
    [L('ไฟแสงสว่าง', 'Lighting'), kw(z.parts.lights)],
    [L('คน', 'People'), kw(z.parts.people)],
    [L('แหล่งความร้อน', 'Heat sources'), kw(z.parts.sources)],
    [L(`อากาศภายนอก ${z.oaFlow.toFixed(0)} m³/h`, `Outdoor air ${z.oaFlow.toFixed(0)} m³/h`), kw(z.parts.oa)],
    [`<b>${L('รวมภาระสัมผัส', 'Total sensible load')}</b>`, `<b>${kw(z.load)}</b> · ${z.wPerM2.toFixed(0)} W/m² · ${z.btuPerM2.toFixed(0)} BTU/h·m²`],
    [L('ความเย็นสัมผัสเครื่องรวม', 'Installed sensible capacity'), `${kw(z.cap)} (${L('รวม', 'total')} ${kw(z.tc)} · ${Math.round(z.tc * 3.412).toLocaleString('en-US')} BTU/h) ${L('ที่', 'at')} ${z.setpoint.toFixed(1)} °C`],
    [L('ความเย็น / ภาระ', 'Capacity / load'), Number.isFinite(z.ratio) ? `${(z.ratio * 100).toFixed(0)} %` : '—'],
  ];
  s.appendChild(el(`<table class="tbl spec">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`));
  if (z.cap > 0 && z.ratio < 1) note(s, L('ความเย็นไม่พอ — ห้องจะไม่ถึง setpoint ควรเลือกรุ่นใหญ่ขึ้นหรือเพิ่มเครื่อง', 'Undersized — the room will not reach the setpoint; choose a larger model or add units'), 'warn');
  else if (z.cap > 0 && z.ratio > 1.6) note(s, L('ความเย็นเกินภาระมาก (> 160 %) — เครื่องอาจตัด-ต่อบ่อย/ลดความชื้นได้น้อย', 'Strongly oversized (> 160 %) — short cycling and poor dehumidification likely'), 'warn');
  note(s, L('ภาระแฝง (ความชื้น) ไม่รวม — ใช้ SHC ของเครื่องตามตาราง Capacity ที่ setpoint · เผื่อ 10 % เมื่อแนะนำรุ่น', 'Latent (moisture) load excluded — unit SHC from the capacity table at the setpoint · 10 % margin for suggestions'));
}

function sideRoom(body) {
  const p = project;
  const r = section(body, L('ขนาดห้อง', 'Room size'));
  const dim = (lab, k) => field(r, lab, p.room[k], v => { p.room[k] = Math.max(1, v); plan.resetView(); }, { unit: 'm', step: 0.1, min: 1, max: 40 });
  dim(L('กว้าง (X)', 'Width (X)'), 'w'); dim(L('ลึก (Z)', 'Depth (Z)'), 'd'); dim(L('สูงถึงฝ้า', 'Ceiling height'), 'h');
  const l = section(body, L('ภาระความร้อนอื่น', 'Other heat loads'));
  field(l, L('ผนัง/หลังคา/กระจก', 'Walls / roof / glazing'), p.loads.envelope, v => { p.loads.envelope = v; }, { unit: 'W', step: 50, min: 0, note: L('กระจายตามพื้นที่ผิวผนังและฝ้า', 'Spread over the wall and ceiling surfaces') });
  field(l, L('ไฟแสงสว่าง', 'Lighting'), p.loads.lights, v => { p.loads.lights = v; }, { unit: 'W', step: 10, min: 0, note: L('ปล่อยที่ชั้นอากาศใต้ฝ้า', 'Released just below the ceiling') });
  sizingPanel(body);
  const o = section(body, L('อากาศภายนอก', 'Outdoor air'));
  field(o, L('อุณหภูมิ', 'Temperature'), p.site.tOut, v => { p.site.tOut = v; }, { unit: '°C', step: 0.5 });
  field(o, 'CO2', p.site.co2Out, v => { p.site.co2Out = v; }, { unit: 'ppm', step: 10, min: 300 });
  field(o, 'PM2.5', p.site.pmOut, v => { p.site.pmOut = v; }, { unit: 'µg/m³', step: 1, min: 0 });
  const i = section(body, L('ค่าเริ่มต้นในห้อง', 'Initial indoor values'));
  field(i, 'CO2', p.init.co2, v => { p.init.co2 = v; }, { unit: 'ppm', step: 10, min: 300 });
  field(i, 'PM2.5', p.init.pm, v => { p.init.pm = v; }, { unit: 'µg/m³', step: 1, min: 0 });
  field(i, L('อุณหภูมิ (ห้องไม่มีแอร์)', 'Temperature (no AC)'), p.init.t, v => { p.init.t = v; }, { unit: '°C', step: 0.5 });
  field(i, L('PM2.5 ตกสะสมบนพื้นผิว', 'PM2.5 surface deposition'), p.pmDecay, v => { p.pmDecay = v; }, { unit: '1/h', step: 0.05, min: 0 });
  const g = section(body, L('เกณฑ์ประเมิน', 'Assessment limits'));
  field(g, L('CO2 สูงสุด', 'CO2 limit'), p.limits.co2, v => { p.limits.co2 = v; }, { unit: 'ppm', step: 50 });
  field(g, L('PM2.5 สูงสุด', 'PM2.5 limit'), p.limits.pm25, v => { p.limits.pm25 = v; }, { unit: 'µg/m³', step: 2.5, note: L('มาตรฐานไทย 24 ชม. 37.5 · WHO 15', 'Thai 24 h standard 37.5 · WHO 15') });
  field(g, L('ลมปะทะสูงสุด', 'Draft limit'), p.limits.vDraft, v => { p.limits.vDraft = v; }, { unit: 'm/s', step: 0.05 });
  field(g, L('อุณหภูมิสบาย ต่ำสุด', 'Comfort T min'), p.limits.tLow, v => { p.limits.tLow = v; }, { unit: '°C', step: 0.5 });
  field(g, L('อุณหภูมิสบาย สูงสุด', 'Comfort T max'), p.limits.tHigh, v => { p.limits.tHigh = v; }, { unit: '°C', step: 0.5 });
}

function sideSim(body) {
  const p = project, sim = p.sim;
  const s = section(body, L('กริดคำนวณ', 'Mesh'));
  const auto = autoCell(p.room);
  field(s, L('ขนาดเซลล์', 'Cell size'), sim.cell || '', v => { sim.cell = v || 0; }, { unit: 'm', step: 0.01, min: 0, allowEmpty: true, placeholder: `${auto} (auto)`, note: L('เว้นว่าง = อัตโนมัติ · เล็กลงครึ่งหนึ่ง ใช้เวลา ~16 เท่า', 'Blank = automatic · halving it costs ~16× time') });
  const t = section(body, L('ขั้นที่ 1: ลมและอุณหภูมิ', 'Stage 1: airflow and temperature'));
  field(t, L('เวลาจำลองสูงสุด', 'Max simulated time'), sim.tFlow, v => { sim.tFlow = v; }, { unit: 's', step: 60, min: 60, note: L('หยุดก่อนเมื่อค่าในโซนนิ่ง', 'Stops earlier once the occupied zone settles') });
  const c = section(body, L('ขั้นที่ 2: CO2 และ PM2.5', 'Stage 2: CO2 and PM2.5'));
  field(c, L('สภาวะคงตัว', 'Steady state'), sim.steady, v => { sim.steady = v; }, { type: 'check', note: L('ไม่เลือก = คำนวณตามระยะเวลาใช้งานจากค่าเริ่มต้น', 'Unchecked = follow the occupancy period from the initial values') });
  field(c, L('ระยะเวลาใช้งานห้อง', 'Occupancy period'), sim.tOcc, v => { sim.tOcc = v; }, { unit: 'min', step: 15, min: 5, note: L('ใช้เมื่อไม่เลือกสภาวะคงตัว หรือห้องไม่มีอากาศภายนอกเข้า', 'Used when not steady, or when no outdoor air enters') });
  const z = section(body, L('โซนผู้อยู่อาศัย', 'Occupied zone'));
  field(z, L('ความสูงต่ำสุด', 'From height'), sim.zoneLow, v => { sim.zoneLow = v; }, { unit: 'm', step: 0.1, min: 0 });
  field(z, L('ความสูงสูงสุด', 'To height'), sim.zoneHigh, v => { sim.zoneHigh = v; }, { unit: 'm', step: 0.1, min: 0.3 });
  note(z, L('สถิติในผลลัพธ์คิดเฉพาะช่วงความสูงนี้ (นั่งทำงาน 0.1–1.1 ม., ยืน 0.1–1.8 ม.)', 'Result statistics use this height band only (seated 0.1–1.1 m, standing 0.1–1.8 m)'));
}

/* ───────── ผลลัพธ์ ───────── */

function status(val, limit, over) {
  if (over > 0.2 || val > limit * 1.2) return 'bad';
  if (over > 0 || val > limit) return 'watch';
  return 'ok';
}

function sideResults(body) {
  if (!result) return;
  const r = result.report, z = r.zone, lim = result.snap.limits;
  if (result.stale) note(body, L('⚠ แบบจำลองถูกแก้ไขหลังคำนวณ — ผลนี้เป็นของแบบเดิม', '⚠ The model changed after this run — these results are for the previous model'), 'warn');
  const cards = el('<div class="cards"></div>');
  const pct = (x) => `${(x * 100).toFixed(0)} %`;
  const tst = z.T.inBand > 0.9 ? 'ok' : z.T.inBand > 0.6 ? 'watch' : 'bad';
  const items = [
    ['V', L('ความเร็วลม', 'Air velocity'), fmt(z.V.mean, 2), 'm/s', L(`สูงสุด ${fmt(z.V.max, 2)} · เกิน ${lim.vDraft} = ${pct(z.V.over)}`, `max ${fmt(z.V.max, 2)} · > ${lim.vDraft}: ${pct(z.V.over)}`), z.V.over > 0.2 ? 'bad' : z.V.over > 0.05 ? 'watch' : 'ok'],
    ['T', L('อุณหภูมิอากาศ', 'Air temperature'), fmt(z.T.mean, 1), '°C', L(`${fmt(z.T.min, 1)}–${fmt(z.T.max, 1)} · ในช่วงสบาย ${pct(z.T.inBand)}`, `${fmt(z.T.min, 1)}–${fmt(z.T.max, 1)} · in comfort band ${pct(z.T.inBand)}`), tst],
    ['C', 'CO2', fmt(z.C.mean, 0), 'ppm', L(`สูงสุด ${fmt(z.C.max, 0)} · เกิน ${lim.co2} = ${pct(z.C.over)}`, `max ${fmt(z.C.max, 0)} · > ${lim.co2}: ${pct(z.C.over)}`), status(z.C.mean, lim.co2, z.C.over)],
    ['P', 'PM2.5', fmt(z.P.mean, 1), 'µg/m³', L(`สูงสุด ${fmt(z.P.max, 1)} · เกิน ${lim.pm25} = ${pct(z.P.over)}`, `max ${fmt(z.P.max, 1)} · > ${lim.pm25}: ${pct(z.P.over)}`), status(z.P.mean, lim.pm25, z.P.over)],
  ];
  for (const [k, lab, v, u, sub, st] of items) {
    const c = el(`<div class="card ${vs.field === k ? 'on' : ''}"><div class="k"><span class="st bg-${st}"></span>${lab}</div><div class="v">${v}<small>${u}</small></div><div class="s">${sub}</div></div>`);
    c.onclick = () => { vs.field = k; refresh(); };
    cards.appendChild(c);
  }
  const s0 = section(body, L(`ค่าเฉลี่ยในโซนผู้อยู่อาศัย (${result.snap.sim.zoneLow}–${result.snap.sim.zoneHigh} ม.)`, `Occupied-zone averages (${result.snap.sim.zoneLow}–${result.snap.sim.zoneHigh} m)`));
  s0.appendChild(cards);
  const stageNote = r.steady ? L('CO2 / PM2.5 ที่สภาวะคงตัว', 'CO2 / PM2.5 at steady state')
    : L(`CO2 / PM2.5 หลังใช้งาน ${result.snap.sim.tOcc} นาที`, `CO2 / PM2.5 after ${result.snap.sim.tOcc} min of occupancy`)
      + (r.steadyAsked ? L(' (ห้องไม่มีอากาศภายนอกเข้า จึงไม่มีสภาวะคงตัว)', ' (no outdoor air enters, so there is no steady state)') : '');
  note(s0, stageNote + (r.flowConverged ? '' : ' · ' + L('ขั้นที่ 1 ยังไม่นิ่งเต็มที่เมื่อครบเวลา — เพิ่มเวลาจำลองได้ในแท็บ การคำนวณ', 'stage 1 had not fully settled at the time limit — raise the simulated time in Simulation')), r.flowConverged ? '' : 'warn');

  if (r.units.length) {
    const s = section(body, L('เครื่องปรับอากาศ', 'Indoor units'));
    const rows = r.units.map(u => `<tr><td>${esc(u.name)} <span class="chip">${KIND_INFO[u.kind].short}</span></td><td>${fmt(u.Tret, 1)}</td><td>${fmt(u.Tsup, 1)}</td><td>${fmt(u.cool / 1000, 2)}<br><span class="muted">${(u.load * 100).toFixed(0)}%</span></td><td>${fmt(u.Cret, 0)}</td><td>${fmt(u.Pret, 1)}→${fmt(u.Psup, 1)}</td></tr>`).join('');
    s.appendChild(el(`<table class="tbl"><thead><tr><th></th><th>T ${L('กลับ', 'ret')}</th><th>T ${L('จ่าย', 'sup')}</th><th>kW</th><th>CO2</th><th>PM2.5</th></tr></thead><tbody>${rows}</tbody></table>`));
    note(s, L('kW = ความเย็นสัมผัสที่ใช้จริง (% ของกำลังสัมผัส) · PM2.5 = ลมกลับ → ลมจ่ายหลังฟิลเตอร์', 'kW = sensible cooling delivered (% of sensible capacity) · PM2.5 = return → supply after the filter'));
  }
  if (r.people.length) {
    const s = section(body, L('รายคน (รอบศีรษะ)', 'Per person (around the head)'));
    const rows = r.people.map(q => `<tr><td>${esc(q.name)}</td><td>${fmt(q.V, 2)}</td><td>${fmt(q.T, 1)}</td><td class="${q.C > lim.co2 ? 'bad' : ''}">${fmt(q.C, 0)}</td><td class="${q.P > lim.pm25 ? 'bad' : ''}">${fmt(q.P, 1)}</td></tr>`).join('');
    s.appendChild(el(`<table class="tbl"><thead><tr><th></th><th>m/s</th><th>°C</th><th>ppm</th><th>µg/m³</th></tr></thead><tbody>${rows}</tbody></table>`));
  }
  const k = section(body, L('ตรวจสอบสมดุล', 'Balance checks'));
  const ck = r.check;
  k.appendChild(el(`<table class="tbl"><tbody>
    <tr><td>${L('อากาศภายนอกเข้าห้อง', 'Outdoor air into the room')}</td><td>${fmt(ck.vent, 0)} m³/h · ${fmt(ck.ach, 2)} ACH</td></tr>
    ${ck.qOpenIn > 1 ? `<tr><td>${L('— ผ่านช่องเปิด', '— through openings')}</td><td>${fmt(ck.qOpenIn, 0)} m³/h</td></tr>` : ''}
    <tr><td>${L('CO2 แบบผสมสมบูรณ์ (คงตัว)', 'Well-mixed CO2 (steady)')}</td><td>${ck.co2WM ? fmt(ck.co2WM, 0) + ' ppm' : '–'}</td></tr>
    <tr><td>${L('PM2.5 แบบผสมสมบูรณ์ (คงตัว)', 'Well-mixed PM2.5 (steady)')}</td><td>${fmt(ck.pmWM, 1)} µg/m³</td></tr>
    <tr><td>${L('ความร้อนในห้อง (คน/อุปกรณ์/ผนัง/ไฟ)', 'Room heat (people/equipment/envelope/lights)')}</td><td>${fmt(r.heat.loads / 1000, 2)} kW</td></tr>
    <tr><td>${L('ความเย็นสัมผัสรวมของเครื่อง', 'Total sensible cooling')}</td><td>${fmt(r.heat.cool / 1000, 2)} kW</td></tr>
  </tbody></table>`));
  note(k, L('ค่าแบบผสมสมบูรณ์ใช้ตรวจความสมเหตุสมผล — CFD แสดงการกระจายจริงในห้อง (จุดอับลม ใกล้แหล่ง) ซึ่งต่างจากค่าเฉลี่ยได้',
    'Well-mixed values are a sanity check — CFD shows the actual distribution (dead zones, near sources), which can differ from the average'));
  const ch = section(body, L('การลู่เข้า', 'Convergence'));
  const c1 = el('<canvas class="chart"></canvas>');
  ch.appendChild(c1);
  note(ch, L(`ขั้นที่ 1: T เฉลี่ยในโซน (ส้ม) · ความเร็วเฉลี่ย (ฟ้า) — ${r.time.toFixed(0)} s จำลอง, ${r.steps} สเต็ป, กริด ${r.grid.nx}×${r.grid.ny}×${r.grid.nz} (${r.grid.cells.toLocaleString()} เซลล์อากาศ, ${r.grid.cell.toFixed(2)} ม.)`,
    `Stage 1: zone mean T (orange) · mean speed (blue) — ${r.time.toFixed(0)} s simulated, ${r.steps} steps, grid ${r.grid.nx}×${r.grid.ny}×${r.grid.nz} (${r.grid.cells.toLocaleString()} air cells, ${r.grid.cell.toFixed(2)} m)`));
  requestAnimationFrame(() => chart(c1, r.history.map(h => [h.t, h.T]), r.history.map(h => [h.t, h.V]), '#f0a04b', '#4fc3f7', 's'));
  if (!r.steady && r.scalarHist.length > 1) {
    const c2 = el('<canvas class="chart"></canvas>');
    ch.appendChild(c2);
    note(ch, L('ขั้นที่ 2: CO2 เฉลี่ยในโซน (ม่วง) · PM2.5 (เขียว) ตามเวลา (นาที)', 'Stage 2: zone mean CO2 (purple) · PM2.5 (green) over time (min)'));
    requestAnimationFrame(() => chart(c2, r.scalarHist.map(h => [h.t / 60, h.C]), r.scalarHist.map(h => [h.t / 60, h.P]), '#b07cf0', '#3fbf7f', 'min'));
  }
  const ex = el(`<div style="display:flex;gap:6px;margin-top:6px"><button class="btn sm">${L('ส่งออกสรุป (CSV)', 'Export summary (CSV)')}</button></div>`);
  ex.querySelector('button').onclick = exportCSV;
  body.appendChild(ex);
}

/** กราฟเส้นสองชุด (แกนตั้งแยกกัน) */
function chart(cv, a, b, ca, cb, unit) {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  cv.width = r.width * dpr; cv.height = r.height * dpr;
  const g = cv.getContext('2d');
  g.scale(dpr, dpr);
  const W = r.width, H = r.height, pad = 24;
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  g.font = '10px ' + css('--mono'); g.fillStyle = css('--muted');
  const xs = a.map(p => p[0]); const x0 = Math.min(...xs), x1 = Math.max(...xs) || 1;
  const line = (d, col, side) => {
    if (d.length < 2) return;
    const ys = d.map(p => p[1]); let y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (y1 - y0 < 1e-6) { y0 -= 0.5; y1 += 0.5; }
    g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath();
    d.forEach(([x, y], i) => { const X = pad + (x - x0) / (x1 - x0) * (W - 2 * pad), Y = H - 16 - (y - y0) / (y1 - y0) * (H - 28); i ? g.lineTo(X, Y) : g.moveTo(X, Y); });
    g.stroke();
    g.fillStyle = col; g.textAlign = side ? 'right' : 'left';
    g.fillText(y1.toPrecision(3), side ? W - 2 : 2, 12); g.fillText(y0.toPrecision(3), side ? W - 2 : 2, H - 18);
  };
  line(a, ca, 0); line(b, cb, 1);
  g.fillStyle = css('--muted'); g.textAlign = 'center';
  g.fillText(`${x0.toFixed(0)} – ${x1.toFixed(0)} ${unit}`, W / 2, H - 3);
}

function exportCSV() {
  const r = result.report, z = r.zone, s = result.snap;
  const rows = [
    ['Indoor Air CFD', s.name], ['Room (m)', `${s.room.w} x ${s.room.d} x ${s.room.h}`],
    ['Occupied zone (m)', `${s.sim.zoneLow}-${s.sim.zoneHigh}`], ['CO2/PM basis', r.steady ? 'steady state' : `${s.sim.tOcc} min`], [],
    ['Variable', 'Mean', 'Min', 'Max', 'Fraction over limit', 'Limit'],
    ['Air velocity (m/s)', z.V.mean, z.V.min, z.V.max, z.V.over, s.limits.vDraft],
    ['Air temperature (C)', z.T.mean, z.T.min, z.T.max, 1 - z.T.inBand, `${s.limits.tLow}-${s.limits.tHigh}`],
    ['CO2 (ppm)', z.C.mean, z.C.min, z.C.max, z.C.over, s.limits.co2],
    ['PM2.5 (ug/m3)', z.P.mean, z.P.min, z.P.max, z.P.over, s.limits.pm25], [],
    ['Unit', 'Type', 'Model', 'Airflow (m3/h)', 'Fresh air (m3/h)', 'T return (C)', 'T supply (C)', 'Sensible cooling (kW)', 'Load (%)', 'CO2 return (ppm)', 'PM2.5 return', 'PM2.5 supply', 'Filter (%)'],
    ...r.units.map(u => [u.name, u.kind, u.model, u.q * 3600, u.oa * 3600, u.Tret, u.Tsup, u.cool / 1000, u.load * 100, u.Cret, u.Pret, u.Psup, u.filter]), [],
    ['Person', 'Speed (m/s)', 'T (C)', 'CO2 (ppm)', 'PM2.5 (ug/m3)'],
    ...r.people.map(q => [q.name, q.V, q.T, q.C, q.P]), [],
    ['Outdoor air into room (m3/h)', r.check.vent], ['ACH', r.check.ach], ['Well-mixed CO2 (ppm)', r.check.co2WM ?? ''], ['Well-mixed PM2.5', r.check.pmWM],
    ['Room heat (kW)', r.heat.loads / 1000], ['Sensible cooling (kW)', r.heat.cool / 1000],
  ];
  const csv = rows.map(row => row.map(v => (typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(3)) : `"${String(v).replace(/"/g, '""')}"`)).join(',')).join('\r\n');
  download(new Blob(['﻿' + csv], { type: 'text/csv' }), `${s.name || 'indoor'}-summary.csv`);
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name.replace(/[\\/:*?"<>|]/g, '_');
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ───────── การคำนวณ ───────── */

// คำนวณใน Web Worker (ไฟล์รวมชิ้นเดียวฝังโค้ด worker ไว้ใน __INDOOR_WORKER_SRC__) — ถ้าเบราว์เซอร์ไม่ยอม คำนวณบน main thread
let worker = null, local = null, lastRun = null, gotReply = false;
function useLocal(reason) {
  console.warn('Web Worker ใช้ไม่ได้ — คำนวณบน main thread แทน:', reason);
  worker?.terminate(); worker = null;
  local = createIndoorEngine((m) => onEngine(m), { slice: 60 });
}
function engineSend(msg) {
  if (msg.cmd === 'run') { lastRun = msg; gotReply = false; }
  if (!worker && !local) {
    try {
      const src = globalThis.__INDOOR_WORKER_SRC__;
      worker = src ? new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })))
        : new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => { gotReply = true; onEngine(e.data); };
      worker.onerror = (e) => {
        if (gotReply) return;
        useLocal(e.message || 'error');
        if (running && lastRun) local.handle(lastRun);
      };
    } catch (err) { useLocal(err); }
  }
  if (worker) worker.postMessage(msg); else local.handle(msg);
}

function run() {
  if (running) return;
  const v = validate(project);
  if (v.errors.length) { toast(v.errors.join(' · '), true); sideTab = 'obj'; sel = null; refresh(); return; }
  running = true;
  $('btn-run').hidden = true; $('btn-stop').hidden = false;
  $('run-box').hidden = false;
  $('run-title').textContent = L('กำลังเตรียมกริด…', 'Building the mesh…');
  $('run-bar').style.width = '0%'; $('run-text').textContent = '';
  runSnap = JSON.parse(JSON.stringify(project));
  engineSend({ cmd: 'run', project: runSnap, lang: getLang() });
}
let runSnap = null;
function stop() {
  engineSend({ cmd: 'stop' });
  endRun();
  toast(L('หยุดการคำนวณแล้ว', 'Simulation stopped'));
}
function endRun() {
  running = false;
  $('btn-run').hidden = false; $('btn-stop').hidden = true; $('run-box').hidden = true;
}

function onEngine(m) {
  if (!running) return;
  if (m.type === 'ready') {
    $('run-text').textContent = `${m.grid.nx}×${m.grid.ny}×${m.grid.nz} · ${m.grid.cells.toLocaleString()} ${L('เซลล์', 'cells')} · ${m.grid.cell.toFixed(2)} m`;
  } else if (m.type === 'progress' && m.phase === 1) {
    $('run-title').textContent = L('ขั้นที่ 1/2: การไหลของอากาศและอุณหภูมิ', 'Stage 1/2: airflow and temperature');
    $('run-bar').style.width = `${Math.min(100, m.time / m.tEnd * 100).toFixed(0)}%`;
    const h = m.hist;
    $('run-text').textContent = `t = ${m.time.toFixed(0)} / ${m.tEnd} s · ${m.steps} ${L('สเต็ป', 'steps')}`
      + (h ? `\nT ${L('โซน', 'zone')} ${h.T.toFixed(2)} °C · V ${h.V.toFixed(3)} m/s` : '')
      + `\n${L('ความเย็น', 'Cooling')} ${(m.units.reduce((a, u) => a + u.q, 0) / 1000).toFixed(2)} kW`;
  } else if (m.type === 'progress' && m.phase === 2) {
    $('run-title').textContent = L('ขั้นที่ 2/2: CO2 และ PM2.5', 'Stage 2/2: CO2 and PM2.5');
    if (m.steady) { $('run-bar').style.width = `${Math.max(0, Math.min(100, 100 * (1 - Math.log10(Math.max(m.change, 2e-4) / 2e-4) / 3.7))).toFixed(0)}%`; $('run-text').textContent = `${L('รอบ', 'iteration')} ${m.iter} · ${L('ค่าเปลี่ยน', 'change')} ${m.change.toExponential(1)}`; }
    else { $('run-bar').style.width = `${(m.sTime / m.sEnd * 100).toFixed(0)}%`; $('run-text').textContent = `${(m.sTime / 60).toFixed(0)} / ${(m.sEnd / 60).toFixed(0)} ${L('นาที', 'min')}`; }
  } else if (m.type === 'done') {
    result = { report: m.report, fields: m.fields, grid: m.grid, snap: runSnap, stale: JSON.stringify(project) !== JSON.stringify(runSnap) };
    endRun();
    vs.pos.x = vs.pos.x || runSnap.room.w / 2; vs.pos.z = vs.pos.z || runSnap.room.d / 2;
    const units = runSnap.objects.filter(o => o.type === 'unit');
    if (units[0] && !vs.posSet) { vs.pos.x = units[0].x; vs.pos.z = units[0].z; }
    page = 'results'; sideTab = 'res'; sel = null;
    refresh();
    toast(L(`คำนวณเสร็จใน ${(m.report.wallMs / 1000).toFixed(0)} วินาที`, `Finished in ${(m.report.wallMs / 1000).toFixed(0)} s`));
  } else if (m.type === 'error') {
    endRun();
    console.error(m.message, m.stack);
    toast(L('คำนวณไม่สำเร็จ: ', 'Simulation failed: ') + m.message, true);
  }
}

/* ───────── คำสั่งแก้ไข ───────── */

function addObject(spec) {
  const [type, kind] = spec.split(':');
  const o = makeObject(project, type, kind ? { kind } : {});
  // วางวัตถุใหม่ในที่ว่าง: ไล่ตำแหน่งเป็นวงรอบจุดเริ่มต้นจนไม่ใกล้วัตถุอื่น (เครื่องติดผนัง/แขวนชิดผนัง เลื่อนตามแนวผนัง)
  if ('x' in o) {
    const { w, d } = project.room, x0 = o.x, z0 = o.z;
    const busy = (x, z) => project.objects.some(q => 'x' in q && Math.hypot(q.x - x, q.z - z) < 0.9);
    const along = o.type === 'unit' && (o.kind === 'wall' || o.kind === 'ceiling');
    outer: for (let r = 0; r < 12; r++) {
      const n = along ? 2 : Math.max(1, r * 6);
      for (let t = 0; t < n; t++) {
        const a = t / n * Math.PI * 2;
        const x = along ? x0 + (t ? -1 : 1) * r * 1.0 : x0 + Math.cos(a) * r * 0.9;
        const z = along ? z0 : z0 + Math.sin(a) * r * 0.9;
        if (x < 0.3 || x > w - 0.3 || z < 0.1 || z > d - 0.1) continue;
        if (!busy(x, z)) { o.x = +x.toFixed(2); o.z = +z.toFixed(2); break outer; }
      }
    }
  }
  project.objects.push(o);
  sel = { id: o.id };
  sideTab = 'obj';
  if (page !== 'model') page = 'model';
  commit();
}
function duplicate() {
  const o = sel && objById(sel.id);
  if (!o) return;
  const c = makeObject(project, o.type, { ...JSON.parse(JSON.stringify(o)), id: undefined, name: undefined });
  if ('x' in c) { c.x += 0.5; if (c.type === 'unit' && c.kind === 'duct') { c.diffusers.forEach(q => { q.x += 0.5; }); c.ret.x += 0.5; } }
  if (c.type === 'opening') c.pos += c.w + 0.2;
  project.objects.push(c);
  sel = { id: c.id };
  commit();
}
function removeSel() {
  if (!sel) return;
  const o = objById(sel.id);
  if (o?.type === 'unit' && o.kind === 'duct' && typeof sel.sub === 'number' && o.diffusers.length > 1) { o.diffusers.splice(sel.sub, 1); sel = { id: o.id }; commit(); return; }
  project.objects = project.objects.filter(q => q.id !== sel.id);
  sel = null;
  commit();
}
function rotateSel() {
  const o = sel && objById(sel.id);
  if (!o) return;
  if (o.type === 'unit') { o.rot = (o.rot + 90) % 360; }
  else if (o.type === 'block' || o.type === 'source') { [o.w, o.d] = [o.d, o.w]; }
  else return;
  commit();
}

function toast(text, err = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), err ? 7000 : 3500);
}

/* ───────── ผูกเหตุการณ์ ───────── */

function bind() {
  document.querySelectorAll('[data-menu]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const m = $(b.dataset.menu), open = m.hidden;
      document.querySelectorAll('.menu').forEach(x => { x.hidden = true; });
      m.hidden = !open;
    });
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) document.querySelectorAll('.menu').forEach(x => { x.hidden = true; }); });
  const pl = $('preset-list');
  PRESETS.forEach((pr) => {
    const b = el(`<button class="mi"><svg class="ic"><use href="#i-logo"/></svg><span>${esc(pr.name)}</span></button>`);
    b.onclick = () => { project = pr.build(); sel = null; result = null; page = 'model'; commit(); plan.resetView(); v3d?.fit(); renderPresets(); };
    pl.appendChild(b);
  });
  $('btn-new').onclick = () => { project = newProject(); sel = null; result = null; page = 'model'; commit(); plan.resetView(); v3d?.fit(); };
  $('btn-open').onclick = () => $('file-open').click();
  $('file-open').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { project = parseProject(await f.text()); sel = null; result = null; page = 'model'; commit(); plan.resetView(); v3d?.fit(); toast(L('เปิดไฟล์แล้ว', 'Project opened')); }
    catch (err) { toast(err.message, true); }
  };
  $('btn-save').onclick = saveFile;
  $('btn-undo').onclick = () => { if (undo.length) { redo.push(lastSnap); restore(undo.pop()); } };
  $('btn-redo').onclick = () => { if (redo.length) { undo.push(lastSnap); restore(redo.pop()); } };
  $('proj-name').addEventListener('change', (e) => { project.name = e.target.value.trim() || project.name; commit(); });
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => {
    if (b.disabled) return;
    page = b.dataset.page;
    if (page === 'results') sideTab = 'res';
    else if (sideTab === 'res') sideTab = 'obj';
    refresh();
  }));
  document.querySelectorAll('#side-tabs button').forEach(b => b.addEventListener('click', () => { sideTab = b.dataset.side; renderSide(); }));
  document.querySelectorAll('#seg-view button').forEach(b => b.addEventListener('click', () => {
    viewMode = b.dataset.v;
    refresh();
    if (viewMode === '3d') ensure3D().show(true); else v3d?.show(false);
  }));
  document.querySelectorAll('#seg-lang button').forEach(b => b.addEventListener('click', () => { setLang(b.dataset.v, true); applyStaticLang(); renderPresets(); refresh(); $('guide').innerHTML = guideHTML(); }));
  document.querySelectorAll('#seg-theme button').forEach(b => b.addEventListener('click', () => applyTheme(b.dataset.v)));
  document.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => addObject(b.dataset.add)));
  $('btn-dup').onclick = duplicate; $('btn-rot').onclick = rotateSel; $('btn-del').onclick = removeSel;
  document.querySelector('[data-tool=select]').onclick = () => api.select(null);
  $('btn-run').onclick = run; $('btn-stop').onclick = stop;
  $('sel-field').onchange = (e) => { vs.field = e.target.value; refresh(); };
  $('sel-plane').onchange = (e) => { vs.plane = e.target.value; refresh(); };
  $('rng-pos').oninput = (e) => { vs.pos[vs.plane] = +e.target.value; vs.posSet = true; updateResCtl(); plan.draw(); if (viewMode === '3d') v3d.rebuild(); };
  $('chk-arrows').onchange = (e) => { vs.arrows = e.target.checked; refresh(); };
  $('btn-capture').onclick = () => {
    const url = viewMode === '3d' && v3d ? v3d.capture() : $('plan').toDataURL('image/png');
    fetch(url).then(r => r.blob()).then(b => download(b, `${project.name}-${page === 'results' ? vs.field : 'model'}.png`));
  };
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, select, textarea')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); $(e.shiftKey ? 'btn-redo' : 'btn-undo').click(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); $('btn-redo').click(); }
    else if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); saveFile(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'd') { e.preventDefault(); duplicate(); }
    else if (page !== 'model') return;
    else if (k === 'delete' || k === 'backspace') removeSel();
    else if (k === 'r') rotateSel();
    else if (k === 'escape' || k === 'v') api.select(null);
  });
  matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => { if (themePref() === 'system') applyTheme('system'); });
}
function renderPresets() {
  const items = $('preset-list').querySelectorAll('.mi span');
  PRESETS.forEach((p, i) => { if (items[i]) items[i].textContent = p.name; });
}
function saveFile() {
  download(new Blob([JSON.stringify(project, null, 1)], { type: 'application/json' }), `${project.name || 'indoor'}.indoor.json`);
}

applyStaticLang();
applyTheme(themePref());
$('guide').innerHTML = guideHTML();
bind();
refresh();
