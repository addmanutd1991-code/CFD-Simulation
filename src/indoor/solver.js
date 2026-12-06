/*
 * solver.js — เครื่องคำนวณ CFD ภายในห้อง (โหมด Indoor) — JavaScript ล้วน ใช้ได้ทั้ง Worker และ Node
 *
 * ขั้นที่ 1 — การไหลของอากาศ + อุณหภูมิ (transient จนเข้าสู่สภาวะคงตัว)
 *   Navier–Stokes อัดตัวไม่ได้ + Boussinesq · ความเร็ว: Semi-Lagrangian (ย้อนรอยหนึ่งขั้น) + ความหนืดปั่นป่วน Smagorinsky
 *   ความดัน: Projection (Poisson, Conjugate Gradient + Jacobi preconditioner) · อุณหภูมิ: Finite volume upwind แบบอนุรักษ์ (explicit)
 *   เครื่องปรับอากาศ: อุณหภูมิลมจ่าย = ลมกลับ (ผสม Fresh air) − ความเย็นที่คอยล์ ซึ่งควบคุมด้วยเทอร์โมสตัท
 *   (ตามอุณหภูมิลมกลับ, แถบสัดส่วน 1 K) และจำกัดด้วยความสามารถทำความเย็นสัมผัส (kW × SHR)
 *   เก็บค่าเฉลี่ยตามเวลา (exponential) ของความเร็ว อุณหภูมิ และความหนืดปั่นป่วน
 *
 * ขั้นที่ 2 — CO2 และ PM2.5 บนสนามลมเฉลี่ยของขั้นที่ 1 (frozen flow)
 *   Finite volume upwind แบบ implicit (Backward Euler + Symmetric Gauss–Seidel) จึงก้าวเวลาได้ยาว (วินาที–นาที)
 *   คำนวณได้ทั้งสภาวะคงตัว และตามระยะเวลาใช้งานห้อง (เริ่มจากค่าเริ่มต้นในห้อง)
 *   PM2.5: กรองที่เครื่อง (ประสิทธิภาพ %) · Fresh air ผ่านฟิลเตอร์ · ตกสะสมบนพื้นผิว (1/h)
 */

import { FLUID, SOLID, OPEN } from './mesh.js';

const G = 9.81, CS = 0.17, NU_AIR = 1.6e-5, NU_BG = 5e-4, PR_T = 0.85, SC_T = 0.85;
const CFL = 2.5, T_MIN_SUPPLY = 12;
const EMA_TAU = 45;          // s — ค่าคงที่เวลาของค่าเฉลี่ยสนามลม

export class IndoorSolver {
  constructor(mesh, project) {
    Object.assign(this, mesh);
    this.mesh = mesh;
    this.p = project;
    const N = this.N;
    const F = () => new Float32Array(N);
    this.u = F(); this.v = F(); this.w = F(); this.u0 = F(); this.v0 = F(); this.w0 = F();
    this.T = F(); this.T0 = F(); this.nut = F(); this.phi = F(); this.div = F();
    this.mu = F(); this.mv = F(); this.mw = F(); this.mT = F(); this.mnut = F();
    this.C = F(); this.P = F();
    this.tOut = project.site.tOut;
    this.tRef = mesh.openings.some(o => o.kind === 'open') ? this.tOut : project.init.t;
    this.beta = 1 / (this.tRef + 273.15);
    this.hasOpen = mesh.openings.some(o => o.kind === 'open');
    // หน้าที่อยู่ระหว่างเซลล์อากาศ (หรืออากาศ–ช่องเปิด) และไม่ได้กำหนดความเร็ว = หน้าอิสระของ projection
    this.#prepPoisson();
    this.time = 0; this.steps = 0; this.emaW = 0;
    this.phase = 1; this.history = [];
    // เริ่มที่ setpoint และให้แต่ละเครื่องรับภาระตามสัดส่วนกำลังทำความเย็น — เข้าสู่สภาวะคงตัวเร็ว ไม่เย็นเกินช่วงแรก
    const sensAll = this.units.reduce((a, U) => a + U.sens, 0);
    const t0 = this.units.length ? this.units.reduce((a, U) => a + U.o.setpoint * U.sens, 0) / Math.max(1, sensAll) : project.init.t;
    this.unitState = this.units.map(U => ({
      Tret: t0, Tsup: t0, q: Math.min(U.sens, mesh.heatTotal * U.sens / Math.max(1, sensAll)),
      Cret: project.init.co2, Pret: project.init.pm, load: 0,
    }));
    this.T.fill(t0);
    // เซลล์ช่องเปิดเก็บสภาวะภายนอก
    for (let c = 0; c < N; c++) if (this.type[c] === OPEN) this.T[c] = this.tOut;
    this.#applyFixed(this.u, this.v, this.w);
    this.#updateSupply(0);
    this.project(1000, 1e-7);
    this.monitor = { tz: [], vz: [] };
  }

  #prepPoisson() {
    const { N, type, fix, sy, sz, hx, hy, hz } = this;
    const pm = new Uint8Array(N), diag = new Float32Array(N);
    const ix2 = 1 / (hx * hx), iy2 = 1 / (hy * hy), iz2 = 1 / (hz * hz);
    const free = (a, b, bit, f) => type[a] !== SOLID && type[b] !== SOLID && !(type[a] === OPEN && type[b] === OPEN) && !(fix[f] & bit);
    for (let c = 0; c < N; c++) {
      if (type[c] !== FLUID) continue;
      let m = 0, d = 0;
      if (free(c - 1, c, 1, c)) { m |= 1; d += ix2; }
      if (free(c, c + 1, 1, c + 1)) { m |= 2; d += ix2; }
      if (free(c - sy, c, 2, c)) { m |= 4; d += iy2; }
      if (free(c, c + sy, 2, c + sy)) { m |= 8; d += iy2; }
      if (free(c - sz, c, 4, c)) { m |= 16; d += iz2; }
      if (free(c, c + sz, 4, c + sz)) { m |= 32; d += iz2; }
      pm[c] = m; diag[c] = d;
    }
    this.pm = pm; this.diag = diag;
    const list = [];
    for (let c = 0; c < N; c++) if (type[c] === FLUID) list.push(c);
    this.cells = Int32Array.from(list);
  }

  #applyFixed(u, v, w) {
    const arr = [u, v, w];
    this.fixList.forEach((fl, ax) => {
      const a = arr[ax];
      for (let q = 0; q < fl.idx.length; q++) a[fl.idx[q]] = fl.val[q];
    });
    // หน้าที่ติดผนัง/วัตถุทึบ (ไม่ได้กำหนดความเร็ว) = 0
    const { type, fix, sy, sz } = this;
    for (const c of this.cells) {
      if (type[c - 1] === SOLID && !(fix[c] & 1)) u[c] = 0;
      if (type[c + 1] === SOLID && !(fix[c + 1] & 1)) u[c + 1] = 0;
      if (type[c - sy] === SOLID && !(fix[c] & 2)) v[c] = 0;
      if (type[c + sy] === SOLID && !(fix[c + sy] & 2)) v[c + sy] = 0;
      if (type[c - sz] === SOLID && !(fix[c] & 4)) w[c] = 0;
      if (type[c + sz] === SOLID && !(fix[c + sz] & 4)) w[c + sz] = 0;
    }
  }

  /** บังคับทิศทางลมจ่าย: ความเร็วแนวขนานของเซลล์อากาศหน้าช่องลมจ่าย */
  #applyJets() {
    const { u, v, w, fix, type, sy, sz } = this;
    for (const j of this.jets) {
      const c = j.cell, s = j.speed, d = j.d;
      if (j.ax !== 0) {
        if (!(fix[c] & 1) && type[c - 1] === FLUID) u[c] = s * d[0];
        if (!(fix[c + 1] & 1) && type[c + 1] === FLUID) u[c + 1] = s * d[0];
      }
      if (j.ax !== 1) {
        if (!(fix[c] & 2) && type[c - sy] === FLUID) v[c] = s * d[1];
        if (!(fix[c + sy] & 2) && type[c + sy] === FLUID) v[c + sy] = s * d[1];
      }
      if (j.ax !== 2) {
        if (!(fix[c] & 4) && type[c - sz] === FLUID) w[c] = s * d[2];
        if (!(fix[c + sz] & 4) && type[c + sz] === FLUID) w[c + sz] = s * d[2];
      }
    }
  }

  /* ───────── Semi-Lagrangian ───────── */

  // ค่าของสนามบนหน้า (off = ตำแหน่งกริดเทียบดัชนี) ที่จุด (x, y, z) แบบ trilinear
  #sample(f, ox, oy, oz, x, y, z) {
    const { NX, NY, NZ, sy, sz, hx, hy, hz } = this;
    let fx = x / hx + ox, fy = y / hy + oy, fz = z / hz + oz;
    fx = fx < 0 ? 0 : fx > NX - 1.001 ? NX - 1.001 : fx;
    fy = fy < 0 ? 0 : fy > NY - 1.001 ? NY - 1.001 : fy;
    fz = fz < 0 ? 0 : fz > NZ - 1.001 ? NZ - 1.001 : fz;
    const i = fx | 0, j = fy | 0, k = fz | 0, a = fx - i, b = fy - j, g = fz - k;
    const c = i + j * sy + k * sz;
    const c00 = f[c] + a * (f[c + 1] - f[c]), c10 = f[c + sy] + a * (f[c + sy + 1] - f[c + sy]);
    const c01 = f[c + sz] + a * (f[c + sz + 1] - f[c + sz]), c11 = f[c + sy + sz] + a * (f[c + sy + sz + 1] - f[c + sy + sz]);
    const d0 = c00 + b * (c10 - c00), d1 = c01 + b * (c11 - c01);
    return d0 + g * (d1 - d0);
  }

  #advect(dt) {
    const { u0, v0, w0, u, v, w, type, fix, NX, NY, NZ, sy, sz, hx, hy, hz } = this;
    // u: x = (i−1)hx, y = (j−0.5)hy, z = (k−0.5)hz  →  ดัชนี = x/hx + 1, y/hy + 0.5, z/hz + 0.5
    for (let k = 1; k < NZ - 1; k++)
      for (let j = 1; j < NY - 1; j++)
        for (let i = 1; i < NX; i++) {
          const c = i + j * sy + k * sz;
          // หน้า u
          if (i < NX && (type[c] === FLUID || type[c - 1] === FLUID) && !(fix[c] & 1) && type[c] !== SOLID && type[c - 1] !== SOLID) {
            const x = (i - 1) * hx, y = (j - 0.5) * hy, z = (k - 0.5) * hz;
            const uu = u0[c], vv = this.#sample(v0, 0.5, 1, 0.5, x, y, z), ww = this.#sample(w0, 0.5, 0.5, 1, x, y, z);
            u[c] = this.#sample(u0, 1, 0.5, 0.5, x - dt * uu, y - dt * vv, z - dt * ww);
          }
          if (i === NX - 1) continue;
          // หน้า v
          if ((type[c] === FLUID || type[c - sy] === FLUID) && !(fix[c] & 2) && type[c] !== SOLID && type[c - sy] !== SOLID) {
            const x = (i - 0.5) * hx, y = (j - 1) * hy, z = (k - 0.5) * hz;
            const vv = v0[c], uu = this.#sample(u0, 1, 0.5, 0.5, x, y, z), ww = this.#sample(w0, 0.5, 0.5, 1, x, y, z);
            v[c] = this.#sample(v0, 0.5, 1, 0.5, x - dt * uu, y - dt * vv, z - dt * ww);
          }
          // หน้า w
          if ((type[c] === FLUID || type[c - sz] === FLUID) && !(fix[c] & 4) && type[c] !== SOLID && type[c - sz] !== SOLID) {
            const x = (i - 0.5) * hx, y = (j - 0.5) * hy, z = (k - 1) * hz;
            const ww = w0[c], uu = this.#sample(u0, 1, 0.5, 0.5, x, y, z), vv = this.#sample(v0, 0.5, 1, 0.5, x, y, z);
            w[c] = this.#sample(w0, 0.5, 0.5, 1, x - dt * uu, y - dt * vv, z - dt * ww);
          }
        }
    // หน้าขอบบน (j = NY−1 สำหรับ v) และขอบลึก (k = NZ−1 สำหรับ w) ถูกกำหนดโดย fixed/ผนัง
  }

  /* ───────── ความหนืดปั่นป่วน + การแพร่ของโมเมนตัม ───────── */

  #turbulence(dt) {
    const { u, v, w, nut, sy, sz, hx, hy, hz } = this;
    const delta = Math.cbrt(hx * hy * hz), cd = (CS * delta) ** 2;
    const lim = 0.4 / (dt * (2 / (hx * hx) + 2 / (hy * hy) + 2 / (hz * hz)));
    for (const c of this.cells) {
      const dudx = (u[c + 1] - u[c]) / hx, dvdy = (v[c + sy] - v[c]) / hy, dwdz = (w[c + sz] - w[c]) / hz;
      const dudy = 0.25 * (u[c + sy] + u[c + sy + 1] - u[c - sy] - u[c - sy + 1]) / hy;
      const dudz = 0.25 * (u[c + sz] + u[c + sz + 1] - u[c - sz] - u[c - sz + 1]) / hz;
      const dvdx = 0.25 * (v[c + 1] + v[c + 1 + sy] - v[c - 1] - v[c - 1 + sy]) / hx;
      const dvdz = 0.25 * (v[c + sz] + v[c + sz + sy] - v[c - sz] - v[c - sz + sy]) / hz;
      const dwdx = 0.25 * (w[c + 1] + w[c + 1 + sz] - w[c - 1] - w[c - 1 + sz]) / hx;
      const dwdy = 0.25 * (w[c + sy] + w[c + sy + sz] - w[c - sy] - w[c - sy + sz]) / hy;
      const s2 = 2 * (dudx * dudx + dvdy * dvdy + dwdz * dwdz) + (dudy + dvdx) ** 2 + (dudz + dwdx) ** 2 + (dvdz + dwdy) ** 2;
      const nt = NU_AIR + NU_BG + cd * Math.sqrt(s2);
      nut[c] = nt > lim ? lim : nt;
    }
    // ผนัง/ช่องเปิด: ใช้ค่าของเซลล์อากาศข้างเคียงผ่านการเฉลี่ยด้านล่าง (เซลล์ทึบมีค่า 0 → ลดลงครึ่งหนึ่งใกล้ผนัง)
  }

  #diffuse(dt) {
    const { u, v, w, u0, v0, w0, nut, type, fix, sy, sz, hx, hy, hz, N } = this;
    u0.set(u); v0.set(v); w0.set(w);
    const ix2 = 1 / (hx * hx), iy2 = 1 / (hy * hy), iz2 = 1 / (hz * hz);
    const lap = (f, c) => (f[c + 1] - 2 * f[c] + f[c - 1]) * ix2 + (f[c + sy] - 2 * f[c] + f[c - sy]) * iy2 + (f[c + sz] - 2 * f[c] + f[c - sz]) * iz2;
    for (const c of this.cells) {
      if (type[c - 1] === FLUID && !(fix[c] & 1)) u[c] = u0[c] + dt * 0.5 * (nut[c] + nut[c - 1]) * lap(u0, c);
      if (type[c - sy] === FLUID && !(fix[c] & 2)) v[c] = v0[c] + dt * 0.5 * (nut[c] + nut[c - sy]) * lap(v0, c);
      if (type[c - sz] === FLUID && !(fix[c] & 4)) w[c] = w0[c] + dt * 0.5 * (nut[c] + nut[c - sz]) * lap(w0, c);
    }
    void N;
  }

  #buoyancy(dt) {
    const { v, T, type, fix, sy } = this;
    const kb = G * this.beta * dt, tr = this.tRef;
    for (const c of this.cells) {
      if (type[c - sy] === FLUID && !(fix[c] & 2)) v[c] += kb * (0.5 * (T[c] + T[c - sy]) - tr);
    }
  }

  /* ───────── Projection ───────── */

  /** Preconditioner MIC(0) (Modified Incomplete Cholesky) ของเมทริกซ์ Poisson — เตรียมครั้งเดียวต่อกริด */
  #prepMIC() {
    const { N, type, pm, diag, sy, sz, hx, hy, hz, cells } = this;
    const ix2 = 1 / (hx * hx), iy2 = 1 / (hy * hy), iz2 = 1 / (hz * hz);
    // ขนาดสัมประสิทธิ์นอกแนวทแยงไปยังเพื่อนบ้านด้านบวก (เฉพาะเซลล์อากาศ — ช่องเปิดเป็น Dirichlet)
    const ax = new Float64Array(N), ay = new Float64Array(N), az = new Float64Array(N), pre = new Float64Array(N);
    for (const c of cells) {
      const m = pm[c];
      if ((m & 2) && type[c + 1] === FLUID) ax[c] = ix2;
      if ((m & 8) && type[c + sy] === FLUID) ay[c] = iy2;
      if ((m & 32) && type[c + sz] === FLUID) az[c] = iz2;
    }
    const TAU = 0.97, SIG = 0.25;
    for (const c of cells) {
      const d = diag[c];
      if (!d) continue;
      const a = ax[c - 1] * pre[c - 1], b = ay[c - sy] * pre[c - sy], g = az[c - sz] * pre[c - sz];
      let e = d - a * a - b * b - g * g
        - TAU * (ax[c - 1] * (ay[c - 1] + az[c - 1]) * pre[c - 1] * pre[c - 1]
          + ay[c - sy] * (ax[c - sy] + az[c - sy]) * pre[c - sy] * pre[c - sy]
          + az[c - sz] * (ax[c - sz] + ay[c - sz]) * pre[c - sz] * pre[c - sz]);
      if (e < SIG * d) e = d;
      pre[c] = 1 / Math.sqrt(e);
    }
    this.mic = { ax, ay, az, pre, q: new Float64Array(N), z: new Float64Array(N) };
  }

  /**
   * แก้สมการ Poisson ด้วย Conjugate Gradient + MIC(0) preconditioner (เริ่มจาก φ เดิม)
   * — ลู่เข้าทั้งโดเมน รวมถึงสมดุลมวลรวมผ่านช่องเปิด ซึ่ง SOR ลู่เข้าช้ามาก
   */
  #pcg(maxIt, relTol) {
    const { phi, div, pm, diag, sy, sz, hx, hy, hz, cells } = this;
    const n = cells.length;
    if (!this.mic) this.#prepMIC();
    if (!this.cg) this.cg = { r: new Float64Array(n), p: new Float64Array(n), q: new Float64Array(n), pf: new Float64Array(this.N) };
    const { r, p, q, pf } = this.cg;
    const { ax, ay, az, pre, q: mq, z: mz } = this.mic;
    const ix2 = 1 / (hx * hx), iy2 = 1 / (hy * hy), iz2 = 1 / (hz * hz);
    const apply = (f, out) => {
      for (let t = 0; t < n; t++) {
        const c = cells[t], m = pm[c];
        let s = 0;
        if (m & 1) s += f[c - 1] * ix2;
        if (m & 2) s += f[c + 1] * ix2;
        if (m & 4) s += f[c - sy] * iy2;
        if (m & 8) s += f[c + sy] * iy2;
        if (m & 16) s += f[c - sz] * iz2;
        if (m & 32) s += f[c + sz] * iz2;
        out[t] = diag[c] * f[c] - s;
      }
    };
    // z = M⁻¹ r (แทนค่าไปหน้าแล้วย้อนกลับ) — ผลอยู่ใน mz (กริดเต็ม)
    const precond = () => {
      for (let t = 0; t < n; t++) {
        const c = cells[t];
        mq[c] = (r[t] + ax[c - 1] * pre[c - 1] * mq[c - 1] + ay[c - sy] * pre[c - sy] * mq[c - sy] + az[c - sz] * pre[c - sz] * mq[c - sz]) * pre[c];
      }
      for (let t = n - 1; t >= 0; t--) {
        const c = cells[t], pc = pre[c];
        mz[c] = (mq[c] + pc * (ax[c] * mz[c + 1] + ay[c] * mz[c + sy] + az[c] * mz[c + sz])) * pc;
      }
    };
    for (let t = 0; t < n; t++) pf[cells[t]] = phi[cells[t]];
    apply(pf, q);
    let bn = 0;
    for (let t = 0; t < n; t++) { const b = -div[cells[t]]; r[t] = b - q[t]; bn += b * b; }
    precond();
    let rz = 0;
    for (let t = 0; t < n; t++) { const z = mz[cells[t]]; p[t] = z; rz += r[t] * z; }
    const tol = Math.max(1e-30, bn * relTol * relTol);
    let it = 0;
    for (; it < maxIt; it++) {
      let rn = 0;
      for (let t = 0; t < n; t++) rn += r[t] * r[t];
      if (rn <= tol) break;
      for (let t = 0; t < n; t++) pf[cells[t]] = p[t];
      apply(pf, q);
      let pq = 0;
      for (let t = 0; t < n; t++) pq += p[t] * q[t];
      if (!(pq > 0)) break;
      const al = rz / pq;
      for (let t = 0; t < n; t++) { phi[cells[t]] += al * p[t]; r[t] -= al * q[t]; }
      precond();
      let rz2 = 0;
      for (let t = 0; t < n; t++) rz2 += r[t] * mz[cells[t]];
      const be = rz2 / rz; rz = rz2;
      for (let t = 0; t < n; t++) p[t] = mz[cells[t]] + be * p[t];
    }
    return it;
  }

  project(iters, relTol = 1e-5) {
    const { u, v, w, phi, div, pm, diag, sy, sz, hx, hy, hz, cells } = this;
    const ix = 1 / hx, iy = 1 / hy, iz = 1 / hz;
    let mean = 0;
    for (const c of cells) {
      const d = (u[c + 1] - u[c]) * ix + (v[c + sy] - v[c]) * iy + (w[c + sz] - w[c]) * iz;
      div[c] = d; mean += d;
    }
    // ห้องปิด (ไม่มีช่องเปิด): ปัญหา Neumann ล้วน — ตัดค่าเฉลี่ยเศษทศนิยมออกให้แก้ได้
    if (!this.hasOpen) { mean /= cells.length; for (const c of cells) div[c] -= mean; }
    this.pIt = this.#pcg(iters, relTol);
    // แก้ความเร็วบนหน้าอิสระ (เซลล์ช่องเปิดมี φ = 0)
    let e2 = 0, vmax = 0, rate = 0;
    for (const c of cells) {
      const m = pm[c];
      if (m & 1) u[c] -= (phi[c] - phi[c - 1]) * ix;
      if (m & 4) v[c] -= (phi[c] - phi[c - sy]) * iy;
      if (m & 16) w[c] -= (phi[c] - phi[c - sz]) * iz;
      if ((m & 2) && this.type[c + 1] === OPEN) u[c + 1] -= (0 - phi[c]) * ix;
      if ((m & 8) && this.type[c + sy] === OPEN) v[c + sy] -= (0 - phi[c]) * iy;
      if ((m & 32) && this.type[c + sz] === OPEN) w[c + sz] -= (0 - phi[c]) * iz;
    }
    for (const c of cells) {
      const d = (u[c + 1] - u[c]) * ix + (v[c + sy] - v[c]) * iy + (w[c + sz] - w[c]) * iz;
      e2 += d * d;
      const au = Math.max(Math.abs(u[c]), Math.abs(u[c + 1])), av = Math.max(Math.abs(v[c]), Math.abs(v[c + sy])), aw = Math.max(Math.abs(w[c]), Math.abs(w[c + sz]));
      const m = Math.max(au, av, aw);
      if (m > vmax) vmax = m;
      const r = au * ix + av * iy + aw * iz;
      if (r > rate) rate = r;
    }
    this.vmax = vmax; this.rate = rate;
    this.divErr = Math.sqrt(e2 / cells.length) * Math.min(hx, hy, hz) / Math.max(0.2, vmax);
  }

  /* ───────── เครื่องปรับอากาศ ───────── */

  #updateSupply(dt) {
    const { T, rho, cp } = this;
    this.units.forEach((U, n) => {
      const st = this.unitState[n];
      let s = 0, a = 0;
      for (const r of U.ret) { s += T[r.cell] * r.w; a += r.w; }
      const Tret = a ? s / a : st.Tret;
      const Q = U.q, oa = U.oa;
      const Tmix = (Tret * (Q - oa) + this.tOut * oa) / Q;
      // เทอร์โมสตัทตามอุณหภูมิลมกลับ แถบสัดส่วน 1 K (เต็มกำลังที่ setpoint + 0.5)
      const f = Math.max(0, Math.min(1, Tret - U.o.setpoint + 0.5));
      const qMax = Math.max(0, Math.min(U.sens, rho * cp * Q * (Tmix - T_MIN_SUPPLY)));
      const target = f * qMax;
      if (dt > 0) st.q += (target - st.q) * Math.min(1, dt / 20);
      else st.q = Math.min(st.q, qMax);
      st.Tret = Tret; st.Tmix = Tmix;
      st.Tsup = Tmix - st.q / (rho * cp * Q);
      st.load = st.q / Math.max(1, U.sens);
      for (const c of U.sup) T[c] = st.Tsup;
    });
    for (const O of this.openings) {
      if (O.kind !== 'supply') continue;
      for (const sc of this.supplyCells) if (sc.src === O.src) T[sc.solid] = this.tOut;
    }
  }

  /* ───────── การพาความร้อน (explicit upwind, อนุรักษ์) ───────── */

  #transportT(dt) {
    const { T, T0, u, v, w, nut, type, sy, sz, hx, hy, hz, qT, rho, cp, vcell } = this;
    T0.set(T);
    const ax = hy * hz, ay = hx * hz, az = hx * hy;
    const kx = ax / hx, ky = ay / hy, kz = az / hz;
    const iv = dt / vcell, src = dt / (rho * cp * vcell);
    // flux ผ่านหน้า (a → b ตามแกนบวก) — คืน flux ปริมาตร × ค่า (บวก = ไหลไปทาง b)
    const flux = (a, b, vel, area, kd) => {
      const ta = type[a], tb = type[b];
      if (ta === SOLID && tb === SOLID) return 0;
      const F = vel * area;
      let adv = F > 0 ? F * T0[a] : F * T0[b];
      if (ta !== SOLID && tb !== SOLID) adv -= (0.5 * (nut[a] + nut[b]) / PR_T + 2e-5) * kd * (T0[b] - T0[a]) * (ta === OPEN || tb === OPEN ? 0 : 1);
      return adv;
    };
    for (const c of this.cells) {
      const fin = flux(c - 1, c, u[c], ax, kx) - flux(c, c + 1, u[c + 1], ax, kx)
        + flux(c - sy, c, v[c], ay, ky) - flux(c, c + sy, v[c + sy], ay, ky)
        + flux(c - sz, c, w[c], az, kz) - flux(c, c + sz, w[c + sz], az, kz);
      T[c] = T0[c] + fin * iv + qT[c] * src;
    }
  }

  /* ───────── สเต็ปเวลาของขั้นที่ 1 ───────── */

  step() {
    const h = Math.min(this.hx, this.hy, this.hz);
    const dt = Math.min(0.3, CFL / Math.max(0.6 / h, this.rate));
    this.dt = dt;
    [this.u, this.u0] = [this.u0, this.u]; [this.v, this.v0] = [this.v0, this.v]; [this.w, this.w0] = [this.w0, this.w];
    this.u.set(this.u0); this.v.set(this.v0); this.w.set(this.w0);
    this.#advect(dt);
    this.#buoyancy(dt);
    this.#turbulence(dt);
    this.#diffuse(dt);
    this.#applyJets();
    this.#applyFixed(this.u, this.v, this.w);
    this.project(300);
    // อุณหภูมิ: สเต็ปย่อยตาม CFL ของวิธี explicit (รวมการแพร่)
    const lim = this.#scalarRate();
    const ns = Math.max(1, Math.ceil(dt * lim / 0.85));
    for (let s = 0; s < ns; s++) { this.#updateSupply(dt / ns); this.#transportT(dt / ns); }
    this.time += dt; this.steps++;
    this.#accumulate(dt);
  }

  #scalarRate() {
    const { u, v, w, nut, sy, sz, hx, hy, hz } = this;
    let mx = 0;
    const kx = 2 / (hx * hx), ky = 2 / (hy * hy), kz = 2 / (hz * hz);
    for (const c of this.cells) {
      const out = Math.max(0, -u[c]) / hx + Math.max(0, u[c + 1]) / hx + Math.max(0, -v[c]) / hy + Math.max(0, v[c + sy]) / hy
        + Math.max(0, -w[c]) / hz + Math.max(0, w[c + sz]) / hz;
      const d = (nut[c] / PR_T + 2e-5) * (kx + ky + kz);
      if (out + d > mx) mx = out + d;
    }
    return mx;
  }

  /** ค่าเฉลี่ยตามเวลาแบบ exponential + ค่าติดตามการลู่เข้าในโซนผู้อยู่อาศัย */
  #accumulate(dt) {
    const a = this.time < 20 ? 1 : Math.min(1, dt / EMA_TAU);
    const pairs = [[this.mu, this.u], [this.mv, this.v], [this.mw, this.w], [this.mT, this.T], [this.mnut, this.nut]];
    for (const [m, f] of pairs) for (let c = 0; c < this.N; c++) m[c] += a * (f[c] - m[c]);
    if (this.steps % 5 === 0) {
      const z = this.zoneStats(this.T, this.u, this.v, this.w);
      this.monitor.tz.push([this.time, z.tMean]); this.monitor.vz.push([this.time, z.vMean]);
      this.history.push({ t: this.time, T: z.tMean, V: z.vMean, q: this.unitState.reduce((s, x) => s + x.q, 0) });
    }
  }

  /** ค่าเฉลี่ยในโซนผู้อยู่อาศัย (ความสูง zoneLow–zoneHigh) */
  zoneStats(T, u, v, w) {
    const { sy, sz, hy, NY } = this;
    const lo = this.p.sim.zoneLow, hi = this.p.sim.zoneHigh;
    let st = 0, sv = 0, n = 0;
    for (const c of this.cells) {
      const j = Math.floor(c / sy) % NY, y = (j - 0.5) * hy;
      if (y < lo || y > hi) continue;
      st += T[c];
      sv += Math.hypot(0.5 * (u[c] + u[c + 1]), 0.5 * (v[c] + v[c + sy]), 0.5 * (w[c] + w[c + sz]));
      n++;
    }
    return { tMean: st / Math.max(1, n), vMean: sv / Math.max(1, n) };
  }

  /** ขั้นที่ 1 ลู่เข้า: ค่าเฉลี่ย T และความเร็วในโซนผู้อยู่อาศัยนิ่งในช่วง 90 วินาทีล่าสุด */
  flowConverged() {
    const tMin = Math.max(150, 2 * this.mesh.volume / Math.max(0.05, this.units.reduce((s, U) => s + U.q, 0) + 0.01));
    if (this.time < Math.min(tMin, this.p.sim.tFlow * 0.6)) return false;
    const h = this.history;
    if (h.length < 10) return false;
    const now = h[h.length - 1];
    const old = h.find(x => x.t >= now.t - 90);
    if (!old || now.t - old.t < 60) return false;
    const win = h.filter(x => x.t >= now.t - 90);
    const tmax = Math.max(...win.map(x => x.T)), tmin = Math.min(...win.map(x => x.T));
    const vavg = win.reduce((s, x) => s + x.V, 0) / win.length;
    const vmax = Math.max(...win.map(x => x.V)), vmin = Math.min(...win.map(x => x.V));
    return tmax - tmin < 0.1 && (vmax - vmin) < 0.12 * Math.max(0.05, vavg);
  }

  /* ───────── ขั้นที่ 2: CO2 / PM2.5 บนสนามลมเฉลี่ย ───────── */

  /**
   * เตรียมสัมประสิทธิ์ upwind แบบ implicit: aP·φP = Σ a_nb·φ_nb + b
   * (ต่อเซลล์, หน่วย m³/s) — เพื่อนบ้านเป็นเซลล์อากาศ ช่องเปิด (ค่าภายนอก) หรือเซลล์ทึบหลังช่องลมจ่าย (ค่าลมจ่าย)
   */
  prepareScalars() {
    const { mu, mv, mw, mnut, type, sy, sz, hx, hy, hz, N } = this;
    // ฉายสนามลมเฉลี่ยให้ divergence-free อีกครั้ง (ค่าเฉลี่ยของสนามที่แทบไม่มี divergence)
    this.u.set(mu); this.v.set(mv); this.w.set(mw);
    this.#applyFixed(this.u, this.v, this.w);
    this.project(3000, 1e-9);
    const u = this.u, v = this.v, w = this.w;
    const ax = hy * hz, ay = hx * hz, az = hx * hy;
    const A = new Float32Array(N * 6), aP = new Float32Array(N);
    const offs = [-1, 1, -sy, sy, -sz, sz];
    for (const c of this.cells) {
      // flux ออกจากเซลล์ทั้งหกหน้า
      const Fo = [-u[c] * ax, u[c + 1] * ax, -v[c] * ay, v[c + sy] * ay, -w[c] * az, w[c + sz] * az];
      const kd = [ax / hx, ax / hx, ay / hy, ay / hy, az / hz, az / hz];
      let p = 0;
      for (let f = 0; f < 6; f++) {
        const nb = c + offs[f], tn = type[nb];
        const F = Fo[f];
        const D = tn === FLUID ? (0.5 * (mnut[c] + mnut[nb]) / SC_T + 2e-5) * kd[f] : 0;
        p += Math.max(F, 0) + D;
        A[c * 6 + f] = Math.max(-F, 0) + D;
      }
      aP[c] = p;
    }
    this.A6 = A; this.aP = aP; this.offs = offs;
  }

  /** ค่าลมจ่ายของเครื่องและ Fresh air สำหรับ CO2 (C) และ PM2.5 (P) — เขียนลงเซลล์ทึบหลังช่องลมจ่าย */
  #scalarBC() {
    const { C, P } = this;
    const s = this.p.site;
    this.units.forEach((U, n) => {
      const st = this.unitState[n];
      let sc = 0, spm = 0, a = 0;
      for (const r of U.ret) { sc += C[r.cell] * r.w; spm += P[r.cell] * r.w; a += r.w; }
      st.Cret = sc / a; st.Pret = spm / a;
      const Q = U.q, oa = U.oa;
      st.Csup = (st.Cret * (Q - oa) + s.co2Out * oa) / Q;
      st.Psup = (st.Pret * (Q - oa) + s.pmOut * oa) / Q * (1 - U.o.filter / 100);
      for (const c of U.sup) { C[c] = st.Csup; P[c] = st.Psup; }
    });
    for (const O of this.openings) {
      if (O.kind !== 'supply') continue;
      const f = 1 - (O.o.filter || 0) / 100;
      for (const sc of this.supplyCells) if (sc.src === O.src) { C[sc.solid] = s.co2Out; P[sc.solid] = s.pmOut * f; }
    }
  }

  /** เริ่มขั้นที่ 2: ค่าเริ่มต้นในห้อง และค่าภายนอกในเซลล์ช่องเปิด */
  initScalars() {
    const { C, P, type, N } = this;
    const { init, site } = this.p;
    for (let c = 0; c < N; c++) {
      C[c] = type[c] === OPEN ? site.co2Out : init.co2;
      P[c] = type[c] === OPEN ? site.pmOut : init.pm;
    }
    this.#scalarBC();
    this.sTime = 0;
    this.scalarHist = [];
    this.#recordScalars();
  }

  /**
   * ก้าวเวลา implicit หนึ่งครั้ง (Δt วินาที) — Symmetric Gauss–Seidel จนค่าเปลี่ยนน้อยกว่าเกณฑ์
   * คืนค่าการเปลี่ยนแปลงสัมพัทธ์สูงสุดเทียบก้าวก่อนหน้า (ใช้ตัดสินสภาวะคงตัว)
   */
  scalarStep(dts) {
    const { C, P, A6, aP, offs, vcell, qC, qP, cells } = this;
    const kDep = (this.p.pmDecay || 0) / 3600;
    const Cold = C.slice(), Pold = P.slice();
    const vt = vcell / dts;
    const sweep = (q0, q1, dq) => {
      let mx = 0;
      for (let q = q0; q !== q1; q += dq) {
        const c = cells[q], b = c * 6;
        let sc = 0, sp = 0;
        for (let f = 0; f < 6; f++) {
          const a = A6[b + f];
          if (a) { const nb = c + offs[f]; sc += a * C[nb]; sp += a * P[nb]; }
        }
        const nc = (sc + vt * Cold[c] + qC[c] * 1e6) / (aP[c] + vt);
        const np = (sp + vt * Pold[c] + qP[c]) / (aP[c] + vt + kDep * vcell);
        const d = Math.abs(nc - C[c]);
        if (d > mx) mx = d;
        C[c] = nc; P[c] = np;
      }
      return mx;
    };
    // ผลรวม residual ทั้งห้อง (สมดุลมวลรวม) ของ C และ P
    const resid = () => {
      let rc = 0, rp = 0;
      for (const c of cells) {
        const b = c * 6;
        let sc = 0, sp = 0;
        for (let f = 0; f < 6; f++) {
          const a = A6[b + f];
          if (a) { const nb = c + offs[f]; sc += a * C[nb]; sp += a * P[nb]; }
        }
        rc += sc + vt * Cold[c] + qC[c] * 1e6 - (aP[c] + vt) * C[c];
        rp += sp + vt * Pold[c] + qP[c] - (aP[c] + vt + kDep * vcell) * P[c];
      }
      return [rc, rp];
    };
    const shift = (dc, dp) => { for (const c of cells) { C[c] += dc; P[c] += dp; } this.#scalarBC(); };
    // แก้แบบเลื่อนทั้งห้องให้สมดุลมวลรวมถูกต้องทุกรอบ (block correction) — Gauss–Seidel แก้การกระจายเชิงพื้นที่
    const correct = () => {
      const [r0c, r0p] = resid();
      shift(1, 1);
      const [r1c, r1p] = resid();
      const dc = r0c - r1c > 1e-12 ? r0c / (r0c - r1c) : 0, dp = r0p - r1p > 1e-12 ? r0p / (r0p - r1p) : 0;
      shift(dc - 1, dp - 1);
    };
    correct();
    for (let it = 0; it < 150; it++) {
      const m1 = sweep(0, cells.length, 1);
      this.#scalarBC();
      const m2 = sweep(cells.length - 1, -1, -1);
      this.#scalarBC();
      correct();
      if (Math.max(m1, m2) < 0.02 && it > 1) break;
    }
    this.sTime += dts;
    let dmax = 0;
    for (const c of cells) {
      const d = Math.abs(C[c] - Cold[c]) / Math.max(1, Math.abs(C[c] - this.p.site.co2Out) + 50) + Math.abs(P[c] - Pold[c]) / Math.max(1, P[c] + 5);
      if (d > dmax) dmax = d;
    }
    this.#recordScalars();
    return dmax;
  }

  #recordScalars() {
    const z = this.zoneMean([this.C, this.P]);
    this.scalarHist.push({ t: this.sTime, C: z[0], P: z[1] });
  }

  zoneMean(fields) {
    const { sy, hy, NY } = this;
    const lo = this.p.sim.zoneLow, hi = this.p.sim.zoneHigh;
    const s = fields.map(() => 0);
    let n = 0;
    for (const c of this.cells) {
      const j = Math.floor(c / sy) % NY, y = (j - 0.5) * hy;
      if (y < lo || y > hi) continue;
      fields.forEach((f, q) => { s[q] += f[c]; });
      n++;
    }
    return s.map(x => x / Math.max(1, n));
  }

  /* ───────── ผลลัพธ์ ───────── */

  /** สนามค่ากลางเซลล์สำหรับแสดงผล (ใช้ค่าเฉลี่ยตามเวลา) — เซลล์ที่ไม่ใช่อากาศ = NaN */
  fields() {
    const { N, type, sy, sz, cells } = this;
    const u = this.u, v = this.v, w = this.w;
    const T = new Float32Array(N).fill(NaN), C = new Float32Array(N).fill(NaN), P = new Float32Array(N).fill(NaN);
    const uc = new Float32Array(N), vc = new Float32Array(N), wc = new Float32Array(N), V = new Float32Array(N).fill(NaN);
    for (const c of cells) {
      T[c] = this.mT[c]; C[c] = this.C[c]; P[c] = this.P[c];
      uc[c] = 0.5 * (u[c] + u[c + 1]); vc[c] = 0.5 * (v[c] + v[c + sy]); wc[c] = 0.5 * (w[c] + w[c + sz]);
      V[c] = Math.hypot(uc[c], vc[c], wc[c]);
    }
    void type;
    return { T, C, P, V, u: uc, v: vc, w: wc };
  }

  /** สรุปผลทั้งหมดสำหรับหน้า ผลลัพธ์ */
  report() {
    const p = this.p, L = p.limits;
    const f = this.fields();
    const { sy, hy, NY, vcell } = this;
    const lo = p.sim.zoneLow, hi = p.sim.zoneHigh;
    const acc = { T: [], V: [], C: [], P: [] };
    for (const c of this.cells) {
      const j = Math.floor(c / sy) % NY, y = (j - 0.5) * hy;
      if (y < lo || y > hi) continue;
      acc.T.push(f.T[c]); acc.V.push(f.V[c]); acc.C.push(f.C[c]); acc.P.push(f.P[c]);
    }
    const st = (a) => {
      let s = 0, mn = Infinity, mx = -Infinity;
      for (const x of a) { s += x; if (x < mn) mn = x; if (x > mx) mx = x; }
      return { mean: s / Math.max(1, a.length), min: mn, max: mx };
    };
    const frac = (a, fn) => a.filter(fn).length / Math.max(1, a.length);
    const zone = {
      T: { ...st(acc.T), inBand: frac(acc.T, x => x >= L.tLow && x <= L.tHigh) },
      V: { ...st(acc.V), over: frac(acc.V, x => x > L.vDraft) },
      C: { ...st(acc.C), over: frac(acc.C, x => x > L.co2) },
      P: { ...st(acc.P), over: frac(acc.P, x => x > L.pm25) },
      volume: acc.T.length * vcell,
    };
    // รายคน: ค่าเฉลี่ยรอบศีรษะ (ช่วงหายใจ)
    const people = this.people.map(pp => {
      const m = (fl) => pp.cells.reduce((s, c) => s + fl[c], 0) / Math.max(1, pp.cells.length);
      return { name: pp.o.name, T: m(f.T), V: m(f.V), C: m(f.C), P: m(f.P) };
    });
    const units = this.units.map((U, n) => {
      const s = this.unitState[n];
      return {
        name: U.o.name, kind: U.o.kind, model: U.o.model, q: U.q, oa: U.oa, Tret: s.Tret, Tsup: s.Tsup, cool: s.q,
        sens: U.sens, load: s.load, Cret: s.Cret, Csup: s.Csup, Pret: s.Pret, Psup: s.Psup, vSup: U.vSup, filter: U.o.filter,
      };
    });
    // ตรวจกับแบบผสมสมบูรณ์ (well-mixed) — ใช้ตรวจสอบความสมเหตุสมผลของผล
    const s = p.site;
    const qOA = this.openings.filter(o => o.kind === 'supply').reduce((a, o) => a + o.q, 0) + this.units.reduce((a, U) => a + U.oa, 0);
    const qOAeffPM = this.openings.filter(o => o.kind === 'supply').reduce((a, o) => a + o.q * (1 - (o.o.filter || 0) / 100), 0)
      + this.units.reduce((a, U) => a + U.oa * (1 - U.o.filter / 100), 0);
    const qOpenIn = this.#openInflow();
    const G = this.mesh.co2Source / 1000 / 3600;   // m³/s
    const vent = qOA + qOpenIn;
    const co2WM = vent > 1e-4 ? s.co2Out + G / vent * 1e6 : null;
    const pmSrc = this.mesh.pmSource * 1000 / 3600;  // µg/s
    const clean = this.units.reduce((a, U) => a + (U.q - U.oa) * U.o.filter / 100, 0);
    const pmWM = (qOAeffPM * s.pmOut + qOpenIn * s.pmOut + pmSrc) / Math.max(1e-6, vent + clean + (p.pmDecay / 3600) * this.mesh.volume);
    const cool = this.unitState.reduce((a, x) => a + x.q, 0);
    return {
      zone, people, units, time: this.time, steps: this.steps, sTime: this.sTime, history: this.history, scalarHist: this.scalarHist,
      check: { co2WM, pmWM, vent: vent * 3600, ach: vent * 3600 / this.mesh.volume, qOpenIn: qOpenIn * 3600 },
      heat: { loads: this.mesh.heatTotal, cool, oaLoad: this.#oaLoad() },
      grid: { nx: this.nx, ny: this.ny, nz: this.nz, cells: this.nFluid, cell: this.cell },
    };
  }

  #openInflow() {
    const { u, v, w, type, sy, sz, hx, hy, hz } = this;
    let q = 0;
    for (const c of this.cells) {
      if (type[c - 1] === OPEN && u[c] > 0) q += u[c] * hy * hz;
      if (type[c + 1] === OPEN && u[c + 1] < 0) q -= u[c + 1] * hy * hz;
      if (type[c - sz] === OPEN && w[c] > 0) q += w[c] * hx * hy;
      if (type[c + sz] === OPEN && w[c + sz] < 0) q -= w[c + sz] * hx * hy;
      if (type[c + sy] === OPEN && v[c + sy] < 0) q -= v[c + sy] * hx * hz;
    }
    return q;
  }

  #oaLoad() {
    // ภาระความร้อนจาก Fresh air ที่เข้าทางคอยล์ของเครื่อง duct (ส่วนที่เข้าห้องโดยตรงรวมอยู่ในอุณหภูมิห้องแล้ว)
    return this.units.reduce((a, U, n) => a + this.rho * this.cp * U.oa * (this.tOut - this.unitState[n].Tret), 0);
  }
}
