/*
 * viewer.js — มุมมองสามมิติ (three.js)
 *
 * หน้าที่: วาดวัตถุในฉาก ป้ายชื่อ ไม้บรรทัดบนพื้น ระนาบหน้าตัด อนุภาคลม ผิวลมร้อน (iso-surface)
 * และรับการโต้ตอบของผู้ใช้: เลือก/ลากย้ายวัตถุ วาง CDU ลากผนัง วาดอาคาร เลื่อนระนาบหน้าตัด
 *
 * ไม่แก้ข้อมูลฉากเอง ยกเว้นระหว่างลากวัตถุ (อัปเดตสด) — ส่งเหตุการณ์กลับผ่าน callbacks
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EST_TEXT, unitModules, unitSize, getModel, hasStand, COIL_LO, COIL_HI, suctionSides, DEFLECT_DIRS, HOOD_DIRS, elbowOpen, elbowDir, fanGroup } from './models.js';
import { cduFootprint, slabRange, insideRect, objectBounds } from './scene.js';
import { rgb } from './colormap.js';
import { axisLocator } from './grid.js';

import { L as tr } from './i18n.js';

const ACCENT = 0x4fc3f7;
/** สีสถานะ CDU ตามอุณหภูมิลมเข้า */
export const BAND = { green: 0x3ecf6e, yellow: 0xf5c518, red: 0xe5433b };
const SNAP = 0.1;
/** คำสั่งแก้ไขแบบ AutoCAD ที่ทำงานกับวัตถุที่เลือก */
const CMD_TOOLS = ['move', 'copy', 'offset', 'mirror', 'rotate', 'pull'];
const norm360 = a => Math.round((((a % 360) + 360) % 360) * 10) / 10 % 360;
const MAX_STREAKS = 3200;
/** จำนวนขั้นสีของภาพ contour */
export const CONTOUR_LEVELS = 16;

/** ตัวหาตำแหน่งบนกริดของเมช (เซลล์กว้างไม่เท่ากันได้) — สร้างครั้งเดียวต่อเมช */
const LOCATORS = new WeakMap();
function locOf(M) {
  let L = LOCATORS.get(M);
  if (!L) { L = { x: axisLocator(M.xf), y: axisLocator(M.yf), z: axisLocator(M.zf) }; LOCATORS.set(M, L); }
  return L;
}

export class Viewer {
  constructor(host, cb) {
    this.host = host;
    this.cb = cb;
    this.tool = 'select';
    this.selectedId = null;
    this.orthoMode = false;
    this.cmd = null;          // สถานะคำสั่ง Move / Offset
    this.offsetDist = 1.0;    // ระยะ Offset ล่าสุด (ม.)   // ล็อกผนังตามแนวแกน X/Z (F8) — กด Shift เพื่อสลับชั่วคราว
    this.cursor = null;       // จุดบนพื้นใต้เมาส์ล่าสุด (ใช้วางวัตถุที่คัดลอก)
    this.scene3 = new THREE.Scene();
    this.objects = [];
    this.meshes = new Map();
    this.dom = null;
    this.results = null;
    this.section = { axis: 'x', pos: 0, show: true };
    // mode: รูปแบบกราฟิกบนระนาบหน้าตัด — 'contour' | 'stream' (streamline) | 'vector'
    // playing: ภาพเคลื่อนไหว (อนุภาค / streamline) เดินเฉพาะเมื่อกดเล่น
    this.display = { mode: 'contour', field: 'T', particles: true, iso: true, isoDT: 2, labels: false, objOpacity: 1, playing: false, mesh: false, suction: false, cduColor: 'band' };
    this.animT = 0;

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.setClearColor(0x1a2530);
    this.light = false;
    host.appendChild(r.domElement);
    r.domElement.classList.add('gl');

    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'labels hidden';   // ปิดป้ายชื่อเป็นค่าเริ่มต้น ไม่ให้บังผล
    host.appendChild(this.labelLayer);

    this.persp = new THREE.PerspectiveCamera(40, 1, 0.1, 2000);
    this.ortho = new THREE.OrthographicCamera(-10, 10, 10, -10, -500, 2000);
    this.camera = this.persp;
    this.view = '3d';
    this.controls = new OrbitControls(this.persp, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.screenSpacePanning = true;

    const hemi = new THREE.HemisphereLight(0xf1f6ff, 0x5d6670, 1.6);
    this.scene3.add(hemi);
    const sun = this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    this.scene3.add(sun, sun.target);

    this.gGround = new THREE.Group();
    this.gObjects = new THREE.Group();
    this.gHandles = new THREE.Group();
    this.gPreview = new THREE.Group();
    this.gUnder = new THREE.Group();   // แบบ DXF ฉากหลัง (underlay)
    this.scene3.add(this.gGround, this.gObjects, this.gHandles, this.gPreview, this.gUnder);
    this.ul = { pts: null, bbox: null, snap: true };
    this.snapMark = new THREE.Mesh(new THREE.RingGeometry(0.09, 0.15, 24), new THREE.MeshBasicMaterial({ color: 0xff6d00, depthTest: false, transparent: true }));
    this.snapMark.rotation.x = -Math.PI / 2;
    this.snapMark.renderOrder = 20;
    this.snapMark.visible = false;
    this.snapMark.raycast = () => {};
    this.scene3.add(this.snapMark);

    this.#initSection();
    this.meshLines = null;
    this.inletShade = null;   // สีอุณหภูมิรายเซลล์บนหน้าคอยล์ดูดลม
    this.#initStreaks();
    this.#initIso();
    this.#initGlyphs();
    this.#initInput();
    this.#initPopup();
    this.#initGizmo();

    this.ray = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.textures = makeTextures();

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.clock = new THREE.Clock();
    const tick = () => {
      requestAnimationFrame(tick);
      this.#frame(Math.min(0.05, this.clock.getDelta()));
    };
    requestAnimationFrame(tick);
  }

  /* ───────── ขนาด / กล้อง ───────── */

  resize() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.#fitOrtho();
  }

  #fitOrtho() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1, a = w / h;
    const s = this.orthoSize || 20;
    this.ortho.left = -s * a / 2; this.ortho.right = s * a / 2;
    this.ortho.top = s / 2; this.ortho.bottom = -s / 2;
    this.ortho.updateProjectionMatrix();
  }

  setView(view) {
    if (view === 'py') view = 'top';
    if (view === 'side') view = 's';
    if (!COMPASS_VIEWS[view] && !AXIS_VIEWS[view] && view !== 'top' && view !== 'iso') view = '3d';
    this.view = view;
    const axis = view === 'top' ? 'py' : view;
    const d = this.dom;
    if (!d) return;
    const cx = d.ox + d.W / 2, cz = d.oz + d.D / 2, cy = Math.min(d.H / 3, 3);
    const c = this.controls;
    c.maxPolarAngle = Math.PI * 0.495;
    this.gGround.visible = view !== 'ny';   // มองจากใต้พื้น: ซ่อนพื้นไม่ให้บังโมเดล
    if (view === 'iso') {
      // Isometric: ภาพฉายตั้งฉาก มองจากมุม (+X, +Y, +Z) ทำมุมเท่ากันทั้งสามแกน — ยังหมุนต่อได้
      const dir = new THREE.Vector3(1, 1, 1).normalize();
      const ctr = new THREE.Vector3(cx, d.H / 2, cz);
      const R = 300;
      this.camera = this.ortho;
      c.object = this.ortho;
      this.ortho.position.copy(ctr).addScaledVector(dir, R);
      this.ortho.up.set(0, 1, 0);
      this.ortho.lookAt(ctr);
      this.ortho.updateMatrixWorld();
      // พอดีกรอบโดเมน: ฉายมุมทั้ง 8 ของกล่องลงแกนขวา/บนของกล้อง
      const right = new THREE.Vector3().setFromMatrixColumn(this.ortho.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(this.ortho.matrixWorld, 1);
      let hw = 0, hh = 0;
      for (const x of [d.ox, d.ox + d.W]) for (const y of [0, d.H]) for (const z of [d.oz, d.oz + d.D]) {
        const v = new THREE.Vector3(x, y, z).sub(ctr);
        hw = Math.max(hw, Math.abs(v.dot(right))); hh = Math.max(hh, Math.abs(v.dot(up)));
      }
      const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
      this.orthoSize = Math.max(2 * hh, 2 * hw * h / w) * 1.12;
      c.target.copy(ctr);
      c.maxPolarAngle = Math.PI;
      this.ortho.zoom = 1;
      this.#fitOrtho();
      c.enableRotate = true;
      c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      this.camera.updateProjectionMatrix();
      c.update();
      return;
    }
    if (AXIS_VIEWS[axis]) {
      // มองตามแกน (ภาพฉายตั้งฉาก) — ยังหมุนต่อได้ด้วยการลากซ้าย
      const [dx, dy, dz] = AXIS_VIEWS[axis];
      this.camera = this.ortho;
      c.object = this.ortho;
      const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1, a = h / w;
      const ty = dy ? 0 : d.H * 0.4;
      const horiz = dx ? d.D : d.W, vert = dy ? d.D : d.H * 1.15;
      this.orthoSize = Math.max(vert, horiz * a) * 1.1;
      const R = 300;
      // เหลื่อมเล็กน้อยตอนมองจากบน/ล่าง กันกล้องตั้งฉากกับแกน up พอดี (ทิศเหนืออยู่ด้านบนภาพ)
      this.ortho.position.set(cx + dx * R, ty + dy * R, cz + dz * R + (dy ? 0.001 : 0));
      this.ortho.up.set(0, 1, 0);
      c.target.set(cx, ty, cz);
      c.maxPolarAngle = Math.PI;
      this.ortho.zoom = 1;
      this.#fitOrtho();
      c.enableRotate = true;
      c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      this.camera.updateProjectionMatrix();
      c.update();
      return;
    }
    // มุมมอง 3 มิติ (perspective) — '3d' มุมเฉียง หรือมองจากทิศ เหนือ/ใต้/ออก/ตก
    this.camera = this.persp;
    c.object = this.persp;
    const R = Math.max(d.W, d.D, d.H * 1.6) * 0.95;
    const cmp = COMPASS_VIEWS[view];
    if (cmp) {
      // กล้องอยู่ฝั่งทิศนั้น เงยขึ้นราว 35° มองเข้าหากลางลาน (+X = ตะวันออก, −Z = เหนือ)
      const [dx, dz] = cmp, aspect = this.persp.aspect || 1.6;
      const span = dx ? d.D : d.W, depth = dx ? d.W : d.D;
      const Rc = Math.max(span * 1.6 / Math.max(1, aspect), span * 0.9, d.H * 1.6) + depth * 0.5;
      this.persp.position.set(cx + dx * Rc, Rc * 0.7, cz + dz * Rc);
    } else {
      // ภาพแคบ/สูง (แผงด้านข้างกว้าง จอแนวตั้ง): ถอยกล้องให้เห็นลานเต็มความกว้างเท่ากับภาพสัดส่วน 1.6
      const fit = R * Math.max(1, 1.6 / (this.persp.aspect || 1.6));
      this.persp.position.set(cx - fit * 0.55, fit * 0.62, cz + fit * 0.95);
    }
    this.persp.up.set(0, 1, 0);
    c.target.set(cx, cy, cz);
    c.enableRotate = true;
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.camera.updateProjectionMatrix();
    c.update();
  }

  /* ───────── ฉาก ───────── */

  /** รับฉากทั้งหมด (อ้างอิงวัตถุจริง ใช้แก้สดระหว่างลาก) */
  setModel(scene, dom) {
    this.sceneData = scene;
    this.objects = scene.objects;
    const bcKey = JSON.stringify(scene.bc || {});
    const domChanged = !this.dom || this._bcKey !== bcKey || ['ox', 'oz', 'W', 'D', 'H'].some(k => Math.abs(this.dom[k] - dom[k]) > 1e-6);
    const first = !this.dom;
    this.dom = dom;
    this._bcKey = bcKey;
    if (domChanged) this.#buildGround();
    this.#buildWindArrow();
    this.#rebuildObjects();
    this.#updateSectionGeometry();
    this.#updateMeshLines();
    if (first) this.setView(this.view);
  }

  /** ธีมสว่าง/มืด: สีพื้นหลังและพื้นรอบนอกโดเมน */
  setTheme(light) {
    if (this.light === !!light) return;
    this.light = !!light;
    this.renderer.setClearColor(this.light ? 0xe3e9ee : 0x1a2530);
    if (this.dom) { this.#buildGround(); this.#buildWindArrow(); }
  }

  /** สลับภาษา: สร้างข้อความที่ฝังในภาพ 3D และป้ายชื่อใหม่ */
  refreshTexts() {
    if (this.dom) { this.#buildGround(); this.#buildWindArrow(); }
    this.refreshLabels();
    this.#fillPopup();
    if (this.lastEvt && this.cmd) this.#cmdHover(this.lastEvt, this.snapFn);
  }

  setSelected(id) {
    if (id !== this.selectedId) this.popupClosed = false;
    this.selectedId = id;
    for (const [oid, g] of this.meshes) if (g.userData.outline) g.userData.outline.visible = oid === id;
    this.#buildHandles();
    this.#fillPopup();
  }

  #rebuildObjects() {
    for (const g of this.meshes.values()) { this.gObjects.remove(g); disposeGroup(g); }
    this.meshes.clear();
    this.labelLayer.querySelectorAll('.lbl').forEach(e => e.remove());
    for (const o of this.objects) this.#addObjectMesh(o);
    this.setSelected(this.selectedId);
  }

  /** สร้างใหม่เฉพาะวัตถุเดียว (ใช้ระหว่างลาก) */
  refreshObject(o) {
    const old = this.meshes.get(o.id);
    if (old) { this.gObjects.remove(old); disposeGroup(old); old.userData.label?.remove(); }
    this.#addObjectMesh(o);
    this.setSelected(this.selectedId);
  }

  #addObjectMesh(o) {
    const g = o.type === 'cdu' ? this.#cduMesh(o) : o.type === 'wall' ? this.#wallMesh(o)
      : o.type === 'slab' ? this.#slabMesh(o) : this.#buildingMesh(o);
    g.userData.objId = o.id;
    g.traverse(m => { if (m.isMesh) { m.userData.objId = o.id; } });
    // เส้นกรอบเมื่อถูกเลือก — วัดขนาดในพิกัดเฉพาะตัวของกลุ่ม (ปิดการหมุน/เลื่อนชั่วคราว)
    const pos0 = g.position.clone(), rot0 = g.rotation.y;
    g.position.set(0, 0, 0); g.rotation.y = 0; g.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(g);
    g.position.copy(pos0); g.rotation.y = rot0; g.updateMatrixWorld(true);
    const size = box.getSize(new THREE.Vector3()).addScalar(0.12), ctr = box.getCenter(new THREE.Vector3());
    const out = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z)),
      new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true }));
    out.position.copy(ctr);
    out.renderOrder = 10;
    out.visible = false;
    out.raycast = () => {};
    g.add(out);
    g.userData.outline = out;
    // ป้ายชื่อ
    const lbl = document.createElement('div');
    lbl.className = 'lbl lbl-' + o.type;
    this.labelLayer.appendChild(lbl);
    g.userData.label = lbl;
    g.userData.anchor = g.localToWorld(new THREE.Vector3(ctr.x, box.max.y + 0.25, ctr.z));
    this.#fillLabel(o, lbl);
    this.#applyOpacity(g);
    this.gObjects.add(g);
    this.meshes.set(o.id, g);
  }

  /** ความทึบของวัตถุ (1 = ทึบ) — คูณกับความโปร่งเดิมของวัสดุ เช่น louver */
  #applyOpacity(g) {
    // CDU คงทึบเสมอ ให้เห็นตัวเครื่องและสีผลชัด — โปร่งเฉพาะผนัง อาคาร พื้น/หลังคา
    const isCdu = this.objects?.find(q => q.id === g.userData.objId)?.type === 'cdu';
    const k = isCdu ? 1 : this.display.objOpacity;
    g.traverse(m => {
      if (!m.isMesh || m === g.userData.outline) return;
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        const ud = mat.userData;
        if (ud.op0 == null) { ud.op0 = mat.opacity; ud.tr0 = mat.transparent; ud.dw0 = mat.depthWrite; }
        mat.opacity = ud.op0 * k;
        mat.transparent = ud.tr0 || k < 0.999;
        mat.depthWrite = k < 0.999 ? false : ud.dw0;
        mat.needsUpdate = true;
      }
    });
  }

  #fillLabel(o, el) {
    let html;
    if (o.type === 'cdu') {
      html = `<b>${esc(o.name)}</b> · ${esc(getModel(o.model).id)}`;
      const r = this.results?.units?.find(u => u.id === o.id);
      if (r) html += `<span class="lbl-res st-${r.status.key}">${r.Tin.toFixed(1)} °C · +${r.dT.toFixed(1)} °C</span>`;
    } else if (o.type === 'wall') {
      html = `${esc(o.name)} · ${fmt(o.height)} m · ${o.louver > 0 ? 'louver ' + o.louver + '%' : tr('ทึบ', 'solid')}`;
    } else if (o.type === 'slab') {
      html = `${esc(o.name)} · +${fmt(o.y)} m${o.open > 0 ? tr(' · เปิด ', ' · open ') + o.open + '%' : ''}`;
    } else html = `${esc(o.name)} · ${fmt(o.h)} m`;
    el.innerHTML = html;
  }

  refreshLabels() {
    for (const o of this.objects) {
      const g = this.meshes.get(o.id);
      if (g) this.#fillLabel(o, g.userData.label);
    }
    this.#fillPopup();
  }

  #cduMesh(o) {
    const g = new THREE.Group();
    const sz = unitSize(o), mods = unitModules(o);
    const T = this.textures;
    const yb = o.elev || 0;
    // ฐานเริ่มจากผิวแผ่นพื้น/หลังคาที่รองรับ (ถ้ามี)
    let ySup = 0;
    for (const s of this.objects || [])
      if (s.type === 'slab' && s.y <= yb + 1e-6 && insideRect(s, o.x, o.z)) ySup = Math.max(ySup, slabRange(s).y1);
    if (hasStand(o, yb - ySup)) {   // ขาตั้งเฉพาะ VRV 6A ที่ยกไม่เกิน 10 ซม. — นอกนั้นเครื่องลอยเหนือพื้น
      const pad = new THREE.Mesh(new THREE.BoxGeometry(sz.w + 0.1, yb - ySup, sz.d + 0.1),
        new THREE.MeshStandardMaterial({ color: 0x9aa1a8, roughness: 0.95 }));
      pad.position.y = (yb + ySup) / 2;
      pad.castShadow = pad.receiveShadow = true;
      g.add(pad);
    }
    const bottom = new THREE.MeshStandardMaterial({ color: 0x7c848c });
    const fanMat = new THREE.MeshStandardMaterial({ color: 0x23282e, roughness: 0.5 });
    const guardMat = new THREE.MeshStandardMaterial({ color: 0x8b939b, roughness: 0.4, metalness: 0.4, side: THREE.DoubleSide });
    g.userData.modMats = [];
    const M = getModel(o.model), L = Math.max(0, o.duct || 0);
    const hoodMat = new THREE.MeshStandardMaterial({ color: 0xb8c0c8, roughness: 0.5, metalness: 0.3, side: THREE.DoubleSide });
    const hidden = new THREE.MeshBasicMaterial({ visible: false });
    if (M.discharge === 'front') {
      // ── รุ่นเป่าหน้า: คอยล์ด้านหลัง/ซ้าย พัดลมหน้าเครื่อง ──
      const m = mods[0], F = M.fan, hd = sz.d / 2;
      const coilM = new THREE.MeshStandardMaterial({ map: T.coil, roughness: 0.7, metalness: 0.15 });
      const panel = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.1 });
      const top = new THREE.MeshStandardMaterial({ color: 0xe9ecef, roughness: 0.6 });
      g.userData.modMats.push([coilM, panel, top]);
      const body = new THREE.Mesh(new THREE.BoxGeometry(sz.w, sz.h, sz.d), [panel, coilM, top, bottom, panel, coilM]);
      body.position.set((m.x0 + m.x1) / 2, yb + sz.h / 2, 0);
      body.castShadow = body.receiveShadow = true;
      g.add(body);
      const fx = F.lx, yc = yb + F.y, rf = F.dia / 2, FG = fanGroup(F);
      const grilleMat = new THREE.MeshStandardMaterial({ color: 0xd5dade, roughness: 0.6 });
      for (const fy of FG.ys) {
        const grille = new THREE.Mesh(new THREE.PlaneGeometry(F.s, F.s), grilleMat);
        grille.position.set(fx, yb + fy, hd + 0.003);
        g.add(grille);
        const disc = new THREE.Mesh(new THREE.CircleGeometry(rf, 40), fanMat);
        disc.position.set(fx, yb + fy, hd + 0.006);
        g.add(disc);
        for (const k of [0.38, 0.68, 0.97]) {
          const ring = new THREE.Mesh(new THREE.RingGeometry(rf * k - 0.012, rf * k, 48), guardMat);
          ring.position.set(fx, yb + fy, hd + 0.012);
          g.add(ring);
        }
      }
      // Hood: ท่อสี่เหลี่ยมหน้าตัดเท่าหน้ากากพัดลม (ทั้งกลุ่ม) ยื่นออกด้านหน้า
      if (L > 0) {
        const hood = new THREE.Mesh(new THREE.BoxGeometry(FG.hw, FG.hh, L), [hoodMat, hoodMat, hoodMat, hoodMat, hidden, hidden]);
        hood.position.set(fx, yc, hd + L / 2);
        hood.castShadow = true;
        g.add(hood);
      }
      // ทิศทางลมร้อนออกจากเครื่อง: ลูกศรชี้ทิศ (ใบเบี่ยงลมติดอยู่กับเครื่อง ไม่วาดรูปทรง)
      const dv = o.deflect && o.deflect !== 'none' ? DEFLECT_DIRS[o.deflect] : [0, 0, 0];
      const arrow = new THREE.ArrowHelper(new THREE.Vector3(dv[0], dv[1], 1).normalize(),
        new THREE.Vector3(fx, yc, hd + L + 0.02), Math.max(0.35, F.s * 0.9), 0xff7a3d, 0.14, 0.09);
      g.add(arrow);
    } else for (const m of mods) {
      const w = m.x1 - m.x0;
      // วัสดุแยกต่อโมดูล เพื่อระบายสีตามอุณหภูมิลมเข้าของโมดูลนั้น
      const side = new THREE.MeshStandardMaterial({ map: T.coil, roughness: 0.7, metalness: 0.15 });
      const front = new THREE.MeshStandardMaterial({ map: T.front, roughness: 0.6, metalness: 0.1 });
      const top = new THREE.MeshStandardMaterial({ color: 0xe9ecef, roughness: 0.6 });
      g.userData.modMats.push([side, front, top]);
      // ลำดับหน้าของ BoxGeometry: +x, −x, +y, −y, +z (หน้าเครื่อง), −z (หลัง)
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, sz.h, sz.d), [side, side, top, bottom, front, side]);
      body.position.set((m.x0 + m.x1) / 2, yb + sz.h / 2, 0);
      body.castShadow = body.receiveShadow = true;
      g.add(body);
      for (let f = 0; f < m.fans; f++) {
        const fx = m.x0 + w * (f + 0.5) / m.fans;
        const disc = new THREE.Mesh(new THREE.CircleGeometry(0.33, 40), fanMat);
        disc.rotation.x = -Math.PI / 2;
        disc.position.set(fx, yb + sz.h + 0.006, 0);
        g.add(disc);
        for (const rr of [0.12, 0.22, 0.32]) {
          const ring = new THREE.Mesh(new THREE.RingGeometry(rr - 0.012, rr, 48), guardMat);
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(fx, yb + sz.h + 0.012, 0);
          g.add(ring);
        }
      }
      // Hood ตรง: ท่อสี่เหลี่ยมขนาดเท่าโมดูล เปิดด้านบน แยกรายโมดูล
      if (L > 0 && o.hoodType !== 'elbow') {
        const duct = new THREE.Mesh(new THREE.BoxGeometry(w, L, sz.d), [hoodMat, hoodMat, hidden, hidden, hoodMat, hoodMat]);
        duct.position.set((m.x0 + m.x1) / 2, yb + sz.h + L / 2, 0);
        duct.castShadow = true;
        g.add(duct);
      }
    }
    // Hood หัก 90° (รุ่นเป่าขึ้น): ท่อขึ้นจากเครื่อง โค้งด้านบน แล้วยื่นแนวนอนพ้นตัวเครื่องไปทางปากลม — แยกรายโมดูล
    if (M.discharge !== 'front' && L > 0 && o.hoodType === 'elbow') {
      const [vx, vz] = HOOD_DIRS[elbowDir(o)];
      const yt = yb + sz.h, eo = elbowOpen(o), out = Math.max(0, o.hoodOut || 0);
      const ventMat = new THREE.MeshStandardMaterial({ color: 0x1d2329, side: THREE.DoubleSide, roughness: 0.7 });
      for (const m of mods) {
        const mw = m.x1 - m.x0;
        const len = vx ? mw : sz.d, span = vx ? sz.d : mw, R = Math.min(eo, len);
        // หน้าตัดด้านข้างในระนาบ (t, y): t = ระยะตามทิศปากลมจากขอบด้านตรงข้าม
        const sh = new THREE.Shape();
        sh.moveTo(0, 0); sh.lineTo(len, 0);
        if (out > 0) { sh.lineTo(len, L - eo); sh.lineTo(len + out, L - eo); }
        sh.lineTo(len + out, L); sh.lineTo(R, L);
        sh.absarc(R, L - R, R, Math.PI / 2, Math.PI, false);
        sh.lineTo(0, 0);
        const geo = new THREE.ExtrudeGeometry(sh, { depth: span, bevelEnabled: false, curveSegments: 16 });
        geo.translate(-len / 2, 0, -span / 2);
        const hood = new THREE.Mesh(geo, hoodMat);
        hood.castShadow = true;
        const vent = new THREE.Mesh(new THREE.PlaneGeometry(span - 0.06, eo - 0.06), ventMat);
        vent.rotation.y = Math.PI / 2;
        vent.position.set(len / 2 + out + 0.006, L - eo / 2, 0);
        const hg = new THREE.Group();
        hg.add(hood, vent);
        // แกน t ของหน้าตัด (+x ของกลุ่ม) → ทิศปากลมในแกนของเครื่อง
        hg.rotation.y = Math.atan2(-vz, vx);
        hg.position.set((m.x0 + m.x1) / 2, yt, 0);
        g.add(hg);
      }
    }
    const suc = this.#suctionMarks(o, sz, mods, yb);
    g.userData.suction = suc;
    g.add(suc);
    // ลูกศรบอกด้านหน้าเครื่อง (ด้านบริการ) บนพื้น
    const arrow = new THREE.Mesh(arrowShape(0.28), new THREE.MeshBasicMaterial({ color: 0x4f5b66, transparent: true, opacity: 0.55 }));
    arrow.rotation.x = -Math.PI / 2;
    arrow.position.set(0, 0.012, sz.d / 2 + 0.3);
    g.add(arrow);
    g.position.set(o.x, 0, o.z);
    g.rotation.y = o.rot * Math.PI / 180;
    this.#tintCdu(o.id, g);
    return g;
  }

  /** ปุ่มลมดูด: ลูกศรแสดงเสมอเมื่อเปิด · แถบสีฟ้าซ่อนเมื่อมีสีอุณหภูมิบนหน้าคอยล์แล้ว */
  #applySuctionVis() {
    const shaded = !!this.inletShade;
    for (const g of this.meshes.values()) {
      const s = g.userData.suction;
      if (!s) continue;
      s.visible = !!this.display.suction;
      for (const c of s.children) if (c.userData.plane) c.visible = !shaded;
    }
  }

  /**
   * ด้านดูดลม: แถบสีฟ้าโปร่งแสงบนหน้าคอยล์ (ช่วงความสูง COIL_LO–COIL_HI) + ลูกศรชี้เข้าเครื่อง
   * ด้านเดียวกับที่ตัวคำนวณใช้ (suctionSides) — ด้านที่ติดกับโมดูลในชุดเดียวกันไม่ดูดลม
   */
  #suctionMarks(o, sz, mods, yb) {
    const grp = new THREE.Group();
    grp.visible = !!this.display.suction;
    const y0 = yb + COIL_LO * sz.h, y1 = yb + COIL_HI * sz.h, ym = (y0 + y1) / 2, hh = y1 - y0;
    const hw = sz.w / 2, hd = sz.d / 2, off = 0.02;
    const mat = new THREE.MeshBasicMaterial({ color: 0x2f9be8, transparent: true, opacity: 0.38, side: THREE.DoubleSide, depthWrite: false });
    const sides = suctionSides(o);
    // [ความยาวหน้า, ตำแหน่งกึ่งกลาง (x, z), ทิศชี้ออกจากเครื่อง (nx, nz)]
    const faces = [];
    if (sides.includes('back')) for (const m of mods) faces.push([m.x1 - m.x0, (m.x0 + m.x1) / 2, -hd - off, 0, -1]);
    if (sides.includes('left')) faces.push([sz.d, -hw - off, 0, -1, 0]);
    if (sides.includes('right')) faces.push([sz.d, hw + off, 0, 1, 0]);
    const aLen = 0.4;
    for (const [len, cx, cz, nx, nz] of faces) {
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(len, hh), mat);
      pl.position.set(cx, ym, cz);
      pl.rotation.y = nx ? Math.PI / 2 : 0;
      pl.renderOrder = 4;
      pl.raycast = () => {};
      pl.userData.plane = true;
      pl.visible = !this.inletShade;
      grp.add(pl);
      const n = Math.max(1, Math.round(len / 0.45));
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n - 0.5;
        const px = cx + (nx ? 0 : t * len) + nx * (aLen + 0.03);
        const pz = cz + (nz ? 0 : t * len) + nz * (aLen + 0.03);
        const a = new THREE.ArrowHelper(new THREE.Vector3(-nx, 0, -nz), new THREE.Vector3(px, ym, pz), aLen, 0x1f7fd0, 0.13, 0.09);
        a.traverse(c => { c.raycast = () => {}; });
        grp.add(a);
      }
    }
    grp.raycast = () => {};
    return grp;
  }

  /**
   * ระบายสีโมดูลของ CDU ตามอุณหภูมิลมเข้าเฉลี่ยของโมดูลนั้น
   *   T ≤ เขียว → เขียว · เขียว < T ≤ แดง → เหลือง · T > แดง → แดง   (ค่าเริ่มต้น 40 / 46 °C)
   * ยังไม่มีผล → สีปกติของตัวเครื่อง
   */
  #tintCdu(id, g) {
    // มีสีอุณหภูมิรายเซลล์บนหน้าคอยล์แล้ว → ตัวเครื่องคงสีปกติ (ไม่ทาสีทั้งเครื่อง)
    const temps = this.display.cduColor === 'shade' ? null : this.results?.modTin?.get(id);
    const b = this.sceneData?.bands || { green: 40, red: 46 };
    g.userData.modMats?.forEach((mats, i) => {
      const t = temps?.[i];
      const c = t == null || !isFinite(t) ? 0xffffff : t <= b.green ? BAND.green : t <= b.red ? BAND.yellow : BAND.red;
      mats[0].color.setHex(c); mats[1].color.setHex(c);
      mats[2].color.setHex(c === 0xffffff ? 0xe9ecef : c);
    });
  }

  refreshCduColors() {
    this.#updateInletShade();
    this.#applySuctionVis();
    for (const o of this.objects) if (o.type === 'cdu') { const g = this.meshes.get(o.id); if (g) this.#tintCdu(o.id, g); }
  }

  #wallMesh(o) {
    const g = new THREE.Group();
    const dx = o.x2 - o.x1, dz = o.z2 - o.z1, L = Math.max(0.01, Math.hypot(dx, dz));
    const louver = o.louver > 0;
    let mat;
    if (louver) {
      const tex = this.textures.louver.clone();
      tex.needsUpdate = true;
      tex.repeat.set(Math.max(1, L / 1.2), Math.max(1, o.height / 0.6));
      mat = new THREE.MeshStandardMaterial({
        map: tex, transparent: true, alphaTest: 0.05, roughness: 0.6, metalness: 0.3,
        side: THREE.DoubleSide, opacity: 0.95,
      });
    } else {
      mat = new THREE.MeshStandardMaterial({ color: 0xc9ced3, roughness: 0.9 });
    }
    const m = new THREE.Mesh(new THREE.BoxGeometry(L, o.height, Math.max(0.05, o.thick)), mat);
    m.castShadow = true; m.receiveShadow = true;
    m.position.y = (o.gap || 0) + o.height / 2;
    g.add(m);
    if (louver) {
      // เสาและคานกรอบ louver
      const frame = new THREE.MeshStandardMaterial({ color: 0x6f7982, roughness: 0.6, metalness: 0.3 });
      const nPost = Math.max(2, Math.round(L / 2.4) + 1);
      for (let p = 0; p < nPost; p++) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, o.height, 0.08), frame);
        post.position.set(-L / 2 + L * p / (nPost - 1), m.position.y, 0);
        g.add(post);
      }
      const capTop = new THREE.Mesh(new THREE.BoxGeometry(L, 0.05, 0.1), frame);
      capTop.position.y = (o.gap || 0) + o.height;
      g.add(capTop);
    }
    g.position.set((o.x1 + o.x2) / 2, 0, (o.z1 + o.z2) / 2);
    g.rotation.y = -Math.atan2(dz, dx);
    return g;
  }

  #buildingMesh(o) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0xd4d8dc, roughness: 0.85 });
    const b = new THREE.Mesh(new THREE.BoxGeometry(o.w, o.h, o.d), mat);
    b.position.y = o.h / 2;
    b.castShadow = b.receiveShadow = true;
    g.add(b);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(b.geometry),
      new THREE.LineBasicMaterial({ color: 0x7d858d }));
    e.position.copy(b.position);
    e.raycast = () => {};
    g.add(e);
    g.position.set(o.x, 0, o.z);
    g.rotation.y = o.rot * Math.PI / 180;
    return g;
  }

  #slabMesh(o) {
    const g = new THREE.Group();
    const { y0, y1 } = slabRange(o);
    const t = Math.max(0.02, y1 - y0);
    const open = o.open || 0;
    const mat = new THREE.MeshStandardMaterial({
      color: open > 0 ? 0x8f9aa5 : 0xc9cdd2, roughness: 0.85, metalness: open > 0 ? 0.35 : 0,
      transparent: open > 0, opacity: open > 0 ? Math.max(0.3, 1 - open / 100 * 0.8) : 1,
    });
    const b = new THREE.Mesh(new THREE.BoxGeometry(o.w, t, o.d), mat);
    b.position.y = y0 + t / 2;
    b.castShadow = b.receiveShadow = true;
    g.add(b);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(b.geometry),
      new THREE.LineBasicMaterial({ color: 0x6d757d }));
    e.position.copy(b.position);
    e.raycast = () => {};
    g.add(e);
    // เสาที่มุมแผ่น (แสดงผลเท่านั้น ไม่ใช้ในการคำนวณ) ให้เห็นว่าเป็นพื้นยก/หลังคา
    if (y0 > 0.3) {
      const pm = new THREE.MeshStandardMaterial({ color: 0xa4abb2, roughness: 0.9, transparent: true, opacity: 0.35 });
      for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.08, y0, 0.08), pm);
        p.position.set(sx * (o.w / 2 - 0.04), y0 / 2, sz * (o.d / 2 - 0.04));
        p.raycast = () => {};
        g.add(p);
      }
    }
    g.position.set(o.x, 0, o.z);
    g.rotation.y = o.rot * Math.PI / 180;
    return g;
  }

  /* ───────── พื้น ไม้บรรทัด ทิศเหนือ ลม ───────── */

  #buildGround() {
    const d = this.dom;
    for (const c of [...this.gGround.children]) { this.gGround.remove(c); disposeGroup(c); }
    const { ox, oz, W, D, H } = d;
    // พื้นพร้อมเส้นกริด 1 ม. (วาดลง canvas)
    const ppm = Math.max(8, Math.min(48, Math.floor(4096 / Math.max(W, D))));
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(W * ppm); cv.height = Math.ceil(D * ppm);
    const x = cv.getContext('2d');
    x.fillStyle = '#e8ecef'; x.fillRect(0, 0, cv.width, cv.height);
    for (let m = Math.ceil(ox); m <= ox + W; m += 1) {
      const px = (m - ox) * ppm;
      x.strokeStyle = m % 5 === 0 ? 'rgba(80,95,110,0.45)' : 'rgba(80,95,110,0.18)';
      x.lineWidth = m % 5 === 0 ? 1.6 : 1;
      x.beginPath(); x.moveTo(px, 0); x.lineTo(px, cv.height); x.stroke();
    }
    for (let m = Math.ceil(oz); m <= oz + D; m += 1) {
      const pz = (m - oz) * ppm;
      x.strokeStyle = m % 5 === 0 ? 'rgba(80,95,110,0.45)' : 'rgba(80,95,110,0.18)';
      x.lineWidth = m % 5 === 0 ? 1.6 : 1;
      x.beginPath(); x.moveTo(0, pz); x.lineTo(cv.width, pz); x.stroke();
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(ox + W / 2, 0, oz + D / 2);
    floor.receiveShadow = true;
    floor.userData.ground = true;
    this.gGround.add(floor);
    this.floor = floor;

    // ขอบโดเมนคำนวณ
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(W, H, D)),
      new THREE.LineBasicMaterial({ color: 0x8fb4cf, transparent: true, opacity: 0.35 }));
    box.position.set(ox + W / 2, H / 2, oz + D / 2);
    box.raycast = () => {};
    this.gGround.add(box);

    // ขอบโดเมนที่เป็นผนัง / สมมาตร แสดงเป็นพื้นผิวโปร่งแสง
    const bc = this.sceneData?.bc;
    if (bc) {
      const col = { wall: 0xa8b4c0, symmetry: 0x5fd39a };
      const faces = {
        xmin: [D, H, ox, H / 2, oz + D / 2, 0, Math.PI / 2], xmax: [D, H, ox + W, H / 2, oz + D / 2, 0, -Math.PI / 2],
        zmin: [W, H, ox + W / 2, H / 2, oz, 0, 0], zmax: [W, H, ox + W / 2, H / 2, oz + D, 0, Math.PI],
        ymax: [W, D, ox + W / 2, H, oz + D / 2, Math.PI / 2, 0],
      };
      for (const [f, [a, b, x0, y0, z0, rx, ry]] of Object.entries(faces)) {
        const t = bc[f]?.type;
        if (t !== 'wall' && t !== 'symmetry') continue;
        const m = new THREE.Mesh(new THREE.PlaneGeometry(a, b), new THREE.MeshBasicMaterial({
          color: col[t], transparent: true, opacity: t === 'wall' ? 0.16 : 0.12, side: THREE.DoubleSide, depthWrite: false,
        }));
        m.position.set(x0, y0, z0);
        m.rotation.set(rx, ry, 0, 'YXZ');
        m.raycast = () => {};
        m.renderOrder = 1;
        this.gGround.add(m);
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: col[t], transparent: true, opacity: 0.7 }));
        e.position.copy(m.position); e.rotation.copy(m.rotation);
        e.raycast = () => {};
        this.gGround.add(e);
      }
    }

    // ไม้บรรทัด: ขอบด้านใต้ (แกน x) และขอบด้านตะวันออก (แกน z)
    const step = Math.max(W, D) > 40 ? 2 : 1;
    const tickMat = new THREE.LineBasicMaterial({ color: 0x9fb3c4 });
    const pts = [];
    for (let m = Math.ceil(ox / step) * step; m <= ox + W; m += step) {
      pts.push(m, 0.01, oz + D, m, 0.01, oz + D + 0.25);
      this.gGround.add(textSprite(String(m), m, 0.02, oz + D + 0.62));
    }
    for (let m = Math.ceil(oz / step) * step; m <= oz + D; m += step) {
      pts.push(ox + W, 0.01, m, ox + W + 0.25, 0.01, m);
      this.gGround.add(textSprite(String(m), ox + W + 0.62, 0.02, m));
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.gGround.add(new THREE.LineSegments(tg, tickMat));
    this.gGround.add(textSprite(tr('x (ม.)', 'x (m)'), ox + W / 2, 0.02, oz + D + 1.3, 0.5, '#8fb4cf'));
    this.gGround.add(textSprite(tr('z (ม.)', 'z (m)'), ox + W + 1.4, 0.02, oz + D / 2, 0.5, '#8fb4cf'));

    // ทิศเหนือ
    const n = new THREE.Mesh(arrowShape(0.9), new THREE.MeshBasicMaterial({ color: 0x3c5566 }));
    n.rotation.x = -Math.PI / 2;
    n.rotation.z = Math.PI;
    n.position.set(ox + 1.2, 0.015, oz + 1.6);
    this.gGround.add(n);
    this.gGround.add(textSprite('N', ox + 1.2, 0.02, oz + 0.5, 0.6, '#3c5566'));

    // พื้นรอบนอกโดเมน
    const outer = new THREE.Mesh(new THREE.PlaneGeometry(W + 400, D + 400),
      new THREE.MeshBasicMaterial({ color: this.light ? 0xcfd8df : 0x22303c }));
    outer.rotation.x = -Math.PI / 2;
    outer.position.set(ox + W / 2, -0.02, oz + D / 2);
    outer.raycast = () => {};
    this.gGround.add(outer);

    const R = Math.max(W, D);
    this.sun.position.set(ox + W * 0.2, R * 1.4, oz + D * 1.1);
    this.sun.target.position.set(ox + W / 2, 0, oz + D / 2);
    const sc = this.sun.shadow.camera;
    sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R; sc.near = 1; sc.far = R * 4;
    sc.updateProjectionMatrix();
  }

  #buildWindArrow() {
    if (this.windArrow) { this.gGround.remove(this.windArrow); disposeGroup(this.windArrow); this.windArrow = null; }
    const s = this.sceneData?.site;
    if (!s || !(s.windSpeed > 0.01) || !this.dom) return;
    const d = this.dom;
    const g = new THREE.Group();
    const a = new THREE.Mesh(arrowShape(1.6), new THREE.MeshBasicMaterial({ color: 0x4fc3f7, transparent: true, opacity: 0.55 }));
    a.rotation.x = -Math.PI / 2;
    g.add(a);
    const lab = textSprite(tr(`ลม ${s.windSpeed} m/s`, `Wind ${s.windSpeed} m/s`), 0, 0.03, 1.5, 0.5, '#4fc3f7');
    g.add(lab);
    const r = s.windDir * Math.PI / 180;
    const vx = -Math.sin(r), vz = Math.cos(r);
    const R = Math.max(d.W, d.D) / 2 - 1.5;
    g.position.set(d.ox + d.W / 2 - vx * R, 0.02, d.oz + d.D / 2 - vz * R);
    g.rotation.y = Math.atan2(vx, vz);
    this.gGround.add(g);
    this.windArrow = g;
  }

  /* ───────── ระนาบหน้าตัด ───────── */

  #initSection() {
    const mat = new THREE.MeshBasicMaterial({ color: 0x3a8ee6, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false });
    this.secMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    this.secMesh.renderOrder = 2;
    this.secEdge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
      new THREE.LineBasicMaterial({ color: 0x6fb6ff }));
    this.secEdge.raycast = () => {};
    this.secKnob = new THREE.Mesh(new THREE.SphereGeometry(0.28, 20, 14),
      new THREE.MeshBasicMaterial({ color: 0x6fb6ff, depthTest: false }));
    this.secKnob.renderOrder = 12;
    this.secGroup = new THREE.Group();
    this.secGroup.add(this.secMesh, this.secEdge, this.secKnob);
    this.scene3.add(this.secGroup);
  }

  setSection(axis, pos, show = true) {
    this.section = { axis, pos, show };
    this.#updateSectionGeometry();
    this.#updateSectionTexture();
    this.#updateMeshLines();
    this.glyphDirty = true;
  }

  #updateSectionGeometry() {
    const d = this.dom;
    if (!d) return;
    const { axis } = this.section;
    const lim = this.sectionLimits();
    const pos = Math.min(lim[1], Math.max(lim[0], this.section.pos));
    this.section.pos = pos;
    const m = this.secMesh, e = this.secEdge, g = this.secGroup;
    let w, h;
    g.rotation.set(0, 0, 0);
    if (axis === 'x') { w = d.D; h = d.H; g.position.set(pos, d.H / 2, d.oz + d.D / 2); g.rotation.y = -Math.PI / 2; }
    else if (axis === 'z') { w = d.W; h = d.H; g.position.set(d.ox + d.W / 2, d.H / 2, pos); }
    else { w = d.W; h = d.D; g.position.set(d.ox + d.W / 2, pos, d.oz + d.D / 2); g.rotation.x = Math.PI / 2; }
    m.scale.set(w, h, 1); e.scale.set(w, h, 1);
    // ปุ่มจับลาก: ขอบบนของระนาบตั้ง หรือมุมของระนาบนอน
    if (axis === 'y') this.secKnob.position.set(w / 2 + 0.4, -h / 2, 0);
    else this.secKnob.position.set(0, h / 2 + 0.4, 0);
    g.visible = this.section.show;
  }

  sectionLimits() {
    const d = this.dom;
    if (!d) return [0, 1];
    const e = d.h / 2;
    if (this.section.axis === 'x') return [d.ox + e, d.ox + d.W - e];
    if (this.section.axis === 'z') return [d.oz + e, d.oz + d.D - e];
    return [e, d.H - e];
  }

  /* ───────── ผลลัพธ์ ───────── */

  /** res = { mesh, fields, units, amb, range } — null เพื่อล้างผล */
  setResults(res) {
    this.results = res;
    if (res?.fields?.P) res.pRange = pressureRange(res.mesh, res.fields.P);
    this.#updateSectionTexture();
    this.#updateIso();
    this.glyphDirty = true;
    this.streakDirty = true;
    if (!res) this.streakCount = 0;
    this.refreshLabels();
    this.refreshCduColors();
  }

  /** ช่วงสีของหน้าคอยล์: อุณหภูมิภายนอก (น้ำเงิน) → เกณฑ์สีแดง (แดง) */
  inletRange() {
    const r = this.results;
    if (!r) return null;
    const red = this.sceneData?.bands?.red ?? r.amb + 11;
    return [r.amb, Math.max(red, r.amb + 1)];
  }

  /**
   * ไล่เฉดอุณหภูมิบนหน้าคอยล์ดูดลม (โหมดสี CDU = 'shade')
   * ใช้หน้าดูดลมชุดเดียวกับตัวคำนวณ: ค่าที่มุมของแต่ละหน้าเซลล์ = ค่าเฉลี่ยของหน้าเซลล์ที่ติดมุมนั้น
   * แล้วแทรกค่าเชิงเส้นทั่วผิว และเปิดสีจากแถบสีทีละพิกเซล → เฉดต่อเนื่อง ไม่เป็นช่องตามเซลล์
   * ส่วนที่ถูกบังไม่มีหน้าดูดจึงไม่มีสี
   */
  #updateInletShade() {
    if (this.inletShade) {
      this.scene3.remove(this.inletShade);
      this.inletShade.geometry.dispose(); this.inletShade.material.dispose();
      this.inletShade = null;
    }
    const r = this.results, M = r?.mesh, T = r?.fields?.T;
    if (this.display.cduColor !== 'shade' || !M?.modules || !T) return;
    const { NX, NY, xf, yf, zf } = M;
    const [lo, hi] = this.inletRange(), span = Math.max(1e-6, hi - lo);
    const off = 0.012;   // ยกออกจากผิวเครื่องเล็กน้อย กันภาพซ้อน
    const quads = [];
    const sum = new Map(), cnt = new Map();
    const key = (x, y, z) => `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
    // กรอบตัวเครื่องจริง (พิกัดโลก) — หน้าดูดของเมชที่ตกอยู่ในตัวเครื่อง (เครื่องไม่ลงตัวกับเซลล์) ถูกดันออกมาที่ผิวเครื่อง
    // ไม่เช่นนั้นเฉดด้านข้างของรุ่นเป่าหน้าจะถูกตัวเครื่องบังจนมองไม่เห็น
    const bodyBox = new Map();
    for (const o of this.objects || []) {
      if (o.type !== 'cdu') continue;
      const s = unitSize(o), ra = (((o.rot % 360) + 360) % 360) * Math.PI / 180;
      const c = Math.abs(Math.round(Math.cos(ra))), sn = Math.abs(Math.round(Math.sin(ra)));
      const ex = (s.w / 2) * c + (s.d / 2) * sn, ez = (s.w / 2) * sn + (s.d / 2) * c;
      bodyBox.set(o.id, { x0: o.x - ex, x1: o.x + ex, z0: o.z - ez, z1: o.z + ez });
    }
    for (const m of M.modules) {
      const bb = bodyBox.get(m.unitId);
      for (let q = 0; q < m.inFaces.length; q++) {
        const f = m.inFaces[q], ax = m.inAxis[q];
        const i = f % NX, j = Math.floor(f / NX) % NY, k = Math.floor(f / (NX * NY));
        const sgn = m.inVel[q] > 0 ? -1 : 1;   // ทิศจากผิวคอยล์ออกไปทางอากาศ
        const t = T[m.inCells[q]];
        const y0 = yf[j - 1], y1 = yf[j];
        let c;
        if (ax === 0) {
          let x = xf[i - 1];
          if (bb) x = sgn < 0 ? Math.min(x, bb.x0) : Math.max(x, bb.x1);
          const z0 = zf[k - 1], z1 = zf[k]; c = [[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]];
        } else {
          let z = zf[k - 1];
          if (bb) z = sgn < 0 ? Math.min(z, bb.z0) : Math.max(z, bb.z1);
          const x0 = xf[i - 1], x1 = xf[i]; c = [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]];
        }
        const ks = c.map(v => key(...v));
        for (const kk of ks) { sum.set(kk, (sum.get(kk) || 0) + t); cnt.set(kk, (cnt.get(kk) || 0) + 1); }
        quads.push({ c, ks, ax, sgn });
      }
    }
    if (!quads.length) return;
    const pos = [], uv = [];
    for (const { c, ks, ax, sgn } of quads) {
      const u = ks.map(kk => ((sum.get(kk) / cnt.get(kk)) - lo) / span);
      const p = c.map(([x, y, z]) => ax === 0 ? [x + sgn * off, y, z] : [x, y, z + sgn * off]);
      for (const n of [0, 1, 2, 0, 2, 3]) { pos.push(...p[n]); uv.push(Math.min(1, Math.max(0, u[n])), 0.5); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: rampTexture(), side: THREE.DoubleSide }));
    mesh.raycast = () => {};
    mesh.renderOrder = 4;
    this.inletShade = mesh;
    this.scene3.add(mesh);
  }

  setDisplay(patch) {
    Object.assign(this.display, patch);
    this.#updateSectionTexture();
    if ('iso' in patch || 'isoDT' in patch) this.#updateIso();
    if ('mode' in patch || 'field' in patch) this.glyphDirty = true;
    if ('particles' in patch) this.streakDirty = true;
    if ('objOpacity' in patch) for (const g of this.meshes.values()) this.#applyOpacity(g);
    this.labelLayer.classList.toggle('hidden', !this.display.labels);
    if ('mesh' in patch) this.#updateMeshLines();
    if ('suction' in patch) this.#applySuctionVis();
    if ('cduColor' in patch) this.refreshCduColors();
  }

  /**
   * Show mesh: เส้นกริดของเมชที่ใช้คำนวณ (xf/yf/zf ของโดเมน — ตามขนาดเซลล์และเมชปรับความละเอียด)
   * วาดบนพื้น (ระนาบ x–z) และบนระนาบตัด (ถ้าแสดงอยู่)
   */
  #updateMeshLines() {
    if (this.meshLines) { this.scene3.remove(this.meshLines); this.meshLines.geometry.dispose(); this.meshLines.material.dispose(); this.meshLines = null; }
    const d = this.dom;
    if (!this.display.mesh || !d?.xf) return;
    const { xf, yf, zf } = d;
    const x0 = xf[0], x1 = xf[xf.length - 1], y0 = yf[0], y1 = yf[yf.length - 1], z0 = zf[0], z1 = zf[zf.length - 1];
    const v = [];
    const seg = (a, b, c, e, f, g) => v.push(a, b, c, e, f, g);
    const yg = 0.015;   // ยกจากพื้นเล็กน้อยกัน z-fighting
    for (const x of xf) seg(x, yg, z0, x, yg, z1);
    for (const z of zf) seg(x0, yg, z, x1, yg, z);
    const sec = this.section;
    if (sec?.show) {
      const p = sec.pos, e = 0.012;
      if (sec.axis === 'x') { for (const y of yf) seg(p + e, y, z0, p + e, y, z1); for (const z of zf) seg(p + e, y0, z, p + e, y1, z); }
      else if (sec.axis === 'z') { for (const y of yf) seg(x0, y, p + e, x1, y, p + e); for (const x of xf) seg(x, y0, p + e, x, y1, p + e); }
      else { for (const x of xf) seg(x, p + e, z0, x, p + e, z1); for (const z of zf) seg(x0, p + e, z, x1, p + e, z); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    this.meshLines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x2b3d4f, transparent: true, opacity: 0.5, depthWrite: false }));
    this.meshLines.renderOrder = 3;
    this.meshLines.raycast = () => {};
    this.scene3.add(this.meshLines);
  }

  /** เล่น / หยุดภาพเคลื่อนไหว — คืนค่าสถานะใหม่ */
  togglePlay(on = !this.display.playing) {
    this.display.playing = on;
    this.clock.getDelta();   // ไม่ให้เฟรมแรกหลังกดเล่นกระโดด
    this.streakDirty = true;
    return on;
  }

  fieldRange() {
    const r = this.results;
    if (!r) return null;
    const f = this.display.field;
    if (f === 'T') return [r.amb, r.amb + r.dTmax];
    if (f === 'dT') return [0, r.dTmax];
    if (f === 'C') return [0, 50];
    if (f === 'P') return r.pRange || [-1, 1];
    return [0, Math.max(0.5, Math.min(6, r.vmax))];
  }

  fieldValue(c) {
    const r = this.results, F = r.fields, f = this.display.field;
    if (f === 'T') return F.T[c];
    if (f === 'dT') return F.T[c] - r.amb;
    if (f === 'C') return F.C[c] * 100;
    if (f === 'P') return F.P ? F.P[c] : 0;
    return Math.hypot(F.u[c], F.v[c], F.w[c]);
  }

  /** ค่าตัวแปรที่เลือกที่จุดใด ๆ (trilinear) */
  valueAt(x, y, z) {
    const r = this.results, F = r.fields, f = this.display.field;
    if (f === 'T') return this.sample(F.T, x, y, z);
    if (f === 'dT') return this.sample(F.T, x, y, z) - r.amb;
    if (f === 'C') return this.sample(F.C, x, y, z) * 100;
    if (f === 'P') return F.P ? this.sample(F.P, x, y, z) : 0;
    return Math.hypot(this.sample(F.u, x, y, z), this.sample(F.v, x, y, z), this.sample(F.w, x, y, z));
  }

  #updateSectionTexture() {
    const m = this.secMesh.material;
    const r = this.results;
    if (!r || !this.dom || this.display.mode !== 'contour') {
      if (m.map) { m.map.dispose(); m.map = null; }
      // streamline / เวกเตอร์: ระนาบจาง ๆ พอให้เห็นตำแหน่งและจับลากได้
      m.color.set(0x3a8ee6); m.opacity = r ? 0.07 : 0.32; m.needsUpdate = true;
      this.secEdge.material.color.set(0x6fb6ff);
      return;
    }
    const M = r.mesh, { nx, ny, nz, sy, sz } = M, loc = locOf(M);
    const axis = this.section.axis, pos = this.section.pos;
    // la / lb = แกนของกริดตามแนวนอน / แนวตั้งของภาพ
    let cols, rows, idx, la, lb;
    if (axis === 'x') {
      const i = clampI(loc.x.cell(pos), 1, nx);
      cols = nz; rows = ny; la = loc.z; lb = loc.y; idx = (a, b) => i + (b + 1) * sy + (a + 1) * sz;
    } else if (axis === 'z') {
      const k = clampI(loc.z.cell(pos), 1, nz);
      cols = nx; rows = ny; la = loc.x; lb = loc.y; idx = (a, b) => (a + 1) + (b + 1) * sy + k * sz;
    } else {
      const j = clampI(loc.y.cell(pos), 1, ny);
      cols = nx; rows = nz; la = loc.x; lb = loc.z; idx = (a, b) => (a + 1) + j * sy + (b + 1) * sz;
    }
    const [lo, hi] = this.fieldRange();
    const span = Math.max(1e-6, hi - lo);
    // ค่าและชนิดเซลล์บนหน้าตัด (ความละเอียดเท่าเมช)
    const val = new Float32Array(cols * rows), sol = new Uint8Array(cols * rows);
    for (let b = 0; b < rows; b++)
      for (let a = 0; a < cols; a++) {
        const c = idx(a, b), q = a + b * cols;
        if (M.type[c] === 1) sol[q] = 1; else val[q] = this.fieldValue(c);
      }
    // ภาพเป็นพิกเซลขนาดเท่ากันในพิกัดจริง (เมชอาจมีเซลล์กว้างไม่เท่ากัน) ละเอียดกว่าเซลล์เล็กสุดถึง 8 เท่า
    // ค่าแทรกแบบ bilinear จากศูนย์กลางเซลล์รอบข้าง (ข้ามเซลล์ของแข็ง) แล้วปัดเป็นขั้นสี
    // → เส้นแบ่งขั้นสีเรียบ ไม่เป็นขั้นบันไดตามเซลล์
    const a0w = la.cc[0] + (la.cc[1] - la.cc[0]) / 2, b0w = lb.cc[0] + (lb.cc[1] - lb.cc[0]) / 2;   // ขอบโดเมนด้านต่ำ
    const La = la.cc[la.n + 1] - (la.cc[la.n + 1] - la.cc[la.n]) / 2 - a0w, Lb = lb.cc[lb.n + 1] - (lb.cc[lb.n + 1] - lb.cc[lb.n]) / 2 - b0w;
    const ppm = Math.max(1 / M.h, Math.min(8 / M.h, 2048 / Math.max(La, Lb)));
    const W = Math.max(2, Math.min(4096, Math.round(La * ppm))), H = Math.max(2, Math.min(4096, Math.round(Lb * ppm)));
    // ตำแหน่งของแต่ละคอลัมน์/แถวพิกเซลบนกริด: เซลล์ที่ครอบ และพิกัดดัชนีกึ่งกลางเซลล์ (ฐาน 0 = เซลล์ภายในแรก)
    const mapAxis = (L, n, origin, len, cnt) => {
      const cell = new Int32Array(n), i0 = new Int32Array(n), i1 = new Int32Array(n), t = new Float32Array(n);
      for (let p = 0; p < n; p++) {
        const x = origin + (p + 0.5) / n * len;
        cell[p] = clampI(L.cell(x), 1, cnt) - 1;
        const f = L.coord(x) - 1;
        i0[p] = Math.max(0, Math.min(cnt - 1, Math.floor(f)));
        i1[p] = Math.min(cnt - 1, i0[p] + 1);
        t[p] = Math.max(0, Math.min(1, f - i0[p]));
      }
      return { cell, i0, i1, t };
    };
    const A = mapAxis(la, W, a0w, La, cols), B = mapAxis(lb, H, b0w, Lb, rows);
    const buf = new Uint8Array(W * H * 4);
    const lut = [];
    for (let t = 0; t < CONTOUR_LEVELS; t++) lut.push(rgb((t + 0.5) / CONTOUR_LEVELS));
    for (let pb = 0; pb < H; pb++) {
      const cb = B.cell[pb], b0 = B.i0[pb], b1 = B.i1[pb], tb = B.t[pb];
      for (let pa = 0; pa < W; pa++) {
        const o = (pa + pb * W) * 4;
        const ca = A.cell[pa];
        if (sol[ca + cb * cols]) { buf[o] = 128; buf[o + 1] = 136; buf[o + 2] = 146; buf[o + 3] = 255; continue; }
        const a0 = A.i0[pa], a1 = A.i1[pa], ta = A.t[pa];
        let sw = 0, sv = 0;
        const add = (a, b, wgt) => { const q = a + b * cols; if (!sol[q] && wgt > 0) { sw += wgt; sv += wgt * val[q]; } };
        add(a0, b0, (1 - ta) * (1 - tb)); add(a1, b0, ta * (1 - tb));
        add(a0, b1, (1 - ta) * tb); add(a1, b1, ta * tb);
        const v = sw > 1e-9 ? sv / sw : val[ca + cb * cols];
        const t = Math.min(CONTOUR_LEVELS - 1, Math.max(0, Math.floor((v - lo) / span * CONTOUR_LEVELS)));
        const col = lut[t];
        buf[o] = col[0]; buf[o + 1] = col[1]; buf[o + 2] = col[2]; buf[o + 3] = 238;
      }
    }
    const tex = new THREE.DataTexture(buf, W, H, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    if (m.map) m.map.dispose();
    m.map = tex; m.color.set(0xffffff); m.opacity = 0.93; m.needsUpdate = true;
    this.secEdge.material.color.set(0xffffff);
  }

  /** ค่าที่จุดใด ๆ ในโดเมน (trilinear) — ใช้กับหัววัดและอนุภาค */
  sample(arr, x, y, z) {
    const M = this.results.mesh;
    const L = locOf(M);
    let fi = L.x.coord(x), fj = L.y.coord(y), fk = L.z.coord(z);
    fi = Math.min(M.NX - 1.001, Math.max(0, fi));
    fj = Math.min(M.NY - 1.001, Math.max(0, fj));
    fk = Math.min(M.NZ - 1.001, Math.max(0, fk));
    const i0 = fi | 0, j0 = fj | 0, k0 = fk | 0, s = fi - i0, t = fj - j0, r = fk - k0;
    const b = i0 + j0 * M.sy + k0 * M.sz, sy = M.sy, sz = M.sz;
    const l = (p, q) => p + s * (q - p);
    const a0 = l(arr[b], arr[b + 1]) + t * (l(arr[b + sy], arr[b + sy + 1]) - l(arr[b], arr[b + 1]));
    const a1 = l(arr[b + sz], arr[b + sz + 1]) + t * (l(arr[b + sz + sy], arr[b + sz + sy + 1]) - l(arr[b + sz], arr[b + sz + 1]));
    return a0 + r * (a1 - a0);
  }

  cellAt(x, y, z) {
    const M = this.results.mesh;
    const L = locOf(M), i = L.x.cell(x), j = L.y.cell(y), k = L.z.cell(z);
    return i + j * M.sy + k * M.sz;
  }

  /* ───────── อนุภาคลม (เส้นสั้นตามทิศลม) ───────── */

  #initStreaks() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_STREAKS * 6), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_STREAKS * 6), 3));
    this.streakGeo = g;
    this.streaks = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false }));
    this.streaks.frustumCulled = false;
    this.streaks.renderOrder = 4;
    this.scene3.add(this.streaks);
    this.p = new Float32Array(MAX_STREAKS * 3);
    this.pLife = new Float32Array(MAX_STREAKS);
    this.streakCount = 0;
  }

  /** จุดปล่อยอนุภาค: เหนือพัดลมทุกตัว */
  #seeds() {
    if (this._seeds && this._seedsFor === this.objects) return this._seeds;
    const s = [];
    for (const o of this.objects) {
      if (o.type !== 'cdu') continue;
      const sz = unitSize(o), r = o.rot * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
      // local (lx, y, lz) → world  (ด้านหน้าเครื่อง = +lz)
      const W = (lx, y, lz) => [o.x + lx * c + lz * sn, y, o.z - lx * sn + lz * c];
      const M = getModel(o.model), L = Math.max(0, o.duct || 0), yb = o.elev || 0;
      const mods = unitModules(o);
      if (M.discharge === 'front') {
        // ปากลมหน้าเครื่อง / ปลาย Hood / ระนาบเอียงของใบเบี่ยง — ปล่อยอนุภาคถัดออกไปตามทิศลำลม
        const F = M.fan, dv = o.deflect && o.deflect !== 'none' ? DEFLECT_DIRS[o.deflect] : [0, 0, 0];
        const k = dv[0] || dv[1] ? Math.SQRT1_2 : 0, n = dv[0] || dv[1] ? Math.SQRT1_2 : 1, off = 0.4;
        for (const fy of fanGroup(F).ys) s.push(W(F.lx + dv[0] * k * off, yb + fy + dv[1] * k * off, sz.d / 2 + L + n * off));
      } else if (L > 0 && o.hoodType === 'elbow') {
        const [vx, vz] = HOOD_DIRS[elbowDir(o)], yo = yb + sz.h + L - elbowOpen(o) / 2, out = Math.max(0, o.hoodOut || 0) + 0.4;
        if (vx) s.push(W(vx * (sz.w / 2 + out), yo, 0));
        else for (const m of mods) s.push(W((m.x0 + m.x1) / 2, yo, vz * (sz.d / 2 + out)));
      } else if (L > 0) {
        for (const m of mods) s.push(W((m.x0 + m.x1) / 2, yb + sz.h + L + 0.15, 0));
      } else for (const m of mods) for (let f = 0; f < m.fans; f++) {
        const lx = m.x0 + (m.x1 - m.x0) * (f + 0.5) / m.fans;
        s.push([o.x + lx * c, yb + sz.h + L + 0.15, o.z - lx * sn]);
      }
    }
    this._seeds = s; this._seedsFor = this.objects;
    return s;
  }

  #respawn(i) {
    const d = this.dom, p = this.p, o = i * 3;
    const seeds = this.#seeds();
    if (seeds.length && Math.random() < 0.55) {
      const s = seeds[(Math.random() * seeds.length) | 0];
      const a = Math.random() * Math.PI * 2, rr = Math.sqrt(Math.random()) * 0.32;
      p[o] = s[0] + Math.cos(a) * rr; p[o + 1] = s[1]; p[o + 2] = s[2] + Math.sin(a) * rr;
      this.pLife[i] = 3 + Math.random() * 7;
    } else {
      p[o] = d.ox + Math.random() * d.W; p[o + 1] = Math.random() * Math.min(d.H, 6); p[o + 2] = d.oz + Math.random() * d.D;
      this.pLife[i] = 1 + Math.random() * 4;
    }
  }

  #updateStreaks(dt) {
    const r = this.results;
    const show = !!r && this.display.particles;
    this.streaks.visible = show;
    if (!show) return;
    if (this.display.playing) { this.#advanceStreaks(dt); this.streakDirty = false; return; }
    // หยุดอยู่: คำนวณภาพนิ่งเฉพาะเมื่อผลเปลี่ยน — รอบแรกเดินล่วงหน้าให้อนุภาคกระจายทั่วโดเมนก่อน
    if (!this.streakDirty) return;
    this.streakDirty = false;
    const fresh = this.streakCount < MAX_STREAKS;
    for (let s = fresh ? 60 : 0; s > 0; s--) this.#advanceStreaks(0.05);
    this.#advanceStreaks(0);
  }

  #advanceStreaks(dt) {
    const r = this.results;
    const d = this.dom, F = r.fields, M = r.mesh;
    const n = MAX_STREAKS;
    if (this.streakCount < n) { for (let i = this.streakCount; i < n; i++) this.#respawn(i); this.streakCount = n; }
    const pos = this.streakGeo.attributes.position.array, col = this.streakGeo.attributes.color.array;
    const p = this.p;
    const lo = r.amb, span = Math.max(0.5, r.dTmax);
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      let x = p[o], y = p[o + 1], z = p[o + 2];
      const u = this.sample(F.u, x, y, z), v = this.sample(F.v, x, y, z), w = this.sample(F.w, x, y, z);
      const sp = Math.hypot(u, v, w);
      x += u * dt; y += v * dt; z += w * dt;
      this.pLife[i] -= dt;
      const out = x < d.ox || x > d.ox + d.W || z < d.oz || z > d.oz + d.D || y < 0 || y > d.H;
      if (out || this.pLife[i] <= 0 || (dt > 0 && sp < 0.05) || M.type[this.cellAt(x, y, z)] === 1) { this.#respawn(i); continue; }
      p[o] = x; p[o + 1] = y; p[o + 2] = z;
      const L = Math.min(0.6, 0.12 + sp * 0.09) / Math.max(sp, 1e-3);
      const q = i * 6;
      pos[q] = x - u * L; pos[q + 1] = y - v * L; pos[q + 2] = z - w * L;
      pos[q + 3] = x; pos[q + 4] = y; pos[q + 5] = z;
      const t = this.sample(F.T, x, y, z);
      const cc = rgb((t - lo) / span);
      col[q] = cc[0] / 400; col[q + 1] = cc[1] / 400; col[q + 2] = cc[2] / 400;
      col[q + 3] = cc[0] / 255; col[q + 4] = cc[1] / 255; col[q + 5] = cc[2] / 255;
    }
    this.streakGeo.attributes.position.needsUpdate = true;
    this.streakGeo.attributes.color.needsUpdate = true;
  }

  /* ───────── ผิวลมร้อน (iso-surface ด้วย surface nets) ───────── */

  #initIso() {
    this.isoMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({
      color: 0xff7a3c, transparent: true, opacity: 0.33, side: THREE.DoubleSide, depthWrite: false, roughness: 0.6,
    }));
    this.isoMesh.renderOrder = 3;
    this.isoMesh.raycast = () => {};
    this.scene3.add(this.isoMesh);
  }

  #updateIso() {
    const r = this.results;
    this.isoMesh.visible = !!r && this.display.iso;
    if (!this.isoMesh.visible) return;
    const geo = surfaceNets(r.mesh, r.fields.T, r.amb + this.display.isoDT);
    this.isoMesh.geometry.dispose();
    this.isoMesh.geometry = geo;
  }

  /* ───────── streamline และเวกเตอร์บนระนาบหน้าตัด ───────── */

  #initGlyphs() {
    // streamline: เส้นต่อจุด พร้อมเวลาเดินทางของลมตามเส้น (tt) ใช้ทำแสงวิ่งตามทิศลมเมื่อกดเล่น
    this.streamMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uAnim: { value: 0 } },
      vertexShader: `attribute vec3 acol; attribute float tt; varying vec3 vC; varying float vT;
        void main() { vC = acol; vT = tt; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform float uTime; uniform float uAnim; varying vec3 vC; varying float vT;
        void main() {
          float ph = fract((vT - uTime) * 0.7);
          float a = mix(0.9, 0.18 + 0.82 * pow(ph, 5.0), uAnim);
          gl_FragColor = vec4(vC, a);
        }`,
      transparent: true, depthWrite: false,
    });
    this.streamLines = new THREE.LineSegments(new THREE.BufferGeometry(), this.streamMat);
    this.streamLines.frustumCulled = false;
    this.streamLines.renderOrder = 5;
    this.streamLines.raycast = () => {};
    this.streamLines.visible = false;
    this.scene3.add(this.streamLines);
    // ลูกศรเวกเตอร์: ก้าน + หัว ยาว 1 หน่วยตามแกน +y (ปรับขนาดต่ออัน)
    const shaft = new THREE.CylinderGeometry(0.045, 0.045, 0.68, 6, 1);
    shaft.translate(0, 0.34, 0);
    const head = new THREE.ConeGeometry(0.14, 0.32, 8, 1);
    head.translate(0, 0.84, 0);
    this.arrowGeo = mergeGeo(shaft, head);
    this.arrowMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.vectors = null;
    this.glyphDirty = true;
    this.glyphTime = 0;
  }

  /** จุดบนระนาบหน้าตัดเป็นกริด ระยะห่าง sp — คืน [{x,y,z}] และแกนของระนาบ */
  #planeGrid(sp) {
    const d = this.dom, { axis, pos } = this.section, pts = [];
    const H = d.H, e = sp / 2;
    if (axis === 'x') for (let b = e; b < H; b += sp) for (let a = d.oz + e; a < d.oz + d.D; a += sp) pts.push([pos, b, a]);
    else if (axis === 'z') for (let b = e; b < H; b += sp) for (let a = d.ox + e; a < d.ox + d.W; a += sp) pts.push([a, b, pos]);
    else for (let b = d.oz + e; b < d.oz + d.D; b += sp) for (let a = d.ox + e; a < d.ox + d.W; a += sp) pts.push([a, pos, b]);
    return pts;
  }

  #planeArea() {
    const d = this.dom, a = this.section.axis;
    return a === 'x' ? d.D * d.H : a === 'z' ? d.W * d.H : d.W * d.D;
  }

  #updateGlyphs() {
    const r = this.results, mode = this.display.mode;
    const on = !!r && !!this.dom && this.section.show;
    this.streamLines.visible = on && mode === 'stream';
    if (this.vectors) this.vectors.visible = on && mode === 'vector';
    if (!on || mode === 'contour') return;
    if (mode === 'stream') this.#buildStreamlines(); else this.#buildVectors();
  }

  #buildVectors() {
    const r = this.results, M = r.mesh, F = r.fields;
    const sp = Math.max(M.h, Math.sqrt(this.#planeArea() / 1600));
    const [lo, hi] = this.fieldRange(), span = Math.max(1e-6, hi - lo);
    const vref = Math.max(0.5, Math.min(6, r.vmax));
    const items = [];
    for (const [x, y, z] of this.#planeGrid(sp)) {
      if (M.type[this.cellAt(x, y, z)] === 1) continue;
      const u = this.sample(F.u, x, y, z), v = this.sample(F.v, x, y, z), w = this.sample(F.w, x, y, z);
      const s = Math.hypot(u, v, w);
      if (s < vref * 0.02) continue;
      items.push([x, y, z, u / s, v / s, w / s, s, this.valueAt(x, y, z)]);
    }
    if (this.vectors) { this.scene3.remove(this.vectors); this.vectors.dispose(); this.vectors = null; }
    if (!items.length) return;
    const im = new THREE.InstancedMesh(this.arrowGeo, this.arrowMat, items.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3();
    const scl = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
    items.forEach(([x, y, z, ux, uy, uz, s, val], i) => {
      const L = sp * (0.25 + 0.85 * Math.min(1, s / vref));
      dir.set(ux, uy, uz);
      q.setFromUnitVectors(up, dir);
      scl.set(sp * 0.9, L, sp * 0.9);
      // วางกึ่งกลางลูกศรที่จุดกริด
      p.set(x, y, z).addScaledVector(dir, -L / 2);
      im.setMatrixAt(i, m4.compose(p, q, scl));
      const c = rgb((val - lo) / span);
      im.setColorAt(i, col.setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace));
    });
    im.instanceMatrix.needsUpdate = true;
    im.instanceColor.needsUpdate = true;
    im.raycast = () => {};
    im.renderOrder = 5;
    im.frustumCulled = false;
    this.vectors = im;
    this.scene3.add(im);
  }

  #buildStreamlines() {
    const r = this.results, M = r.mesh, F = r.fields, d = this.dom;
    const seedSp = Math.max(M.h * 1.5, Math.sqrt(this.#planeArea() / 320));
    const ds = Math.max(0.12, M.h * 0.5), maxSteps = Math.ceil(Math.min(120, 2.5 * Math.max(d.W, d.D, d.H)) / ds);
    const [lo, hi] = this.fieldRange(), span = Math.max(1e-6, hi - lo);
    const pos = [], col = [], tt = [];
    const vel = (x, y, z, o) => { o[0] = this.sample(F.u, x, y, z); o[1] = this.sample(F.v, x, y, z); o[2] = this.sample(F.w, x, y, z); return Math.hypot(o[0], o[1], o[2]); };
    const inside = (x, y, z) => x > d.ox && x < d.ox + d.W && z > d.oz && z < d.oz + d.D && y > 0 && y < d.H && M.type[this.cellAt(x, y, z)] !== 1;
    const k1 = [0, 0, 0], k2 = [0, 0, 0];
    // เดินตามสนามความเร็ว (RK2 ระยะทางคงที่) ทิศ sgn = +1 ตามลม, −1 ย้อนลม — คืนจุด [x,y,z,t]
    const trace = (x, y, z, sgn) => {
      const out = [];
      let t = 0;
      for (let n = 0; n < maxSteps; n++) {
        const s1 = vel(x, y, z, k1);
        if (s1 < 0.03) break;
        const h1 = sgn * ds / s1;
        const mx = x + k1[0] * h1 / 2, my = y + k1[1] * h1 / 2, mz = z + k1[2] * h1 / 2;
        if (!inside(mx, my, mz)) break;
        const s2 = vel(mx, my, mz, k2);
        if (s2 < 0.03) break;
        const h2 = sgn * ds / s2;
        x += k2[0] * h2; y += k2[1] * h2; z += k2[2] * h2;
        t += ds / s2;
        if (!inside(x, y, z)) break;
        out.push([x, y, z, sgn * t]);
      }
      return out;
    };
    for (const [x, y, z] of this.#planeGrid(seedSp)) {
      if (!inside(x, y, z)) continue;
      const line = [...trace(x, y, z, -1).reverse(), [x, y, z, 0], ...trace(x, y, z, 1)];
      if (line.length < 3) continue;
      // เลื่อนเฟสสุ่มต่อเส้น ไม่ให้แสงวิ่งพร้อมกันทุกเส้น
      const ph = Math.random() * 4;
      let prev = null;
      for (const q of line) {
        const c = rgb((this.valueAt(q[0], q[1], q[2]) - lo) / span);
        const cur = [q[0], q[1], q[2], c[0] / 255, c[1] / 255, c[2] / 255, q[3] + ph];
        if (prev) for (const v of [prev, cur]) { pos.push(v[0], v[1], v[2]); col.push(v[3], v[4], v[5]); tt.push(v[6]); }
        prev = cur;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('acol', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('tt', new THREE.Float32BufferAttribute(tt, 1));
    this.streamLines.geometry.dispose();
    this.streamLines.geometry = g;
  }

  /* ───────── ข้อมูล CDU เมื่อคลิกเลือก ───────── */

  #initPopup() {
    const el = this.popup = document.createElement('div');
    el.className = 'cdu-pop';
    el.hidden = true;
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('click', (e) => {
      if (e.target.closest('.pop-x')) { this.popupClosed = true; el.hidden = true; }
    });
    this.host.appendChild(el);
  }

  #fillPopup() {
    const el = this.popup;
    if (!el) return;
    const o = this.objects.find(q => q.id === this.selectedId);
    if (!o || o.type !== 'cdu' || this.popupClosed) { el.hidden = true; return; }
    const m = getModel(o.model);
    const u = this.results?.units?.find(q => q.id === o.id);
    const b = this.sceneData?.bands || { green: 40, red: 46 };
    const band = t => (t <= b.green ? 'green' : t <= b.red ? 'yellow' : 'red');
    const chip = t => `<i class="chip chip-${band(t)}"></i>`;
    let html = `<button class="pop-x" title="${tr('ปิด', 'Close')}">×</button>
      <div class="pop-h"><span class="muted">No. CDU</span> <b>${esc(o.name)}</b></div>
      <div class="pop-row"><span>${tr('รุ่นเครื่อง', 'Model')}</span><b>${esc(m.id)}</b></div>
      <div class="pop-row"><span>${tr('ขนาด', 'Size')}</span><span class="mono">${m.hp} HP · ${m.kw.toFixed(1)} kW</span></div>`;
    if (u) {
      const tMax = Math.max(...u.modules.map(q => q.Tin));
      html += `<div class="pop-row pop-big"><span>${tr('อุณหภูมิลมกลับ', 'Return-air temperature')}</span><b class="mono">${chip(tMax)}${u.Tin.toFixed(1)} °C</b></div>
        <div class="pop-row"><span>${tr('จุดร้อนสุดหน้าคอยล์', 'Coil hot spot')}</span><span class="mono">${u.TinMax.toFixed(1)} °C</span></div>
        <div class="pop-row"><span>${tr('สูงกว่าอากาศภายนอก', 'Above ambient')}</span><span class="mono st-${u.status.key}">+${u.dT.toFixed(2)} °C</span></div>
        <div class="pop-row"><span>${tr('capacity ที่ได้', 'Available capacity')}</span><span class="mono">${(u.capF * 100).toFixed(1)}%</span></div>${u.est ? `<div class="pop-row est-note">(${EST_TEXT()})</div>` : ''}`;
      if (u.modules.length > 1)
        html += `<div class="pop-mods">${u.modules.map((q, i) => `<span>${chip(q.Tin)}${tr('โมดูล', 'Module')} ${i + 1}: <b class="mono">${q.Tin.toFixed(1)} °C</b></span>`).join('')}</div>`;
    } else html += `<div class="pop-row muted">${tr('ยังไม่มีผล — กด คำนวณ เพื่อดูอุณหภูมิลมกลับ', 'No results yet — press Run to see the return-air temperature')}</div>`;
    el.innerHTML = html;
    el.hidden = false;
  }

  #placePopup() {
    const el = this.popup;
    if (!el || el.hidden) return;
    const g = this.meshes.get(this.selectedId);
    if (!g) { el.hidden = true; return; }
    const v = g.userData.anchor.clone().project(this.camera);
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const off = v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05;
    el.style.visibility = off ? 'hidden' : '';
    if (off) return;
    // ไม่ให้หลุดขอบจอ
    const pw = el.offsetWidth, ph = el.offsetHeight;
    const x = Math.min(w - pw - 6, Math.max(6, (v.x * 0.5 + 0.5) * w - pw / 2));
    const y = Math.min(h - ph - 6, Math.max(6, (-v.y * 0.5 + 0.5) * h - ph - 14));
    el.style.transform = `translate(${x}px,${y}px)`;
  }

  /* ───────── ตัวจับลาก (handles) ───────── */

  #buildHandles() {
    for (const c of [...this.gHandles.children]) { this.gHandles.remove(c); disposeGroup(c); }
    const o = this.objects.find(q => q.id === this.selectedId);
    if (!o || o.type !== 'wall') return;
    for (const end of [1, 2]) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.22, 18, 12), new THREE.MeshBasicMaterial({ color: ACCENT, depthTest: false }));
      m.renderOrder = 12;
      m.position.set(o['x' + end], (o.gap || 0) + o.height + 0.3, o['z' + end]);
      m.userData.handle = { id: o.id, end };
      this.gHandles.add(m);
    }
  }

  /* ───────── การโต้ตอบ ───────── */

  /** ล็อกโมเดล (มีผลคำนวณอยู่): คลิกวัตถุได้แค่เลือกดู — ลาก/ย้าย/ยืดผนังไม่ได้ */
  setLocked(on) { this.locked = !!on; }

  setTool(tool) {
    this.tool = tool;
    this.draw = null;
    this.cmd = CMD_TOOLS.includes(tool)
      ? { id: this.objects?.some(q => q.id === this.selectedId) ? this.selectedId : null, base: null, typed: '' }
      : null;
    this.#clearPreview();
    this.renderer.domElement.style.cursor = tool === 'select' ? '' : 'crosshair';
  }

  /**
   * พิมพ์ความยาวระหว่างลากผนัง: ตัวเลข/จุด สะสมไว้, Backspace ลบ, Enter สร้างช่วงผนังตามทิศเมาส์
   * คืน true ถ้าใช้ปุ่มนี้ไปแล้ว (ไม่ต้องส่งต่อเป็นคีย์ลัด)
   */
  typeLength(key) {
    if (this.cmd) return this.#cmdType(key);
    if (this.tool !== 'wall' || !this.draw) return false;
    const d = this.draw;
    if (/^[0-9.]$/.test(key)) {
      d.typed = (d.typed || '') + key;
    } else if (key === 'Backspace' && d.typed) {
      d.typed = d.typed.slice(0, -1);
    } else if (key === 'Enter' && d.typed) {
      const L = parseFloat(d.typed);
      d.typed = '';
      const hv = this.hover || { x: d.x + 1, z: d.z };
      let ux = hv.x - d.x, uz = hv.z - d.z;
      if (hv.lock) { if (Math.abs(ux) > Math.abs(uz)) uz = 0; else ux = 0; }
      const n = Math.hypot(ux, uz);
      if (!(L > 0.05) || n < 1e-6) return true;
      const r3 = v => Math.round(v * 1000) / 1000;
      const { x, z } = this.#clampXZ(r3(d.x + ux / n * L), r3(d.z + uz / n * L));
      if (Math.hypot(x - d.x, z - d.z) < 0.05) return true;
      this.cb.onCreate('wall', { x1: d.x, z1: d.z, x2: x, z2: z });
      this.draw = { ...d, x, z, n: d.n + 1, typed: '' };
    } else return false;
    this.#lengthHint();
    return true;
  }

  #lengthHint() {
    const l = this.dimLabel;
    if (!l || !this.draw) return;
    l.textContent = this.draw.typed ? tr(`ความยาว ${this.draw.typed} m ↵`, `Length ${this.draw.typed} m ↵`) : tr('พิมพ์ความยาว (ม.) แล้วกด Enter', 'Type a length (m), then press Enter');
    l.style.display = 'block';
  }

  cancelDraw() {
    const had = !!this.draw;
    this.draw = null;
    this.#clearPreview();
    return had;
  }

  #clearPreview() {
    for (const c of [...this.gPreview.children]) { this.gPreview.remove(c); disposeGroup(c); }
    if (this.dimLabel) this.dimLabel.style.display = 'none';
  }

  #pick(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    return this.ray;
  }

  #ground(e, y = 0) {
    const ray = this.#pick(e);
    const pt = new THREE.Vector3();
    const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), pt) ? pt : null;
    this.snapHit = false;
    // ดูดเข้าจุดปลายเส้นของแบบ DXF: ขณะถือเครื่องมือวาง/แก้ไข หรือขณะลาก (ปุ่มซ้ายค้าง) · Alt = ไม่ดูด
    const active = hit && y === 0 && this.ul.snap && this.ul.pts && !e.altKey && (this.tool !== 'select' || (e.buttons & 1));
    if (active) {
      const cam = this.camera.isOrthographicCamera ? this.orthoSize : this.camera.position.distanceTo(this.controls.target);
      const tol = Math.max(0.12, cam * 0.012);
      const P = this.ul.pts;
      let best = tol * tol, bi = -1;
      for (let k = 0; k < P.length; k += 2) {
        const dx = P[k] - hit.x, dz = P[k + 1] - hit.z, d2 = dx * dx + dz * dz;
        if (d2 < best) { best = d2; bi = k; }
      }
      if (bi >= 0) { hit.x = P[bi]; hit.z = P[bi + 1]; this.snapHit = true; }
    }
    this.snapMark.visible = this.snapHit;
    if (this.snapHit) this.snapMark.position.set(hit.x, 0.03, hit.z);
    return hit;
  }

  /**
   * แบบ DXF ฉากหลัง: layers = [{ color, visible, segs: Float32Array [x1, z1, x2, z2, …] (พิกัดโลก ม.) }]
   * snapPts = Float32Array [x, z, …] จุดปลายเส้นสำหรับดูด · bbox = { x0, z0, x1, z1 } · opacity 0–1
   */
  setUnderlay(layers, snapPts, bbox, opacity = 0.85) {
    for (const c of [...this.gUnder.children]) { this.gUnder.remove(c); c.geometry?.dispose(); c.material?.dispose(); }
    this.ul.pts = layers && snapPts?.length ? snapPts : null;
    this.ul.bbox = layers ? bbox : null;
    for (const l of layers || []) {
      if (!l.visible || !l.segs.length) continue;
      const pos = new Float32Array(l.segs.length / 2 * 3);
      for (let k = 0, q = 0; k < l.segs.length; k += 2, q += 3) { pos[q] = l.segs[k]; pos[q + 1] = 0.015; pos[q + 2] = l.segs[k + 1]; }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const m = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: new THREE.Color(l.color), transparent: true, opacity, depthWrite: false }));
      m.renderOrder = 2;
      m.raycast = () => {};
      this.gUnder.add(m);
    }
  }

  setUnderlaySnap(on) { this.ul.snap = !!on; if (!on) this.snapMark.visible = false; }

  /** พื้นที่ที่วางวัตถุได้: กริดแกนของโดเมน รวมกับขอบเขตของแบบ DXF ฉากหลัง */
  #area() {
    const d = this.dom;
    if (!d) return null;
    const b = this.ul.bbox;
    if (!b) return { ox: d.ox, oz: d.oz, W: d.W, D: d.D };
    const x0 = Math.min(d.ox, b.x0), z0 = Math.min(d.oz, b.z0);
    return { ox: x0, oz: z0, W: Math.max(d.ox + d.W, b.x1) - x0, D: Math.max(d.oz + d.D, b.z1) - z0 };
  }

  /** ล็อกแนวแกน: โหมด Ortho (F8) หรือกด Shift — กด Shift ขณะเปิด Ortho = ปลดล็อกชั่วคราว */
  #lock(e) { return e.shiftKey !== this.orthoMode; }

  setOrtho(on) { this.orthoMode = !!on; }

  /** จุดบนพื้นใต้เมาส์ (ปัด 0.1 ม. และอยู่ในกริดแกน) หรือ null ถ้าเมาส์ไม่อยู่บนมุมมอง */
  cursorPoint() {
    if (!this.cursor) return null;
    const r = v => Math.round(v / SNAP) * SNAP;
    return this.#clampXZ(r(this.cursor.x), r(this.cursor.z));
  }

  /** ให้วัตถุอยู่ในกริดแกน (ใช้หลังวางวัตถุที่คัดลอก) */
  keepInside(o) { this.#keepInside(o); }

  /** บีบจุด (x, z) ให้อยู่ในพื้นที่แกน (กริดพื้นของโดเมน) — inset = ระยะเว้นจากขอบ */
  #clampXZ(x, z, ix = 0, iz = 0) {
    const d = this.#area();
    if (!d) return { x, z };
    const cl = (v, a, b) => (a > b ? (a + b) / 2 : Math.min(b, Math.max(a, v)));
    const r = v => Math.round(v * 1000) / 1000;
    return { x: r(cl(x, d.ox + ix, d.ox + d.W - ix)), z: r(cl(z, d.oz + iz, d.oz + d.D - iz)) };
  }

  /** เลื่อนวัตถุทั้งชิ้นกลับเข้ามาในพื้นที่แกน ถ้ามีส่วนใดล้นขอบ */
  #keepInside(o) {
    const d = this.#area();
    if (!d) return;
    const b = objectBounds(o);
    const shift = (lo, hi, a, w) => (hi - lo > w ? a + w / 2 - (lo + hi) / 2 : lo < a ? a - lo : hi > a + w ? a + w - hi : 0);
    const dx = shift(b.x0, b.x1, d.ox, d.W), dz = shift(b.z0, b.z1, d.oz, d.D);
    if (!dx && !dz) return;
    const r = v => Math.round(v * 1000) / 1000;
    if (o.type === 'wall') { o.x1 = r(o.x1 + dx); o.x2 = r(o.x2 + dx); o.z1 = r(o.z1 + dz); o.z2 = r(o.z2 + dz); }
    else { o.x = r(o.x + dx); o.z = r(o.z + dz); }
  }

  /** ระยะครึ่งรอยเท้าของ CDU ใหม่ (ใช้เว้นขอบตอนวาง) */
  #newCduHalf() {
    const fp = cduFootprint({ model: this.cb.newCduModel?.() || 'RXQ16BY1S', rot: this.cb.newCduRot?.() || 0 });
    return { hx: fp.sx / 2, hz: fp.sz / 2 };
  }

  /** วัตถุที่ถูกชี้ (ให้ CDU/ผนังมาก่อนแผ่นพื้นที่บังอยู่ด้านบน) */
  #hitObject(e) {
    const hits = this.#pick(e).intersectObjects(this.gObjects.children, true);
    if (!hits.length) return null;
    const isSlab = (h) => this.objects.find(q => q.id === h.object.userData.objId)?.type === 'slab';
    const hit = hits.find(h => h.object.userData.objId != null && !isSlab(h)) || hits[0];
    return hit.object.userData.objId != null ? this.objects.find(q => q.id === hit.object.userData.objId) || null : null;
  }

  /**
   * ขณะใช้เครื่องมือวาง (CDU/ผนัง) แล้วคลิกโดนวัตถุที่มีอยู่ → เลือกวัตถุนั้นแทนการวางซ้ำทับ
   * (ผนัง: ถ้าคลิกใกล้ปลายผนังเดิม ยังเริ่มลากผนังต่อจากมุมได้ตามปกติ)
   */
  #pickInsteadOfCreate(e, snap) {
    if (this.draw || (this.tool !== 'cdu' && this.tool !== 'wall')) return null;
    const o = this.#hitObject(e);
    if (!o || o.type === 'slab' || o.type === 'building') return null;
    if (this.tool === 'wall' && o.type === 'wall') {
      const g = this.#ground(e);
      if (g) {
        const x = snap(g.x, e), z = snap(g.z, e);
        if (Math.hypot(x - o.x1, z - o.z1) < 0.35 || Math.hypot(x - o.x2, z - o.z2) < 0.35) return null;
      }
    }
    return o;
  }

  #initInput() {
    const el = this.renderer.domElement;
    // จุดที่ดูดเข้าปลายเส้น DXF แล้วใช้ค่าตรงตามแบบ ไม่ปัดเศษ
    const snap = (v, e) => this.snapHit ? v : e.altKey ? Math.round(v * 100) / 100 : Math.round(v / SNAP) * SNAP;
    this.snapFn = snap;
    let drag = null, down = null;

    this.dimLabel = document.createElement('div');
    this.dimLabel.className = 'dimlabel';
    this.host.appendChild(this.dimLabel);

    // ใช้ capture เพื่อให้ตัดสินก่อน OrbitControls ว่าคลิกนี้เป็นการลากวัตถุหรือหมุนกล้อง
    this.host.addEventListener('pointerdown', (e) => {
      if (e.target !== el) return;
      down = { x: e.clientX, y: e.clientY };
      if (e.button !== 0) return;
      if (this.tool !== 'select') {
        e.stopPropagation();
        const o = this.#pickInsteadOfCreate(e, snap);
        if (o) {
          this.#clearPreview();
          this.cb.onPickWhileTool ? this.cb.onPickWhileTool(o.id) : this.cb.onSelect(o.id);
          return;
        }
        this.#toolClick(e, snap);
        return;
      }
      const ray = this.#pick(e);
      // 1) ตัวจับลากของผนัง / ระนาบหน้าตัด
      const hh = ray.intersectObjects([this.locked ? null : this.gHandles.children, this.secGroup.visible ? this.secKnob : null].flat().filter(Boolean), false);
      if (hh.length) {
        e.stopPropagation();
        const obj = hh[0].object;
        if (obj === this.secKnob) drag = { kind: 'section' };
        else {
          const hd = obj.userData.handle;
          drag = { kind: 'end', id: hd.id, end: hd.end, moved: false, sx: e.clientX, sy: e.clientY };
        }
        el.setPointerCapture(e.pointerId);
        return;
      }
      // 2) วัตถุ
      const hits = ray.intersectObjects(this.gObjects.children, true);
      if (hits.length) {
        // หลังคา/แผ่นพื้นบังวัตถุด้านล่าง → ให้วัตถุอื่นที่ถูกชี้ (CDU ผนัง) ได้รับการเลือกก่อน
        const isSlab = (h) => this.objects.find(q => q.id === h.object.userData.objId)?.type === 'slab';
        const hit = hits.find(h => h.object.userData.objId != null && !isSlab(h)) || hits[0];
        const id = hit.object.userData.objId;
        if (id != null) {
          e.stopPropagation();
          this.cb.onSelect(id);
          const o = this.objects.find(q => q.id === id);
          const g = this.#ground(e);
          if (o && g && !this.locked) {
            const ref = o.type === 'wall' ? { x: o.x1, z: o.z1 } : { x: o.x, z: o.z };
            drag = { kind: 'move', id, off: { x: ref.x - g.x, z: ref.z - g.z }, start: { ...o }, moved: false, sx: e.clientX, sy: e.clientY };
            el.setPointerCapture(e.pointerId);
          }
        }
      }
    }, { capture: true });

    el.addEventListener('pointermove', (e) => {
      this.cursor = this.#ground(e);
      if (drag) { this.#dragMove(e, drag, snap); return; }
      if (this.tool !== 'select') { this.#toolHover(e, snap); return; }
      this.#probe(e);
    });

    const end = (e) => {
      if (drag) {
        const d = drag;
        drag = null;
        this.dimLabel.style.display = 'none';
        if (d.kind === 'section') this.cb.onSectionMoved?.(this.section.pos, true);
        else if (d.moved) this.cb.onObjectEdited(d.id);
        try { el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        return;
      }
      // คลิกพื้นที่ว่าง (ไม่ได้ลากหมุนกล้อง) → ยกเลิกการเลือก
      if (down && e.button === 0 && this.tool === 'select' && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) {
        const hits = this.#pick(e).intersectObjects(this.gObjects.children, true);
        if (!hits.length) this.cb.onSelect(null);
      }
      down = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('pointerleave', () => { this.cursor = null; this.cb.onProbe?.(null); });
    el.addEventListener('dblclick', () => { if (this.tool === 'wall') this.cancelDraw(); });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  #dragMove(e, d, snap) {
    if (d.kind === 'section') {
      const ax = this.section.axis;
      const n = ax === 'x' ? new THREE.Vector3(1, 0, 0) : ax === 'z' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
      const ray = this.#pick(e).ray;
      // ระนาบสำหรับลาก: มีแกน n อยู่ในระนาบ และหันเข้าหากล้องให้มากที่สุด
      const view = ray.direction.clone();
      const pn = view.clone().sub(n.clone().multiplyScalar(view.dot(n)));
      if (pn.lengthSq() < 1e-6) return;
      pn.normalize();
      const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(pn, this.secKnob.getWorldPosition(new THREE.Vector3()));
      const pt = new THREE.Vector3();
      if (!ray.intersectPlane(pl, pt)) return;
      const lim = this.sectionLimits();
      const v = Math.min(lim[1], Math.max(lim[0], Math.round(pt.dot(n) / 0.05) * 0.05));
      if (v !== this.section.pos) {
        this.section.pos = v;
        this.#updateSectionGeometry();
        this.#updateSectionTexture();
        this.glyphDirty = true;
        this.#updateMeshLines();
        this.cb.onSectionMoved?.(v, false);
      }
      return;
    }
    const o = this.objects.find(q => q.id === d.id);
    const g = this.#ground(e);
    if (!o || !g) return;
    if (!d.moved) {
      // มือสั่นตอนคลิกเลือก (ขยับไม่ถึง 5 px) ไม่นับเป็นการลาก — ไม่ให้แบบเปลี่ยนและผลคำนวณหายโดยไม่ตั้งใจ
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 5) return;
      this.cb.onBeginEdit?.(); d.moved = true;
    }
    if (d.kind === 'end') {
      let { x, z } = this.#clampXZ(snap(g.x, e), snap(g.z, e));
      const ox2 = o[d.end === 1 ? 'x2' : 'x1'], oz2 = o[d.end === 1 ? 'z2' : 'z1'];
      if (this.#lock(e)) { if (Math.abs(x - ox2) > Math.abs(z - oz2)) z = oz2; else x = ox2; }
      o['x' + d.end] = x; o['z' + d.end] = z;
      this.#showDim(e, `${fmt(Math.hypot(o.x2 - o.x1, o.z2 - o.z1))} m`);
    } else if (o.type === 'wall') {
      const nx = snap(g.x + d.off.x, e), nz = snap(g.z + d.off.z, e);
      const dx = nx - o.x1, dz = nz - o.z1;
      o.x1 += dx; o.x2 += dx; o.z1 += dz; o.z2 += dz;
      this.#keepInside(o);
    } else {
      o.x = snap(g.x + d.off.x, e); o.z = snap(g.z + d.off.z, e);
      this.#keepInside(o);
      this.#showDim(e, `x ${fmt(o.x)} · z ${fmt(o.z)}`);
    }
    this.refreshObject(o);
    this.cb.onObjectMoving?.(o);
  }

  #showDim(e, text) {
    const r = this.host.getBoundingClientRect();
    const l = this.dimLabel;
    l.textContent = text;
    l.style.display = 'block';
    // ไม่ให้ป้ายตกขอบขวา/ล่างของภาพ
    l.style.left = Math.max(6, Math.min(e.clientX - r.left + 14, r.width - l.offsetWidth - 6)) + 'px';
    l.style.top = Math.max(6, Math.min(e.clientY - r.top + 14, r.height - l.offsetHeight - 6)) + 'px';
  }

  #toolHover(e, snap) {
    if (this.cmd) { this.#cmdHover(e, snap); return; }
    const g = this.#ground(e);
    this.#clearPreview();
    if (!g) return;
    let x = snap(g.x, e), z = snap(g.z, e);
    if (this.tool === 'cdu') { const h = this.#newCduHalf(); ({ x, z } = this.#clampXZ(x, z, h.hx, h.hz)); }
    else ({ x, z } = this.#clampXZ(x, z));
    this.hover = { x, z, lock: this.#lock(e) };
    const ghost = new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.35, depthWrite: false });
    const line = new THREE.LineBasicMaterial({ color: ACCENT });
    if (this.tool === 'cdu') {
      const fp = cduFootprint({ model: this.cb.newCduModel?.() || 'RXQ16BY1S', rot: this.cb.newCduRot?.() || 0 });
      const m = new THREE.Mesh(new THREE.BoxGeometry(fp.sx, fp.h, fp.sz), ghost);
      m.position.set(x, fp.h / 2 + 0.2, z);
      this.gPreview.add(m);
      this.#showDim(e, `x ${fmt(x)} · z ${fmt(z)}`);
    } else if (this.tool === 'wall') {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), ghost);
      dot.position.set(x, 0.1, z);
      this.gPreview.add(dot);
      if (this.draw) {
        let ex = x, ez = z;
        if (this.#lock(e)) { if (Math.abs(ex - this.draw.x) > Math.abs(ez - this.draw.z)) ez = this.draw.z; else ex = this.draw.x; }
        const L = Math.hypot(ex - this.draw.x, ez - this.draw.z);
        const hgt = this.cb.newWallHeight?.() || 2.4;
        const m = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.01, L), hgt, 0.15), ghost);
        m.position.set((ex + this.draw.x) / 2, hgt / 2, (ez + this.draw.z) / 2);
        m.rotation.y = -Math.atan2(ez - this.draw.z, ex - this.draw.x);
        this.gPreview.add(m);
        this.#showDim(e, this.draw.typed ? tr(`ความยาว ${this.draw.typed} m ↵`, `Length ${this.draw.typed} m ↵`) : `${fmt(L)} m · ${tr('พิมพ์ค่าได้', 'type a value')}`);
      } else this.#showDim(e, `x ${fmt(x)} · z ${fmt(z)}`);
    } else if (this.tool === 'building' || this.tool === 'slab') {
      if (this.draw) {
        const w = Math.abs(x - this.draw.x), dd = Math.abs(z - this.draw.z);
        const slab = this.tool === 'slab';
        const hgt = slab ? 0.2 : 4.5, yc = slab ? 3 - 0.1 : hgt / 2;
        const m = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.01, w), hgt, Math.max(0.01, dd)), ghost);
        m.position.set((x + this.draw.x) / 2, yc, (z + this.draw.z) / 2);
        this.gPreview.add(m);
        const pts = [this.draw.x, 0.02, this.draw.z, x, 0.02, this.draw.z, x, 0.02, z, this.draw.x, 0.02, z, this.draw.x, 0.02, this.draw.z];
        const lg = new THREE.BufferGeometry();
        lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        this.gPreview.add(new THREE.Line(lg, line));
        this.#showDim(e, `${fmt(w)} × ${fmt(dd)} m`);
      } else this.#showDim(e, `x ${fmt(x)} · z ${fmt(z)}`);
    }
  }

  #toolClick(e, snap) {
    if (this.cmd) { this.#cmdClick(e, snap); return; }
    const g = this.#ground(e);
    if (!g) return;
    let x = snap(g.x, e), z = snap(g.z, e);
    // วางได้เฉพาะในพื้นที่แกน (กริดพื้นของโดเมน) — คลิกนอกขอบจะถูกดึงเข้ามาที่ขอบ
    if (this.tool === 'cdu') { const h = this.#newCduHalf(); ({ x, z } = this.#clampXZ(x, z, h.hx, h.hz)); }
    else ({ x, z } = this.#clampXZ(x, z));
    if (this.tool === 'cdu') {
      this.cb.onCreate('cdu', { x, z });
    } else if (this.tool === 'wall') {
      if (!this.draw) { this.draw = { x, z, sx: x, sz: z, n: 0 }; return; }
      if (this.#lock(e)) { if (Math.abs(x - this.draw.x) > Math.abs(z - this.draw.z)) z = this.draw.z; else x = this.draw.x; }
      if (Math.hypot(x - this.draw.x, z - this.draw.z) < 0.2) return;
      this.cb.onCreate('wall', { x1: this.draw.x, z1: this.draw.z, x2: x, z2: z });
      const closed = this.draw.n >= 1 && Math.hypot(x - this.draw.sx, z - this.draw.sz) < 0.25;
      if (closed) { this.draw = null; this.#clearPreview(); }
      else this.draw = { ...this.draw, x, z, n: this.draw.n + 1 };
    } else if (this.tool === 'building' || this.tool === 'slab') {
      if (!this.draw) { this.draw = { x, z }; return; }
      const w = Math.abs(x - this.draw.x), d = Math.abs(z - this.draw.z);
      if (w < 0.3 || d < 0.3) return;
      this.cb.onCreate(this.tool, { x: (x + this.draw.x) / 2, z: (z + this.draw.z) / 2, w, d });
      this.draw = null;
      this.#clearPreview();
    }
  }

  /* ───────── คำสั่ง Move / Offset แบบ AutoCAD ───────── */

  #cmdObj() {
    return this.cmd?.id != null ? this.objects.find(q => q.id === this.cmd.id) || null : null;
  }

  /** สำเนาวัตถุที่เลื่อนไป (dx, dz) แล้วดึงให้อยู่ในกริดแกน — ใช้แสดงภาพตัวอย่าง */
  #shifted(o, dx, dz) {
    const c = { ...o };
    if (c.type === 'wall') { c.x1 += dx; c.x2 += dx; c.z1 += dz; c.z2 += dz; } else { c.x += dx; c.z += dz; }
    this.#keepInside(c);
    return c;
  }

  /** ภาพเงาโปร่งสีฟ้าของวัตถุ (ไม่รับการคลิก) */
  #ghost(o) {
    const g = o.type === 'cdu' ? this.#cduMesh(o) : o.type === 'wall' ? this.#wallMesh(o)
      : o.type === 'slab' ? this.#slabMesh(o) : this.#buildingMesh(o);
    const mm = new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.35, depthWrite: false });
    const lm = new THREE.LineBasicMaterial({ color: ACCENT });
    g.traverse(m => {
      if (!m.isMesh && !m.isLine) return;
      for (const x of Array.isArray(m.material) ? m.material : [m.material]) x?.dispose?.();
      m.material = m.isMesh ? mm : lm;
      m.raycast = () => {};
    });
    this.gPreview.add(g);
  }

  #previewLine(a, b) {
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute([a.x, 0.05, a.z, b.x, 0.05, b.z], 3));
    this.gPreview.add(new THREE.Line(lg, new THREE.LineDashedMaterial({ color: ACCENT, dashSize: 0.3, gapSize: 0.2 })).computeLineDistances());
  }

  /** ล็อกจุด p ให้อยู่แนวแกนเดียวกับจุดฐาน (Ortho) */
  #lockTo(base, p, lock) {
    if (!lock) return p;
    return Math.abs(p.x - base.x) > Math.abs(p.z - base.z) ? { x: p.x, z: base.z } : { x: base.x, z: p.z };
  }

  /**
   * ระยะเลื่อนของ Offset ไปฝั่งที่เมาส์ชี้
   *   ผนัง: สำเนาขนานห่างตั้งฉาก dist
   *   CDU/อาคาร/พื้น: สำเนาเว้นช่องว่างระหว่างขอบ dist ตามแกนที่เมาส์อยู่ (เช่น ระยะ service ระหว่างเครื่อง)
   */
  #offsetDelta(o, p, dist) {
    if (o.type === 'wall') {
      const L = Math.hypot(o.x2 - o.x1, o.z2 - o.z1) || 1;
      const nx = -(o.z2 - o.z1) / L, nz = (o.x2 - o.x1) / L;
      const side = ((p.x - (o.x1 + o.x2) / 2) * nx + (p.z - (o.z1 + o.z2) / 2) * nz) < 0 ? -1 : 1;
      return { dx: nx * side * dist, dz: nz * side * dist };
    }
    const b = objectBounds(o);
    const w = b.x1 - b.x0, d = b.z1 - b.z0;
    const rx = (p.x - o.x) / Math.max(0.01, w / 2), rz = (p.z - o.z) / Math.max(0.01, d / 2);
    if (Math.abs(rx) >= Math.abs(rz)) return { dx: Math.sign(rx || 1) * (w + dist), dz: 0 };
    return { dx: 0, dz: Math.sign(rz || 1) * (d + dist) };
  }

  #cmdPoint(e, snap) {
    const g = this.#ground(e);
    if (!g) return null;
    return this.#clampXZ(snap(g.x, e), snap(g.z, e));
  }

  /** หมุนวัตถุรอบจุดฐาน b ด้วยมุม th (องศา, บวก = ทวนเข็มเมื่อมองจากด้านบน — เหมือน AutoCAD) */
  #rotated(o, b, th) {
    const r = th * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    const rp = (x, z) => [b.x + (x - b.x) * c + (z - b.z) * s, b.z - (x - b.x) * s + (z - b.z) * c];
    const q = { ...o };
    if (q.type === 'wall') { [q.x1, q.z1] = rp(o.x1, o.z1); [q.x2, q.z2] = rp(o.x2, o.z2); }
    else { [q.x, q.z] = rp(o.x, o.z); q.rot = norm360(o.rot + th); }
    return this.#tidy(q);
  }

  /** สะท้อนวัตถุกับเส้น a→b (Mirror) */
  #mirrored(o, a, b) {
    const L = Math.hypot(b.x - a.x, b.z - a.z) || 1, dx = (b.x - a.x) / L, dz = (b.z - a.z) / L;
    const rp = (x, z) => { const vx = x - a.x, vz = z - a.z, t = vx * dx + vz * dz; return [a.x + 2 * t * dx - vx, a.z + 2 * t * dz - vz]; };
    const rv = (x, z) => { const t = x * dx + z * dz; return [2 * t * dx - x, 2 * t * dz - z]; };
    const q = { ...o };
    if (q.type === 'wall') { [q.x1, q.z1] = rp(o.x1, o.z1); [q.x2, q.z2] = rp(o.x2, o.z2); return this.#tidy(q); }
    [q.x, q.z] = rp(o.x, o.z);
    const r = o.rot * Math.PI / 180;
    if (q.type === 'cdu') {
      // ทิศหน้าเครื่อง (sin r, cos r) สะท้อนแล้วปัดเป็นทีละ 90°
      const [fx, fz] = rv(Math.sin(r), Math.cos(r));
      q.rot = norm360(Math.round(Math.atan2(fx, fz) * 180 / Math.PI / 90) * 90);
    } else {
      const [ux, uz] = rv(Math.cos(r), -Math.sin(r));
      q.rot = norm360(Math.atan2(-uz, ux) * 180 / Math.PI);
    }
    return this.#tidy(q);
  }

  #tidy(q) {
    const r = v => Math.round(v * 1000) / 1000;
    for (const k of ['x', 'z', 'x1', 'z1', 'x2', 'z2']) if (q[k] != null) q[k] = r(q[k]);
    this.#keepInside(q);
    return q;
  }

  /** มุมจากจุดฐานไปเมาส์ (องศา, 0 = ตะวันออก +x, ทวนเข็มบนภาพ Top) ปัดตาม Ortho / CDU */
  #angleTo(o, b, p, lock) {
    let a = Math.atan2(-(p.z - b.z), p.x - b.x) * 180 / Math.PI;
    const step = o.type === 'cdu' || lock ? 90 : 1;
    a = Math.round(a / step) * step;
    return a > 180 ? a - 360 : a;
  }

  #snapAngle(o, a) { return o.type === 'cdu' ? Math.round(a / 90) * 90 : a; }

  #cmdHover(e, snap) {
    this.lastEvt = e;
    this.#clearPreview();
    const c = this.cmd, o = this.#cmdObj(), t = this.tool;
    const p = this.#cmdPoint(e, snap);
    if (!p) return;
    this.hover = { ...p, lock: this.#lock(e) };
    const typed = c.typed ? ` · ${c.typed} ↵` : '';
    const NAME = { move: 'Move', copy: 'Copy', offset: 'Offset', mirror: 'Mirror', rotate: 'Rotate' }[t];
    if (t === 'pull') { this.#pullHover(e, o, p); return; }
    if (!o) {
      this.#showDim(e, t === 'offset' ? tr(`Offset ${fmt(this.offsetDist)} m: คลิกเลือกวัตถุ · พิมพ์ระยะใหม่ + Enter${typed}`, `Offset ${fmt(this.offsetDist)} m: click an object · type a new distance + Enter${typed}`)
        : tr(`${NAME}: คลิกเลือกวัตถุ`, `${NAME}: click an object`));
      return;
    }
    if (t === 'offset') {
      const d = this.#offsetDelta(o, p, this.offsetDist);
      this.#ghost(this.#shifted(o, d.dx, d.dz));
      this.#showDim(e, tr(`Offset ${fmt(this.offsetDist)} m: คลิกฝั่งที่ต้องการ${typed}`, `Offset ${fmt(this.offsetDist)} m: click the side you want${typed}`));
      return;
    }
    if (!c.base) {
      this.#showDim(e, t === 'mirror' ? tr(`Mirror ${o.name}: คลิกจุดแรกของเส้นสะท้อน`, `Mirror ${o.name}: click the first point of the mirror line`)
        : tr(`${NAME} ${o.name}: คลิกจุดฐาน (base point)`, `${NAME} ${o.name}: click the base point`));
      return;
    }
    if (t === 'move' || t === 'copy') {
      const q = this.#lockTo(c.base, p, this.hover.lock);
      this.#ghost(this.#shifted(o, q.x - c.base.x, q.z - c.base.z));
      this.#previewLine(c.base, q);
      this.#showDim(e, c.typed ? tr(`ระยะ ${c.typed} m ↵`, `Distance ${c.typed} m ↵`) : tr(`${NAME} · จุดที่สอง · ${fmt(Math.hypot(q.x - c.base.x, q.z - c.base.z))} m · พิมพ์ระยะได้`, `${NAME} · second point · ${fmt(Math.hypot(q.x - c.base.x, q.z - c.base.z))} m · or type a distance`));
    } else if (t === 'mirror') {
      const q = this.#lockTo(c.base, p, this.hover.lock);
      this.#previewLine(c.base, q);
      if (Math.hypot(q.x - c.base.x, q.z - c.base.z) > 0.05) this.#ghost(this.#mirrored(o, c.base, q));
      this.#showDim(e, tr('Mirror: คลิกจุดที่สองของเส้นสะท้อน (F8 Ortho)', 'Mirror: click the second point of the mirror line (F8 Ortho)'));
    } else if (t === 'rotate') {
      const a = this.#angleTo(o, c.base, p, this.hover.lock);
      this.#previewLine(c.base, p);
      this.#ghost(this.#rotated(o, c.base, a));
      this.#showDim(e, c.typed ? tr(`มุม ${c.typed}° ↵`, `Angle ${c.typed}° ↵`) : tr(`Rotate ${fmt(a)}° · คลิก หรือพิมพ์มุม + Enter (ทวนเข็ม +)${o.type === 'cdu' ? ' · CDU ทีละ 90°' : ''}`, `Rotate ${fmt(a)}° · click, or type an angle + Enter (counter-clockwise +)${o.type === 'cdu' ? ' · CDUs in 90° steps' : ''}`));
    }
  }

  #cmdClick(e, snap) {
    const c = this.cmd, t = this.tool;
    const o = this.#cmdObj();
    if (t === 'pull') { this.#pullClick(e, snap, o); return; }
    if (!o) {
      const h = this.#hitObject(e);
      if (h) { c.id = h.id; c.base = null; this.cb.onSelect(h.id); this.#cmdHover(e, snap); }
      return;
    }
    const p = this.#cmdPoint(e, snap);
    if (!p) return;
    if (t === 'offset') {
      const d = this.#offsetDelta(o, p, this.offsetDist);
      c.id = null;   // แบบ AutoCAD: ทำต่อได้ — เลือกวัตถุถัดไป
      this.#clearPreview();
      this.cb.onOffset?.(o.id, d.dx, d.dz);
      return;
    }
    if (!c.base) { c.base = p; this.#cmdHover(e, snap); return; }
    const lock = this.#lock(e);
    if (t === 'move') {
      const q = this.#lockTo(c.base, p, lock);
      this.#commitMove(o, q.x - c.base.x, q.z - c.base.z);
    } else if (t === 'copy') {
      const q = this.#lockTo(c.base, p, lock);
      this.#commitCopy(o, q.x - c.base.x, q.z - c.base.z);
    } else if (t === 'mirror') {
      const q = this.#lockTo(c.base, p, lock);
      if (Math.hypot(q.x - c.base.x, q.z - c.base.z) < 0.05) return;
      this.#finish(o.id, this.#mirrored(o, c.base, q), true);
    } else if (t === 'rotate') {
      this.#finish(o.id, this.#rotated(o, c.base, this.#angleTo(o, c.base, p, lock)), false);
    }
  }

  /* ── Pull: ยืด/หดผนัง · louver · อาคาร · พื้น-หลังคา โดยด้านตรงข้ามอยู่กับที่ ── */

  /**
   * จุดจับที่ใกล้จุด p ที่สุด: ปลายผนัง หรือด้านใดด้านหนึ่งของอาคาร/พื้น
   * คืน { pt: กึ่งกลางของปลาย/ด้าน, (ax, az): ทิศชี้ออกจากวัตถุ, span: ครึ่งความกว้างของเส้นไฮไลต์ }
   */
  #pullGrip(o, p) {
    if (o.type === 'wall') {
      const len = Math.hypot(o.x2 - o.x1, o.z2 - o.z1) || 1, ux = (o.x2 - o.x1) / len, uz = (o.z2 - o.z1) / len;
      const end = Math.hypot(p.x - o.x1, p.z - o.z1) < Math.hypot(p.x - o.x2, p.z - o.z2) ? 1 : 2;
      return end === 1 ? { end, pt: { x: o.x1, z: o.z1 }, ax: -ux, az: -uz, span: 0.5 }
        : { end, pt: { x: o.x2, z: o.z2 }, ax: ux, az: uz, span: 0.5 };
    }
    // แกนท้องถิ่นของสี่เหลี่ยม: กว้าง (w) ตาม (cos r, −sin r) · ลึก (d) ตาม (sin r, cos r) — ตรงกับ insideRect
    const r = o.rot * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r);
    const dx = p.x - o.x, dz = p.z - o.z, lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
    const onW = Math.abs(lx) / (o.w / 2) >= Math.abs(lz) / (o.d / 2);
    const sg = Math.sign(onW ? lx : lz) || 1;
    const ax = (onW ? cs : sn) * sg, az = (onW ? -sn : cs) * sg, half = (onW ? o.w : o.d) / 2;
    return { dim: onW ? 'w' : 'd', pt: { x: o.x + ax * half, z: o.z + az * half }, ax, az, span: (onW ? o.d : o.w) / 2 };
  }

  /** วัตถุหลังดึงจุดจับ g ออกไป delta เมตร (ลบ = หด) — ความยาวขั้นต่ำ ผนัง 0.1 ม. อาคาร/พื้น 0.3 ม. */
  #pulled(o, g, delta) {
    const q = { ...o };
    if (o.type === 'wall') {
      const d = Math.max(0.1 - Math.hypot(o.x2 - o.x1, o.z2 - o.z1), delta);
      q['x' + g.end] = o['x' + g.end] + g.ax * d;
      q['z' + g.end] = o['z' + g.end] + g.az * d;
    } else {
      const d = Math.max(0.3 - o[g.dim], delta);
      q[g.dim] = Math.round((o[g.dim] + d) * 1000) / 1000;
      q.x = o.x + g.ax * d / 2;
      q.z = o.z + g.az * d / 2;
    }
    return this.#tidy(q);
  }

  #pullSize(o, g) { return o.type === 'wall' ? Math.hypot(o.x2 - o.x1, o.z2 - o.z1) : o[g.dim]; }

  #pullEdge(g) {
    this.#previewLine({ x: g.pt.x - g.az * g.span, z: g.pt.z + g.ax * g.span }, { x: g.pt.x + g.az * g.span, z: g.pt.z - g.ax * g.span });
  }

  #pullHover(e, o, p) {
    const c = this.cmd;
    if (o?.type === 'cdu') { c.id = null; o = null; }
    if (!o) { this.#showDim(e, tr('Pull: คลิกเลือกผนัง / louver / อาคาร / พื้น (ใช้กับ CDU ไม่ได้)', 'Pull: click a wall / louver / building / slab (not for CDUs)')); return; }
    if (!c.grip) {
      this.#pullEdge(this.#pullGrip(o, p));
      this.#showDim(e, tr(`Pull ${o.name}: คลิก${o.type === 'wall' ? 'ปลาย' : 'ด้าน'}ที่จะยืดหด (เส้นประ)`, `Pull ${o.name}: click the ${o.type === 'wall' ? 'end' : 'side'} to stretch (dashed line)`));
      return;
    }
    const g = c.grip;
    c.delta = (p.x - g.pt.x) * g.ax + (p.z - g.pt.z) * g.az;
    const q = this.#pulled(o, g, c.delta);
    this.#ghost(q);
    this.#previewLine(g.pt, { x: g.pt.x + g.ax * c.delta, z: g.pt.z + g.az * c.delta });
    const size = this.#pullSize(q, g), d = size - this.#pullSize(o, g);
    this.#showDim(e, c.typed ? tr(`ระยะ ${c.typed} m ↵`, `Distance ${c.typed} m ↵`)
      : tr(`Pull ${d >= 0 ? '+' : ''}${fmt(d)} m → ${fmt(size)} m · คลิก หรือพิมพ์ระยะ + Enter`, `Pull ${d >= 0 ? '+' : ''}${fmt(d)} m → ${fmt(size)} m · click, or type a distance + Enter`));
  }

  #pullClick(e, snap, o) {
    const c = this.cmd;
    if (!o || o.type === 'cdu') {
      const h = this.#hitObject(e);
      if (h && h.type !== 'cdu') { c.id = h.id; c.grip = null; c.base = null; this.cb.onSelect(h.id); }
      this.#cmdHover(e, snap);
      return;
    }
    const p = this.#cmdPoint(e, snap);
    if (!p) return;
    if (!c.grip) { c.grip = this.#pullGrip(o, p); c.base = c.grip.pt; this.#cmdHover(e, snap); return; }
    const delta = (p.x - c.grip.pt.x) * c.grip.ax + (p.z - c.grip.pt.z) * c.grip.az;
    if (Math.abs(delta) < 1e-6) return;
    this.#finish(o.id, this.#pulled(o, c.grip, delta), false);
  }

  /** จบคำสั่ง: copy = สร้างวัตถุใหม่จาก q, ไม่ใช่ = แทนที่วัตถุเดิม */
  #finish(id, q, copy) {
    this.cmd = null;
    this.#clearPreview();
    this.cb.onTransform?.(id, q, copy);
    this.cb.onToolDone?.();
  }

  /** Copy แบบ AutoCAD: วางสำเนาได้หลายครั้งจากจุดฐานเดิมจนกด Esc */
  #commitCopy(o, dx, dz) {
    if (Math.hypot(dx, dz) < 1e-6) return;
    this.#clearPreview();
    this.cb.onTransform?.(o.id, this.#shifted(o, dx, dz), true, true);
  }

  #commitMove(o, dx, dz) {
    this.cmd = null;
    this.#clearPreview();
    if (Math.hypot(dx, dz) > 1e-6) this.cb.onMoveCommit?.(o.id, dx, dz);
    this.cb.onToolDone?.();
  }

  /** พิมพ์ค่าระหว่างคำสั่ง: Move/Copy = ระยะตามทิศเมาส์ · Offset = ระยะ · Rotate = มุม (องศา, ลบ = ตามเข็ม) */
  #cmdType(key) {
    const c = this.cmd, o = this.#cmdObj(), t = this.tool;
    const active = t === 'offset' || (o && c.base && t !== 'mirror');
    if (!active) return false;
    if (/^[0-9.]$/.test(key) || (key === '-' && (t === 'rotate' || t === 'pull') && !c.typed)) c.typed += key;
    else if (key === 'Backspace' && c.typed) c.typed = c.typed.slice(0, -1);
    else if (key === 'Enter' && c.typed) {
      const L = parseFloat(c.typed);
      c.typed = '';
      if (!Number.isFinite(L)) return true;
      if (t === 'offset') { if (L > 0) this.offsetDist = L; }
      else if (t === 'rotate') { this.#finish(o.id, this.#rotated(o, c.base, this.#snapAngle(o, L)), false); return true; }
      else if (t === 'pull') {
        // ค่าบวก = ไปทางที่เมาส์ชี้ (ยืดเมื่อเมาส์อยู่ด้านนอก หดเมื่ออยู่ด้านใน) · ค่าลบ = หดเสมอ
        const d = L < 0 ? L : L * ((c.delta ?? 1) < 0 ? -1 : 1);
        if (c.grip && Math.abs(d) > 1e-6) this.#finish(o.id, this.#pulled(o, c.grip, d), false);
        return true;
      }
      else if (L > 0 && this.hover) {
        const q = this.#lockTo(c.base, this.hover, this.hover.lock);
        const ux = q.x - c.base.x, uz = q.z - c.base.z, n = Math.hypot(ux, uz);
        if (n > 1e-6) {
          if (t === 'move') { this.#commitMove(o, ux / n * L, uz / n * L); return true; }
          this.#commitCopy(o, ux / n * L, uz / n * L);
        }
      }
    } else return false;
    if (this.lastEvt && this.cmd) this.#cmdHover(this.lastEvt, this.snapFn);
    return true;
  }

  #probe(e) {
    if (!this.results || !this.secGroup.visible) { this.cb.onProbe?.(null); return; }
    const hit = this.#pick(e).intersectObject(this.secMesh, false)[0];
    if (!hit) { this.cb.onProbe?.(null); return; }
    const p = hit.point, F = this.results.fields;
    if (this.results.mesh.type[this.cellAt(p.x, p.y, p.z)] === 1) { this.cb.onProbe?.({ p, solid: true }); return; }
    this.cb.onProbe?.({
      p, T: this.sample(F.T, p.x, p.y, p.z), C: this.sample(F.C, p.x, p.y, p.z),
      V: Math.hypot(this.sample(F.u, p.x, p.y, p.z), this.sample(F.v, p.x, p.y, p.z), this.sample(F.w, p.x, p.y, p.z)),
      P: F.P ? this.sample(F.P, p.x, p.y, p.z) : null,
    });
  }

  /* ───────── วาดแต่ละเฟรม ───────── */

  #frame(dt) {
    this.controls.update();
    this.#updateStreaks(dt);
    if (this.display.playing) this.animT += dt;
    this.streamMat.uniforms.uTime.value = this.animT;
    this.streamMat.uniforms.uAnim.value = this.display.playing ? 1 : 0;
    // สร้าง streamline / เวกเตอร์ใหม่เมื่อผลหรือระนาบเปลี่ยน (เว้นช่วงระหว่างลากระนาบ)
    const now = performance.now();
    if (this.glyphDirty && now - this.glyphTime > 120) {
      this.glyphDirty = false;
      this.glyphTime = now;
      this.#updateGlyphs();
    }
    // ปุ่มระนาบหน้าตัดมีขนาดคงที่บนจอ
    const k = this.camera.isOrthographicCamera ? (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / 40
      : this.camera.position.distanceTo(this.secKnob.getWorldPosition(new THREE.Vector3())) / 45;
    this.secKnob.scale.setScalar(Math.max(0.4, k));
    this.renderer.render(this.scene3, this.camera);
    this.#placeLabels();
    this.#placePopup();
    this.#drawGizmo();
  }

  /* ───────── แกน X-Y-Z มุมขวาล่าง (คลิกปลายแกนเพื่อมองตามแกน) ───────── */

  #initGizmo() {
    const cv = this.gizmo = document.createElement('canvas');
    cv.className = 'axis-gizmo';
    cv.setAttribute('role', 'img');
    this.host.appendChild(cv);
    this.gzHover = null;
    this.gzKey = '';
    this.gzHits = [];
    const pick = (e) => {
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      let best = null, bd = 1e9;
      for (const h of this.gzHits) {
        const d = Math.hypot(h.x - x, h.y - y);
        if (d <= h.r + 3 && d < bd) { bd = d; best = h; }
      }
      return best;
    };
    cv.addEventListener('pointermove', (e) => {
      const h = pick(e);
      const id = h?.id ?? null;
      if (id !== this.gzHover) { this.gzHover = id; this.gzKey = ''; }
      cv.style.cursor = h ? 'pointer' : 'default';
      cv.title = h ? (h.id === '3d' ? tr('กลับมุมมอง 3D', 'Back to the 3D view') : tr(`มองจากด้าน ${h.label}`, `View from ${h.label}`)) : tr('คลิกปลายแกนเพื่อมองตามแกน', 'Click an axis end to look along it');
    });
    // ไม่ให้คลิกบนแกนทะลุไปเลือก/วางวัตถุ หรือเริ่มหมุนภาพ
    for (const ev of ['pointerdown', 'pointerup', 'dblclick', 'wheel', 'contextmenu']) cv.addEventListener(ev, (e) => e.stopPropagation(), { passive: ev !== 'contextmenu' });
    cv.addEventListener('pointerleave', () => { this.gzHover = null; this.gzKey = ''; });
    cv.addEventListener('click', (e) => {
      const h = pick(e);
      if (!h) return;
      if (this.cb.onAxisView) this.cb.onAxisView(h.id);
      else this.setView(h.id);
    });
  }

  #drawGizmo() {
    const cv = this.gizmo;
    if (!cv || !cv.offsetParent) return;
    const S = cv.clientWidth || 96, dpr = Math.min(2, window.devicePixelRatio || 1);
    const q = this.camera.quaternion;
    const key = [q.x, q.y, q.z, q.w].map(v => v.toFixed(4)).join() + this.light + this.view + this.gzHover + S + dpr + tr('t', 'e');
    if (key === this.gzKey) return;
    this.gzKey = key;
    if (cv.width !== Math.round(S * dpr)) { cv.width = cv.height = Math.round(S * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, S, S);
    const c = S / 2, L = S * 0.34, rPos = S * 0.095, rNeg = S * 0.088;
    const inv = q.clone().invert();
    const light = this.light;
    const COL = { x: light ? '#d8343d' : '#ff5a5f', y: light ? '#1f9a3c' : '#4cd964', z: light ? '#2a62d4' : '#4f8dff' };
    const active = this.view === 'top' ? 'py' : this.view;
    const items = [];
    for (const [ax, vec] of [['x', [1, 0, 0]], ['y', [0, 1, 0]], ['z', [0, 0, 1]]]) {
      for (const sgn of [1, -1]) {
        const v = new THREE.Vector3(vec[0] * sgn, vec[1] * sgn, vec[2] * sgn).applyQuaternion(inv);
        const id = (sgn > 0 ? 'p' : 'n') + ax;
        items.push({ id, ax, sgn, x: c + v.x * L, y: c - v.y * L, z: v.z, r: sgn > 0 ? rPos : rNeg,
          label: (sgn > 0 ? '+' : '−') + ax.toUpperCase() });
      }
    }
    // วาดจากด้านหลังไปหน้า
    items.sort((a, b) => a.z - b.z);
    g.lineCap = 'round';
    for (const it of items) {
      if (it.sgn < 0) continue;
      g.strokeStyle = COL[it.ax]; g.lineWidth = 2.2; g.globalAlpha = it.z < -0.2 ? 0.55 : 1;
      g.beginPath(); g.moveTo(c, c); g.lineTo(it.x, it.y); g.stroke();
    }
    g.globalAlpha = 1;
    // จุดกลาง = กลับมุมมอง 3D
    const hubOn = this.gzHover === '3d';
    g.fillStyle = hubOn ? (light ? '#0b84c4' : '#4fc3f7') : (light ? 'rgba(23,36,46,.55)' : 'rgba(219,230,237,.6)');
    g.beginPath(); g.arc(c, c, S * 0.045, 0, Math.PI * 2); g.fill();
    this.gzHits = [{ id: '3d', x: c, y: c, r: S * 0.06 }];
    const font = Math.round(S * 0.105);
    for (const it of items) {
      const hov = this.gzHover === it.id, on = active === it.id, col = COL[it.ax];
      const r = it.r * (hov ? 1.18 : 1);
      g.globalAlpha = it.z < -0.2 && !hov ? 0.7 : 1;
      g.beginPath(); g.arc(it.x, it.y, r, 0, Math.PI * 2);
      if (it.sgn > 0) {
        g.fillStyle = col; g.fill();
        if (on || hov) { g.lineWidth = 2; g.strokeStyle = light ? '#17242e' : '#ffffff'; g.stroke(); }
        g.fillStyle = '#ffffff';
        g.font = `700 ${font}px "IBM Plex Sans", system-ui, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(it.ax.toUpperCase(), it.x, it.y + 0.5);
      } else {
        g.fillStyle = hov || on ? col : (light ? 'rgba(255,255,255,.85)' : 'rgba(10,17,23,.85)'); g.fill();
        g.lineWidth = on ? 2.4 : 1.6; g.strokeStyle = col; g.stroke();
        g.fillStyle = hov || on ? '#ffffff' : col;
        g.font = `700 ${Math.round(font * 0.72)}px "IBM Plex Sans", system-ui, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('−' + it.ax.toUpperCase(), it.x, it.y + 0.5);
      }
      this.gzHits.push({ id: it.id, label: it.label, x: it.x, y: it.y, r: it.r * 1.15, z: it.z });
    }
    g.globalAlpha = 1;
    // ปุ่มที่อยู่ด้านหน้ามาก่อนเมื่อทับกัน
    this.gzHits.sort((a, b) => (b.z ?? 2) - (a.z ?? 2));
  }

  #placeLabels() {
    if (!this.display.labels) return;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const v = new THREE.Vector3();
    for (const g of this.meshes.values()) {
      const el = g.userData.label;
      if (!el) continue;
      v.copy(g.userData.anchor).project(this.camera);
      if (v.z > 1 || v.x < -1.2 || v.x > 1.2 || v.y < -1.2 || v.y > 1.2) { el.style.display = 'none'; continue; }
      el.style.display = '';
      el.style.transform = `translate(-50%,-100%) translate(${(v.x * 0.5 + 0.5) * w}px,${(-v.y * 0.5 + 0.5) * h}px)`;
      el.classList.toggle('sel', g.userData.objId === this.selectedId);
    }
  }

  /** ภาพหน้าจอ (PNG data URL) สำหรับรายงาน */
  snapshot() {
    this.renderer.render(this.scene3, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }
}

/* ───────── เครื่องมือช่วย ───────── */

/** มุมมองตามแกน: ทิศจากเป้าหมายไปหากล้อง (เช่น 'px' = มองจากด้าน +X เข้าหา −X) */
/** มุมมอง 3D จากทิศ: [dx, dz] ทิศจากกลางลานไปหากล้อง (−Z = เหนือ, +X = ตะวันออก) */
export const COMPASS_VIEWS = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };

export const AXIS_VIEWS = {
  px: [1, 0, 0], nx: [-1, 0, 0], py: [0, 1, 0], ny: [0, -1, 0], pz: [0, 0, 1], nz: [0, 0, -1],
};

function clampI(v, a, b) { return v < a ? a : v > b ? b : v; }
function fmt(v) { return (Math.round(v * 100) / 100).toString(); }
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/** ช่วงสเกลความดัน: จากเปอร์เซ็นไทล์ 1 และ 99.5 ของเซลล์อากาศ (ตัดค่าโดดใกล้พัดลม) */
function pressureRange(M, P) {
  const step = Math.max(1, Math.floor(M.N / 60000)), vals = [];
  for (let c = 0; c < M.N; c += step) if (M.type[c] === 0) vals.push(P[c]);
  if (!vals.length) return [-1, 1];
  vals.sort((a, b) => a - b);
  // สเกลสมมาตรรอบ 0 Pa: สีกลางแถบ = ความดันบรรยากาศ
  const m = Math.max(0.01, -vals[Math.floor(vals.length * 0.01)], vals[Math.floor(vals.length * 0.995)]);
  return [-m, m];
}

/** รวม BufferGeometry แบบมี index สองชิ้น (position + normal) */
function mergeGeo(a, b) {
  const pa = a.attributes.position, pb = b.attributes.position;
  const pos = new Float32Array((pa.count + pb.count) * 3);
  pos.set(pa.array); pos.set(pb.array, pa.count * 3);
  const nor = new Float32Array(pos.length);
  nor.set(a.attributes.normal.array); nor.set(b.attributes.normal.array, pa.count * 3);
  const idx = [...a.index.array, ...Array.from(b.index.array, i => i + pa.count)];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(idx);
  a.dispose(); b.dispose();
  return g;
}

function disposeGroup(g) {
  g.traverse(o => {
    o.geometry?.dispose?.();
    const m = o.material;
    if (Array.isArray(m)) m.forEach(x => x.dispose()); else m?.dispose?.();
  });
}

function arrowShape(s) {
  const sh = new THREE.Shape();
  sh.moveTo(0, s * 0.6); sh.lineTo(s * 0.45, 0); sh.lineTo(s * 0.16, 0); sh.lineTo(s * 0.16, -s * 0.6);
  sh.lineTo(-s * 0.16, -s * 0.6); sh.lineTo(-s * 0.16, 0); sh.lineTo(-s * 0.45, 0); sh.closePath();
  const g = new THREE.ShapeGeometry(sh);
  g.rotateZ(Math.PI);   // ปลายลูกศรชี้ไปทาง +z เมื่อวางราบ (rotation.x = −π/2)
  return g;
}

function textSprite(text, x, y, z, size = 0.36, color = '#b7c7d4') {
  const cv = document.createElement('canvas');
  const fs = 48;
  const ctx = cv.getContext('2d');
  ctx.font = `600 ${fs}px "IBM Plex Sans Thai", "Noto Sans Thai", sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + 8;
  cv.width = w; cv.height = fs + 12;
  ctx.font = `600 ${fs}px "IBM Plex Sans Thai", "Noto Sans Thai", sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, cv.height / 2);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size * w / cv.height, size), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, y, z);
  m.raycast = () => {};
  return m;
}

function makeTextures() {
  const mk = (w, h, draw) => {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    draw(cv.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
  };
  // ด้านคอยล์: ครีบแนวตั้งถี่ ๆ ใต้แผงด้านบน
  const coil = mk(256, 256, (x, w, h) => {
    x.fillStyle = '#e6e9ec'; x.fillRect(0, 0, w, h);
    x.fillStyle = '#9ea7af'; x.fillRect(10, 22, w - 20, h - 40);
    x.strokeStyle = 'rgba(60,68,76,0.55)'; x.lineWidth = 1;
    for (let i = 12; i < w - 10; i += 4) { x.beginPath(); x.moveTo(i, 22); x.lineTo(i, h - 18); x.stroke(); }
    x.strokeStyle = 'rgba(40,46,52,0.5)'; x.lineWidth = 2;
    for (let j = 60; j < h - 20; j += 58) { x.beginPath(); x.moveTo(10, j); x.lineTo(w - 10, j); x.stroke(); }
  });
  // ด้านหน้า: แผงบริการ
  const front = mk(256, 256, (x, w, h) => {
    x.fillStyle = '#eceff1'; x.fillRect(0, 0, w, h);
    x.strokeStyle = 'rgba(90,100,110,0.55)'; x.lineWidth = 2;
    x.strokeRect(8, 8, w - 16, h * 0.55); x.strokeRect(8, h * 0.6, w - 16, h * 0.36);
    x.fillStyle = 'rgba(90,100,110,0.35)';
    for (let j = h * 0.66; j < h * 0.93; j += 8) x.fillRect(20, j, w - 40, 3);
    x.fillStyle = '#3d8fd1'; x.fillRect(16, 16, 40, 8);
  });
  // louver: ใบเกล็ดแนวนอน ช่องว่างโปร่ง
  const louver = mk(128, 128, (x, w, h) => {
    x.clearRect(0, 0, w, h);
    for (let j = 0; j < h; j += 16) {
      const g = x.createLinearGradient(0, j, 0, j + 10);
      g.addColorStop(0, '#c3cad1'); g.addColorStop(1, '#79848f');
      x.fillStyle = g; x.fillRect(0, j, w, 10);
    }
  });
  return { coil, front, louver };
}

/**
 * Surface nets — สร้างผิวที่ค่า field = iso จากกริดค่ากลางเซลล์
 * เซลล์ทึบถือว่าต่ำกว่า iso เพื่อให้ผิวปิดรอบตัวเครื่อง
 */
function surfaceNets(M, field, iso) {
  const { nx, ny, nz, sy, sz, type } = M;
  // พิกัดกึ่งกลางเซลล์ของแต่ละแกน (เซลล์กว้างไม่เท่ากันได้)
  const cen = f => { const c = new Float64Array(f.length + 1); for (let i = 1; i < f.length; i++) c[i] = 0.5 * (f[i - 1] + f[i]); return c; };
  const xc = cen(M.xf), yc = cen(M.yf), zc = cen(M.zf);
  const val = c => (type[c] === 1 ? iso - 1 : field[c]) - iso;
  const vid = new Int32Array(M.N).fill(-1);
  const verts = [];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const cornerOff = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const vals = new Float32Array(8);
  // จุดยอดหนึ่งจุดต่อ "ลูกบาศก์" ระหว่างจุดกึ่งกลางเซลล์ (i..i+1, j..j+1, k..k+1)
  for (let k = 1; k < nz; k++)
    for (let j = 1; j < ny; j++)
      for (let i = 1; i < nx; i++) {
        const c = i + j * sy + k * sz;
        let pos = 0, neg = 0;
        for (let q = 0; q < 8; q++) {
          const o = cornerOff[q];
          const v = val(c + o[0] + o[1] * sy + o[2] * sz);
          vals[q] = v;
          if (v > 0) pos++; else neg++;
        }
        if (!pos || !neg) continue;
        let ax = 0, ay = 0, az = 0, n = 0;
        for (const [a, b] of edges) {
          const va = vals[a], vb = vals[b];
          if ((va > 0) === (vb > 0)) continue;
          const t = va / (va - vb);
          const A = cornerOff[a], B = cornerOff[b];
          ax += A[0] + t * (B[0] - A[0]); ay += A[1] + t * (B[1] - A[1]); az += A[2] + t * (B[2] - A[2]);
          n++;
        }
        vid[c] = verts.length / 3;
        verts.push(xc[i] + ax / n * (xc[i + 1] - xc[i]), yc[j] + ay / n * (yc[j + 1] - yc[j]), zc[k] + az / n * (zc[k + 1] - zc[k]));
      }
  // หน้าสี่เหลี่ยมต่อขอบกริดที่ค่าเปลี่ยนเครื่องหมาย
  const idx = [];
  const quad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
  };
  for (let k = 1; k <= nz; k++)
    for (let j = 1; j <= ny; j++)
      for (let i = 1; i <= nx; i++) {
        const c = i + j * sy + k * sz;
        const v0 = val(c) > 0;
        if (i < nx && j > 1 && k > 1 && v0 !== (val(c + 1) > 0))
          quad(vid[c - sy - sz], vid[c - sz], vid[c], vid[c - sy], v0);
        if (j < ny && i > 1 && k > 1 && v0 !== (val(c + sy) > 0))
          quad(vid[c - 1 - sz], vid[c - 1], vid[c], vid[c - sz], v0);
        if (k < nz && i > 1 && j > 1 && v0 !== (val(c + sz) > 0))
          quad(vid[c - 1 - sy], vid[c - sy], vid[c], vid[c - 1], v0);
      }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** แถบสีผลลัพธ์เป็น texture 1 มิติ — ใช้เปิดสีทีละพิกเซลจากค่า u (0–1) */
let RAMP = null;
function rampTexture() {
  if (RAMP) return RAMP;
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 1;
  const x = cv.getContext('2d'), img = x.createImageData(256, 1);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = rgb(i / 255);
    img.data.set([r, g, b, 255], i * 4);
  }
  x.putImageData(img, 0, 0);
  RAMP = new THREE.CanvasTexture(cv);
  RAMP.colorSpace = THREE.SRGBColorSpace;
  RAMP.wrapS = RAMP.wrapT = THREE.ClampToEdgeWrapping;
  return RAMP;
}
