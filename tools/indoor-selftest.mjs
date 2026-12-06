/*
 * indoor-selftest.mjs — ทดสอบตัวคำนวณโหมด Indoor ด้วยตัวอย่างสำเร็จรูป
 *   node tools/indoor-selftest.mjs [ลำดับตัวอย่าง 0..3] [ขนาดเซลล์ ม.] [เวลาขั้นที่ 1 s]
 * ตรวจ: มวลอากาศสมดุล (divergence), CO2 / PM2.5 ในโซนเทียบแบบผสมสมบูรณ์, สมดุลความร้อน
 */
import { PRESETS } from '../src/indoor/scene.js';
import { createIndoorEngine } from '../src/indoor/engine.js';

const which = +(process.argv[2] ?? 0), cell = +(process.argv[3] ?? 0.2), tFlow = +(process.argv[4] ?? 300);
const p = PRESETS[which].build();
p.sim.cell = cell; p.sim.tFlow = tFlow;
console.log(`${p.name} — room ${p.room.w}×${p.room.d}×${p.room.h} m, cell ${cell} m, tFlow ${tFlow} s, ${p.sim.steady ? 'steady' : `transient ${p.sim.tOcc} min`}`);

await new Promise((resolve, reject) => {
  const eng = createIndoorEngine((m) => {
    if (m.type === 'ready') console.log('grid', m.grid);
    else if (m.type === 'progress' && m.phase === 1) process.stdout.write(`\r  flow t=${m.time.toFixed(0)} s  steps=${m.steps}  dt=${m.dt.toFixed(3)}  div=${m.div.toExponential(1)}  Tzone=${m.hist?.T.toFixed(2)}  Vzone=${m.hist?.V.toFixed(3)}   `);
    else if (m.type === 'progress' && m.phase === 2) process.stdout.write(`\r  scalars ${m.steady ? `iter ${m.iter} change ${m.change.toExponential(1)}` : `t=${(m.sTime / 60).toFixed(0)} min`}                                  `);
    else if (m.type === 'error') reject(new Error(m.message + '\n' + m.stack));
    else if (m.type === 'done') {
      const r = m.report, z = r.zone;
      console.log(`\n  wall ${(r.wallMs / 1000).toFixed(1)} s · flow converged: ${r.flowConverged} at t = ${r.time.toFixed(0)} s (${r.steps} steps)`);
      console.log(`  zone T  mean ${z.T.mean.toFixed(2)}  min ${z.T.min.toFixed(2)}  max ${z.T.max.toFixed(2)} °C  in band ${(z.T.inBand * 100).toFixed(0)} %`);
      console.log(`  zone V  mean ${z.V.mean.toFixed(3)}  max ${z.V.max.toFixed(2)} m/s  > draft ${(z.V.over * 100).toFixed(0)} %`);
      console.log(`  zone CO2 mean ${z.C.mean.toFixed(0)}  max ${z.C.max.toFixed(0)} ppm  · well-mixed ${r.check.co2WM?.toFixed(0) ?? '-'}  (vent ${r.check.vent.toFixed(0)} m³/h, open in ${r.check.qOpenIn.toFixed(0)} m³/h)`);
      console.log(`  zone PM  mean ${z.P.mean.toFixed(1)}  max ${z.P.max.toFixed(1)} µg/m³ · well-mixed ${r.check.pmWM.toFixed(1)}`);
      console.log(`  heat: loads ${r.heat.loads.toFixed(0)} W · coil sensible ${r.heat.cool.toFixed(0)} W · OA load ${r.heat.oaLoad.toFixed(0)} W`);
      for (const u of r.units) console.log(`  ${u.name} ${u.kind} ${u.model}: Tret ${u.Tret.toFixed(2)} Tsup ${u.Tsup.toFixed(2)} cool ${(u.cool / 1000).toFixed(2)} kW (${(u.load * 100).toFixed(0)} %) vSup ${u.vSup.toFixed(2)} m/s  CO2 ret ${u.Cret.toFixed(0)}  PM ret ${u.Pret.toFixed(1)} sup ${u.Psup.toFixed(1)}`);
      const nan = [...m.fields.T, ...m.fields.V].some(x => Number.isFinite(x) === false && !Number.isNaN(x));
      if (!Number.isFinite(z.T.mean) || !Number.isFinite(z.C.mean) || nan) reject(new Error('non-finite result'));
      resolve();
    }
  });
  eng.handle({ cmd: 'run', project: p });
});
