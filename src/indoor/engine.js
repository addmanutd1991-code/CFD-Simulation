/*
 * engine.js — ตัวขับการคำนวณโหมด Indoor: สร้างกริด → ขั้นที่ 1 (ลม + อุณหภูมิ) → ขั้นที่ 2 (CO2 / PM2.5)
 * ส่งความคืบหน้าและผลกลับผ่าน post() — ใช้ได้ทั้งใน Web Worker และ main thread / Node
 */

import { setLang } from '../i18n.js';
import { buildMesh } from './mesh.js';
import { IndoorSolver } from './solver.js';

export function createIndoorEngine(post, { slice = 150 } = {}) {
  let solver = null, job = 0, paused = false;

  const sleep = () => new Promise(r => setTimeout(r, 0));

  async function run(project, my) {
    const t0 = Date.now();
    const mesh = buildMesh(project);
    const s = new IndoorSolver(mesh, project);
    solver = s;
    post({ type: 'ready', grid: { nx: mesh.nx, ny: mesh.ny, nz: mesh.nz, cells: mesh.nFluid, cell: mesh.cell } });
    // ── ขั้นที่ 1 ──
    const tFlow = project.sim.tFlow;
    let last = 0;
    while (s.time < tFlow) {
      const ts = Date.now();
      while (Date.now() - ts < slice && s.time < tFlow) s.step();
      if (my !== job) return;
      while (paused && my === job) await sleep();
      const conv = s.flowConverged();
      if (Date.now() - last > 300 || conv) {
        last = Date.now();
        post({ type: 'progress', phase: 1, time: s.time, tEnd: tFlow, steps: s.steps, dt: s.dt, div: s.divErr, hist: s.history.slice(-1)[0], units: s.unitState });
      }
      if (conv) break;
      await sleep();
      if (my !== job) return;
    }
    const flowConv = s.flowConverged();
    // ── ขั้นที่ 2 ──
    s.prepareScalars();
    s.initScalars();
    const rep0 = s.report();
    const vent = rep0.check.vent;
    const occ = project.sim.tOcc * 60;
    const steady = project.sim.steady && vent > 1;
    let n = 0;
    if (steady) {
      // สภาวะคงตัว: ก้าวเวลายาว (เวลาเทียม) จนค่าเปลี่ยนน้อยมาก
      const dts = Math.max(60, Math.min(600, s.mesh.volume / Math.max(0.01, vent / 3600) / 20));
      for (; n < 400; n++) {
        const d = s.scalarStep(dts);
        if (my !== job) return;
        if (n % 2 === 0) post({ type: 'progress', phase: 2, steady: true, iter: n, change: d, time: s.time });
        await sleep();
        if (d < 2e-4 && n > 3) break;
      }
    } else {
      const nSteps = Math.max(20, Math.min(240, Math.ceil(occ / 30)));
      const dts = occ / nSteps;
      for (; n < nSteps; n++) {
        s.scalarStep(dts);
        if (my !== job) return;
        if (n % 2 === 0) post({ type: 'progress', phase: 2, steady: false, sTime: s.sTime, sEnd: occ, time: s.time });
        await sleep();
      }
    }
    const report = s.report();
    report.flowConverged = flowConv;
    report.steady = steady;
    report.steadyAsked = project.sim.steady;
    report.wallMs = Date.now() - t0;
    const f = s.fields();
    const grid = { nx: s.nx, ny: s.ny, nz: s.nz, hx: s.hx, hy: s.hy, hz: s.hz, NX: s.NX, NY: s.NY, sy: s.sy, sz: s.sz, N: s.N };
    post({ type: 'done', report, fields: f, grid }, [f.T.buffer, f.C.buffer, f.P.buffer, f.V.buffer, f.u.buffer, f.v.buffer, f.w.buffer]);
  }

  return {
    handle(msg) {
      if (msg.cmd === 'run') {
        if (msg.lang) setLang(msg.lang);
        const my = ++job;
        paused = false;
        run(msg.project, my).catch(err => { if (my === job) post({ type: 'error', message: err?.message || String(err), stack: err?.stack }); });
      } else if (msg.cmd === 'stop') {
        job++; solver = null; paused = false;
      } else if (msg.cmd === 'pause') paused = !!msg.on;
    },
    get solver() { return solver; },
  };
}
