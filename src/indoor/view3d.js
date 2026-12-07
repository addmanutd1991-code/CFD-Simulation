/*
 * view3d.js — ภาพ 3D ของโหมด Indoor (three.js): ห้อง วัตถุ และระนาบผลลัพธ์พร้อมลูกศรทิศทางลม
 * หมุน = ลากปุ่มซ้าย · เลื่อน = ลากปุ่มขวา · ซูม = ล้อเมาส์
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { unitSpec, unitBox, personBox, frontDir } from './scene.js';
import { slice, sliceImage, fieldRange } from './fieldmap.js';
import { COL } from './plan.js';

export function createView3D(host, api) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.2);
  sun.position.set(5, 10, 7);
  scene.add(sun);
  const group = new THREE.Group();
  scene.add(group);
  let roomKey = '', raf = 0, visible = false;

  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const mat = (c, o = 1) => new THREE.MeshStandardMaterial({ color: c, transparent: o < 1, opacity: o, roughness: 0.8, side: o < 1 ? THREE.DoubleSide : THREE.FrontSide });

  function box(x0, x1, y0, y1, z0, z1, m) {
    const g = new THREE.BoxGeometry(Math.max(0.01, x1 - x0), Math.max(0.01, y1 - y0), Math.max(0.01, z1 - z0));
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    group.add(mesh);
    return mesh;
  }
  function plate(x, y, z, w, d, c, o = 1) { return box(x - w / 2, x + w / 2, y - 0.012, y, z - d / 2, z + d / 2, mat(c, o)); }

  function rebuild() {
    for (const c of [...group.children]) { group.remove(c); c.geometry?.dispose(); c.material?.map?.dispose(); c.material?.dispose(); }
    const p = api.project(), st = api.view();
    const { w, d, h } = p.room;
    scene.background = new THREE.Color(css('--vp') || '#1a2530');
    // พื้น + เส้นขอบห้อง
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat(0x9aa6b0, 1));
    floor.rotation.x = -Math.PI / 2; floor.position.set(w / 2, 0, d / 2);
    group.add(floor);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d)), new THREE.LineBasicMaterial({ color: 0x5a6b78 }));
    edges.position.set(w / 2, h / 2, d / 2);
    group.add(edges);
    // ผนังด้านหลัง (เหนือ/ตะวันตก) โปร่งแสง
    const wallM = mat(0xc8d2da, 0.18);
    box(0, w, 0, h, -0.02, 0, wallM);
    box(-0.02, 0, 0, h, 0, d, wallM);
    const res = st.results ? api.result() : null;
    const fade = res ? 0.45 : 1;
    for (const o of p.objects) {
      if (o.type === 'block') box(o.x - o.w / 2, o.x + o.w / 2, o.y, o.y + o.h, o.z - o.d / 2, o.z + o.d / 2, mat(0x8a9aa8, fade));
      else if (o.type === 'source') box(o.x - o.w / 2, o.x + o.w / 2, o.y, o.y + o.h, o.z - o.d / 2, o.z + o.d / 2, mat(0xef6b5b, o.solid ? fade : 0.35));
      else if (o.type === 'person') {
        const [pw, pd, ph] = personBox(o);
        const body = new THREE.Mesh(new THREE.CylinderGeometry(pw * 0.42, pw * 0.42, ph - 0.25, 14), mat(0xf0a04b, fade));
        body.position.set(o.x, (ph - 0.25) / 2, o.z); group.add(body);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), mat(0xe8b98a, fade));
        head.position.set(o.x, ph - 0.12, o.z); group.add(head);
        void pd;
      } else if (o.type === 'unit') {
        const sp = unitSpec(o);
        const um = mat(0xeaf2f7, 1);
        if (o.kind === 'wall' || o.kind === 'ceiling') {
          const b = unitBox(o, p.room);
          box(b[0], b[1], b[2], b[3], b[4], b[5], um);
        } else if (o.kind === 'cassette') {
          const pan = sp.body[0];
          plate(o.x, h, o.z, pan, pan, 0xeaf2f7);
          plate(o.x, h - 0.004, o.z, 0.6, 0.6, 0x7fa7c0);
        } else if (o.kind === 'cassette1') {
          const [pw, , pd] = sp.body, al = o.rot % 180 === 0;
          plate(o.x, h, o.z, al ? pw : pd, al ? pd : pw, 0xeaf2f7);
          const [fx, fz] = frontDir(o.rot), rOff = -pd * 0.22, rl = pw * 0.85, rd = pd * 0.42;
          plate(o.x + fx * rOff, h - 0.004, o.z + fz * rOff, al ? rl : rd, al ? rd : rl, 0x7fa7c0);
        } else {
          for (const q of o.diffusers) plate(q.x, h, q.z, q.w, q.d, 0xeaf2f7);
          plate(o.ret.x, h, o.ret.z, o.ret.w, o.ret.d, 0x7fa7c0);
          const [bw, bh, bd] = sp.body;
          const g = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(bw, bh, bd)), new THREE.LineBasicMaterial({ color: 0x4fc3f7 }));
          g.position.set(o.x, h + bh / 2 + 0.05, o.z); group.add(g);
        }
      } else if (o.type === 'opening') {
        const c = new THREE.Color(COL[o.kind] || COL.open);
        const m = mat(c, 0.85);
        const t = 0.03;
        if (o.face === 'ymax') box(o.pos - o.w / 2, o.pos + o.w / 2, h - t, h, o.y - o.h / 2, o.y + o.h / 2, m);
        else {
          const y0 = Math.max(0, o.y - o.h / 2), y1 = Math.min(h, o.y + o.h / 2) + (o.h < 0.05 ? 0.03 : 0);
          if (o.face === 'zmin') box(o.pos - o.w / 2, o.pos + o.w / 2, y0, y1, 0, t, m);
          if (o.face === 'zmax') box(o.pos - o.w / 2, o.pos + o.w / 2, y0, y1, d - t, d, m);
          if (o.face === 'xmin') box(0, t, y0, y1, o.pos - o.w / 2, o.pos + o.w / 2, m);
          if (o.face === 'xmax') box(w - t, w, y0, y1, o.pos - o.w / 2, o.pos + o.w / 2, m);
        }
      }
    }
    if (res) addSlice(res, p, st);
    const key = `${w}|${d}|${h}`;
    if (key !== roomKey) { roomKey = key; fit(); }
    render();
  }

  function addSlice(res, p, st) {
    const { w, d, h } = p.room;
    const sl = slice(res, st.field, st.plane, st.pos);
    const cv = document.createElement('canvas');
    cv.width = sl.w; cv.height = sl.h;
    cv.getContext('2d').putImageData(sliceImage(sl, fieldRange(st.field, res, p)), 0, 0);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    const m = new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false });
    let geo, mesh;
    if (st.plane === 'y') {
      geo = new THREE.PlaneGeometry(w, d);
      mesh = new THREE.Mesh(geo, m);
      mesh.rotation.x = -Math.PI / 2;            // แถวบนของภาพ (z = 0) อยู่ด้านเหนือ
      mesh.position.set(w / 2, st.pos, d / 2);
    } else if (st.plane === 'x') {
      geo = new THREE.PlaneGeometry(d, h);
      mesh = new THREE.Mesh(geo, m);
      mesh.rotation.y = -Math.PI / 2;            // แนวนอนของภาพ = +z
      mesh.position.set(st.pos, h / 2, d / 2);
    } else {
      geo = new THREE.PlaneGeometry(w, h);
      mesh = new THREE.Mesh(geo, m);
      mesh.position.set(w / 2, h / 2, st.pos);
    }
    group.add(mesh);
    if (!st.arrows) return;
    // ลูกศรในระนาบ
    const pts = [];
    const step = Math.max(1, Math.round(0.35 / Math.min(sl.du, sl.dv)));
    const vmax = Math.max(0.3, res.report.zone.V.max);
    const len = Math.min(sl.du, sl.dv) * step * 0.9;
    const P = (a, b) => (st.plane === 'y' ? [a, st.pos + 0.01, b] : st.plane === 'x' ? [st.pos + 0.01, h - b, a] : [a, h - b, st.pos + 0.01]);
    for (let b = Math.floor(step / 2); b < sl.h; b += step)
      for (let a = Math.floor(step / 2); a < sl.w; a += step) {
        const q = a + b * sl.w;
        if (!Number.isFinite(sl.val[q])) continue;
        const du = sl.au[q], dv = st.plane === 'y' ? sl.av[q] : -sl.av[q];
        const mg = Math.hypot(du, dv);
        if (mg < 0.02) continue;
        const l = len * Math.min(1, Math.sqrt(mg / vmax)), ux = du / mg, uy = dv / mg;
        const ca = (a + 0.5) * sl.du, cb = (b + 0.5) * sl.dv;
        const a1 = ca - ux * l / 2, b1 = cb - uy * l / 2, a2 = ca + ux * l / 2, b2 = cb + uy * l / 2;
        const hs = l * 0.3;
        pts.push(...P(a1, b1), ...P(a2, b2));
        pts.push(...P(a2, b2), ...P(a2 - ux * hs - uy * hs * 0.6, b2 - uy * hs + ux * hs * 0.6));
        pts.push(...P(a2, b2), ...P(a2 - ux * hs + uy * hs * 0.6, b2 - uy * hs - ux * hs * 0.6));
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x14202a })));
  }

  function fit() {
    const p = api.project();
    const { w, d, h } = p.room;
    const r = Math.hypot(w, d, h);
    controls.target.set(w / 2, h * 0.35, d / 2);
    camera.position.set(w / 2 + r * 0.55, h + r * 0.75, d / 2 + r * 0.95);
    controls.update();
  }

  function resize() {
    const r = host.getBoundingClientRect();
    if (!r.width) return;
    renderer.setSize(r.width, r.height);
    camera.aspect = r.width / r.height;
    camera.updateProjectionMatrix();
    render();
  }

  function render() { renderer.render(scene, camera); }
  function loop() {
    raf = 0;
    if (!visible) return;
    controls.update();
    render();
    raf = requestAnimationFrame(loop);
  }

  new ResizeObserver(resize).observe(host);
  return {
    rebuild,
    resize,
    fit() { fit(); render(); },
    show(on) {
      visible = on;
      if (on) { resize(); rebuild(); if (!raf) raf = requestAnimationFrame(loop); }
    },
    capture() { render(); return renderer.domElement.toDataURL('image/png'); },
  };
}
