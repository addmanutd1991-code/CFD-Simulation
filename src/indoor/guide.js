/* guide.js — คู่มือโหมด Indoor (สองภาษา) */
import { L } from '../i18n.js';

export function guideHTML() {
  return L(`
<h2>Indoor Air CFD — จำลองอากาศภายในห้อง</h2>
<p>โหมด Indoor แยกจากโหมด Outdoor (CDU Airflow CFD) ทั้งหมด: แบบจำลอง ไฟล์โปรเจกต์ (<code>.indoor.json</code>) ที่เก็บในเบราว์เซอร์ และตัวคำนวณเป็นของตัวเอง
ผลที่ได้ 4 ตัวแปร: <b>ความเร็วลม</b> · <b>อุณหภูมิอากาศ</b> · <b>PM2.5</b> · <b>CO2</b></p>

<h3>ขั้นตอนใช้งาน</h3>
<ol>
<li>แท็บ <b>ห้อง & ภายนอก</b>: ขนาดห้อง ภาระความร้อนผ่านผนัง/ไฟ อากาศภายนอก (อุณหภูมิ CO2 PM2.5) ค่าเริ่มต้นในห้อง และเกณฑ์ประเมิน</li>
<li>แถบซ้าย: เพิ่มเครื่องปรับอากาศ (W / C / C1 / S / D) คน แหล่งความร้อน/มลพิษ เฟอร์นิเจอร์ และช่องเปิด แล้วลากวางบนแปลน</li>
<li>คลิกวัตถุเพื่อแก้ค่าในแท็บ <b>คุณสมบัติ</b> (รุ่น มุมลม setpoint ฟิลเตอร์ Fresh air …)</li>
<li>กด <b>คำนวณ</b> — ขั้นที่ 1 ลม + อุณหภูมิ, ขั้นที่ 2 CO2 + PM2.5 (ปกติ 1–3 นาที)</li>
<li>หน้า <b>ผลลัพธ์</b>: เลือกตัวแปรและระนาบตัด (แนวนอน/แนวตั้ง) ดูทั้ง 2D และ 3D เลื่อนเมาส์อ่านค่า ส่งออกสรุปเป็น CSV</li>
</ol>

<h3>ประเภทเครื่อง</h3>
<table>
<tr><th>ประเภท · รุ่น Daikin</th><th>ลมจ่าย · มุมลมเย็น (ต่ำกว่าแนวนอน)</th><th>ลมกลับ</th></tr>
<tr><td>W — ติดผนัง · FXAQ-BVM 2.2–11.2 kW</td><td>ใต้/หน้าเครื่อง · 15°–50° (ตามเอกสาร) ค่าเริ่มต้น 30° · ซ้าย-ขวา ±33°</td><td>ด้านบนเครื่อง</td></tr>
<tr><td>C — ฝังฝ้าลมออกรอบทิศ · FXFQ-AVM 2.8–16 kW</td><td>ช่องลม 4 ด้านของหน้ากาก 950×950 · 0°–60° (ค่าอ้างอิง) ค่าเริ่มต้น 30°</td><td>หน้ากากกลางเครื่อง</td></tr>
<tr><td>C1 — ฝังฝ้าลมออกทางเดียว · FXEQ-AV36 2.2–7.1 kW</td><td>ช่องเดียวด้านหน้าของหน้ากาก · 20°–70° (ตามเอกสาร) ค่าเริ่มต้น 40° · ซ้าย-ขวา ±45°</td><td>ครึ่งหลังของหน้ากาก</td></tr>
<tr><td>S — แขวนใต้ฝ้า · FXHQ-AVMS 14.1–15.5 kW</td><td>หน้าเครื่อง · 0°–60° (ค่าอ้างอิง) ค่าเริ่มต้น 15°</td><td>ใต้เครื่องด้านหลัง</td></tr>
<tr><td>D — ต่อท่อลม · FXVQ-N 14–56 kW (ตั้งพื้น)</td><td>หัวจ่ายบนฝ้า (วางได้หลายหัว กระจายลม 4 ทิศ) มุมตามหัวจ่าย</td><td>หน้ากากลมกลับบนฝ้า · เติม Fresh air ได้</td></tr>
<tr><td>SkyAir C — FCF/FCFS-CV2S 4.1–14.1 kW</td><td>หน้ากาก 950×950 รอบทิศ · 0°–60° (ค่าอ้างอิง) · ฝ้า ≤ 2.7/3.5 ม. (รุ่น 30–48 ≤ 3.2/4.2 ม.)</td><td>หน้ากากกลางเครื่อง</td></tr>
<tr><td>SkyAir S — FHA/FHAS-BV2S 3.8–14.1 kW</td><td>หน้าเครื่อง · 0°–60° (ค่าอ้างอิง) · ติดตั้ง 2.5–4.3 ม.</td><td>ใต้เครื่องด้านหลัง</td></tr>
<tr><td>SkyAir D — FDF · FBA · FDBF · FDLF · FBFC 3.8–14.1 kW</td><td>หัวจ่ายบนฝ้า · อัตราลมที่ ESP มาตรฐาน (15–50 Pa, ปรับได้ถึง 150 Pa)</td><td>หน้ากากลมกลับบนฝ้า</td></tr>
<tr><td>Split W — FTKC-Z · FTKQ-Y · FTKF-Y 2.7–7.1 kW</td><td>ใต้หน้าเครื่อง · 5°–40° (รุ่น 24 FTKC/FTKF บานคู่ 15°–50°) ค่าเริ่มต้น 25° · ซ้าย-ขวา ±45°</td><td>ด้านบน (เว้นใต้ฝ้า ≥ 30 มม.)</td></tr>
<tr><td>Split W — FTKM-Y 2.7–7.1 kW (บานคู่)</td><td>ใต้หน้าเครื่อง · ≈ 0°–45° (เอกสาร 40°→85° ตามแนวอ้างอิง Daikin) · ซ้าย-ขวา ±35°</td><td>ด้านบน (เว้นใต้ฝ้า ≥ 30 มม.)</td></tr>
</table>
<p>คลังรุ่นเป็น <b>รุ่นจริง Daikin VRV</b> จาก Engineering Data: ขนาดตัวเครื่อง/หน้ากาก อัตราลมทุกระดับพัดลม ความเย็นรวมและสัมผัส (SHR) ตารางความเย็นตามอุณหภูมิลมเข้า
ระดับเสียง น้ำหนัก แรงดันสถิตภายนอก ช่วงมุมลมจ่าย และเงื่อนไขความสูงฝ้า — ดูในแท็บ <b>คุณสมบัติ → ข้อมูลรุ่น</b> และแก้อัตราลม/kW/SHR รายเครื่องได้
ช่องลมจ่ายเป็นขนาดประมาณจากแบบ Dimensions (ใช้หาความเร็วหน้าเครื่อง) · มุมของ FXFQ/FXHQ ไม่มีในเอกสาร ใช้ค่าอ้างอิงทั่วไป ควรตรวจกับ Daikin
· รุ่นทั่วไป (Generic) ยังเลือกได้เพื่อเปิดโปรเจกต์เก่า</p>
<p><b>SkyAir (EDTH281713D, EDTH281931)</b>: ขนาดตัวเครื่อง อัตราลม/เสียงทุกระดับพัดลม ตาราง Capacity (TC/SHC ที่ลมเข้า 22–32 °CDB ภายนอก 35 °C) Bypass factor ESP และความสูงฝ้า
· <b>Split type ติดผนัง (EDTTH042506, 042337, 042410, 042403)</b>: ตาราง Capacity TC/SHC/กำลังไฟฟ้า ครบตามลมเข้า 20–32 °CDB และภายนอก 20–40 °CDB — ความเย็นที่ใช้จำลองคิดตามอุณหภูมิภายนอกของโปรเจกต์ (แท็บ ห้อง & ภายนอก)
· ความชื้นที่ดึงออก (L/h) มอเตอร์พัดลม ระยะว่างใต้ฝ้า/ข้างเครื่อง (ตรวจและเตือน) และช่วงใช้งาน 19.4–46 °CDB
· ความเย็นสัมผัสที่ใช้จำลอง = SHC จากตารางที่อุณหภูมิ setpoint (ระดับพัดลมต่ำลด SHC ตาม √(อัตราลม/H) โดยประมาณ) เว้นแต่แก้ kW/SHR เอง
· <b>Sizing</b> (แท็บ ห้อง & ภายนอก และคุณสมบัติเครื่อง): ภาระสัมผัสโดยประมาณ (ผนัง ไฟ คน แหล่งความร้อน อากาศภายนอก) เทียบกับความเย็นที่ติดตั้ง พร้อมแนะนำขนาดรุ่นในซีรีส์ (เผื่อ 10 %)</p>

<h3>แหล่งต่าง ๆ</h3>
<ul>
<li><b>คน</b>: ความร้อนสัมผัสและ CO2 ตามกิจกรรม (ASHRAE) — ความร้อนรอบตัว CO2 รอบศีรษะ</li>
<li><b>แหล่งความร้อน/มลพิษ</b>: กำหนด W, PM2.5 (mg/h), CO2 (L/h) เช่น คอมพิวเตอร์ เครื่องพิมพ์ เตา</li>
<li><b>ช่องเปิด</b>: ช่องเปิด/ใต้ประตู (ความดันบรรยากาศ — อากาศภายนอกไหลเข้าออกตามความดันและแรงลอยตัว), พัดลมเติมอากาศพร้อมฟิลเตอร์, พัดลมดูดอากาศทิ้ง</li>
<li><b>ฟิลเตอร์ที่เครื่อง</b>: ลดค่า PM2.5 ของลมที่ผ่านคอยล์ตามประสิทธิภาพ (%)</li>
</ul>

<h3>วิธีคำนวณ</h3>
<p><b>ขั้นที่ 1</b> — Navier–Stokes แบบอัดตัวไม่ได้ + Boussinesq บนกริด staggered, ความเร็ว Semi-Lagrangian, ความหนืดปั่นป่วน Smagorinsky,
ความดันแก้ด้วย Conjugate Gradient (MIC(0)) ให้สมดุลมวลถูกต้องทั้งห้อง, อุณหภูมิ Finite volume แบบอนุรักษ์ เครื่องปรับอากาศคุมด้วยเทอร์โมสตัทที่ลมกลับ
(แถบสัดส่วน 1 K) จำกัดด้วยความเย็นสัมผัส = kW × SHR · คำนวณจนค่าเฉลี่ยในโซนผู้อยู่อาศัยนิ่ง แล้วเก็บสนามลมเฉลี่ยตามเวลา</p>
<p><b>ขั้นที่ 2</b> — CO2 และ PM2.5 บนสนามลมเฉลี่ย ด้วย Finite volume แบบ implicit (ก้าวเวลาเป็นนาทีได้) คำนวณสภาวะคงตัว หรือตามระยะเวลาใช้งานห้อง
พร้อมแก้สมดุลมวลรวมทุกรอบ — ผลตรวจกับสมการแบบผสมสมบูรณ์ (well-mixed) ในแท็บผลลัพธ์</p>

<h3>ข้อจำกัด</h3>
<ul>
<li>ไม่คำนวณความชื้น/ภาระความร้อนแฝง (ใช้ SHR แทน) และการแผ่รังสีระหว่างผิว</li>
<li>ผนังห้องเป็นอะเดียแบติก — ความร้อนผ่านผนังใส่เป็นภาระรวม (W) กระจายบนผิว</li>
<li>กริดหยาบ (10–25 ซม.) ไม่เห็นรายละเอียดเจ็ทใกล้หน้ากากลม ผลใกล้เครื่องเป็นค่าประมาณ ใช้เปรียบเทียบทางเลือกการวางเครื่องเป็นหลัก</li>
<li>CO2 / PM2.5 ถือว่าไม่มีผลต่อการไหล · PM2.5 ตกสะสมแบบอัตราคงที่ (1/h)</li>
</ul>
`, `
<h2>Indoor Air CFD — indoor air simulation</h2>
<p>The Indoor mode is fully separate from the Outdoor mode (CDU Airflow CFD): its own model, project files (<code>.indoor.json</code>), browser storage and solver.
It reports four variables: <b>air velocity</b> · <b>air temperature</b> · <b>PM2.5</b> · <b>CO2</b>.</p>

<h3>Workflow</h3>
<ol>
<li><b>Room & outdoor</b> tab: room size, envelope/lighting loads, outdoor air (temperature, CO2, PM2.5), initial indoor values and limits</li>
<li>Left toolbar: add indoor units (W / C / C1 / S / D), people, heat/pollutant sources, furniture and openings, then drag them on the plan</li>
<li>Click an object to edit it in <b>Properties</b> (model, discharge angle, setpoint, filter, fresh air …)</li>
<li>Press <b>Simulate</b> — stage 1 airflow + temperature, stage 2 CO2 + PM2.5 (usually 1–3 minutes)</li>
<li><b>Results</b>: choose the variable and cutting plane (horizontal/vertical) in 2D or 3D, hover to read values, export a CSV summary</li>
</ol>

<h3>Unit types</h3>
<table>
<tr><th>Type · Daikin model</th><th>Supply · cooling discharge angle (below horizontal)</th><th>Return</th></tr>
<tr><td>W — Wall · FXAQ-BVM 2.2–11.2 kW</td><td>Under/front of the unit · 15°–50° (data book), default 30° · left-right ±33°</td><td>Top of the unit</td></tr>
<tr><td>C — Round flow cassette · FXFQ-AVM 2.8–16 kW</td><td>Four slots around the 950×950 panel · 0°–60° (reference), default 30°</td><td>Centre grille</td></tr>
<tr><td>C1 — Single flow cassette · FXEQ-AV36 2.2–7.1 kW</td><td>One front slot · 20°–70° (data book), default 40° · left-right ±45°</td><td>Rear half of the panel</td></tr>
<tr><td>S — Ceiling suspended · FXHQ-AVMS 14.1–15.5 kW</td><td>Front of the unit · 0°–60° (reference), default 15°</td><td>Underside, rear half</td></tr>
<tr><td>D — Duct · FXVQ-N 14–56 kW (floor standing)</td><td>Ceiling diffusers (several, 4-way spread), angle per diffuser</td><td>Ceiling return grille · optional fresh air</td></tr>
<tr><td>SkyAir C — FCF/FCFS-CV2S 4.1–14.1 kW</td><td>950×950 round flow panel · 0°–60° (reference) · ceiling ≤ 2.7/3.5 m (types 30–48 ≤ 3.2/4.2 m)</td><td>Centre grille</td></tr>
<tr><td>SkyAir S — FHA/FHAS-BV2S 3.8–14.1 kW</td><td>Front of the unit · 0°–60° (reference) · installed 2.5–4.3 m</td><td>Underside, rear half</td></tr>
<tr><td>SkyAir D — FDF · FBA · FDBF · FDLF · FBFC 3.8–14.1 kW</td><td>Ceiling diffusers · airflow at rated ESP (15–50 Pa, adjustable up to 150 Pa)</td><td>Ceiling return grille</td></tr>
<tr><td>Split W — FTKC-Z · FTKQ-Y · FTKF-Y 2.7–7.1 kW</td><td>Under the front · 5°–40° (FTKC/FTKF 24 dual flaps 15°–50°), default 25° · left-right ±45°</td><td>Top (≥ 30 mm below the ceiling)</td></tr>
<tr><td>Split W — FTKM-Y 2.7–7.1 kW (dual flaps)</td><td>Under the front · ≈ 0°–45° (data book 40°→85° on Daikin datum) · left-right ±35°</td><td>Top (≥ 30 mm below the ceiling)</td></tr>
</table>
<p>The catalogue holds <b>real Daikin VRV models</b> from their Engineering Data: unit/panel size, airflow at every fan step, total and sensible capacity (SHR),
capacity vs. entering air temperature, sound level, mass, external static pressure, discharge-angle range and ceiling-height limits — see <b>Properties → Model data</b>;
airflow/kW/SHR can still be overridden per unit. Outlet sizes are approximations from the dimension drawings (used for the outlet velocity) · FXFQ/FXHQ blade angles are not in the
data books, so typical reference values are used — check with Daikin · Generic models remain selectable for older projects.</p>
<p><b>SkyAir (EDTH281713D, EDTH281931)</b>: unit size, airflow/sound at every fan step, capacity tables (TC/SHC at 22–32 °CDB entering, outdoor 35 °C), coil bypass factor, ESP and ceiling heights
· <b>Split wall type (EDTTH042506, 042337, 042410, 042403)</b>: full TC/SHC/power-input tables over entering air 20–32 °CDB and outdoor 20–40 °CDB — the simulation uses the project outdoor temperature
· moisture removal (L/h), fan motor, clearance below the ceiling / at the sides (checked) and operation limit 19.4–46 °CDB
· the sensible capacity used in the simulation is the table SHC at the setpoint (lower fan steps scale SHC by ≈ √(airflow/H)) unless kW/SHR are overridden
· <b>Sizing</b> (Room & outdoor tab and unit properties): estimated sensible load (envelope, lights, people, sources, outdoor air) vs. installed capacity, with a size suggestion within the series (+10 %).</p>

<h3>Sources</h3>
<ul>
<li><b>People</b>: sensible heat and CO2 by activity (ASHRAE) — heat around the body, CO2 around the head</li>
<li><b>Heat / pollutant sources</b>: W, PM2.5 (mg/h), CO2 (L/h), e.g. PCs, printers, stoves</li>
<li><b>Openings</b>: open/door gap (atmospheric pressure — outdoor air moves in and out by pressure and buoyancy), fresh-air fan with filter, exhaust fan</li>
<li><b>Unit filter</b>: removes the given fraction (%) of PM2.5 from the air passing the coil</li>
</ul>

<h3>Method</h3>
<p><b>Stage 1</b> — incompressible Navier–Stokes + Boussinesq on a staggered grid, semi-Lagrangian velocity, Smagorinsky turbulence,
pressure by Conjugate Gradient (MIC(0)) so the room mass balance is exact, conservative finite-volume temperature. Each unit is thermostat-controlled on its return air
(1 K proportional band) and limited to sensible capacity = kW × SHR. The run continues until the occupied-zone averages settle; the time-averaged flow is kept.</p>
<p><b>Stage 2</b> — CO2 and PM2.5 on the averaged flow with an implicit finite-volume scheme (minute-long time steps), either at steady state or over the occupancy period,
with a whole-room mass correction every sweep — compared against the well-mixed equations in the Results tab.</p>

<h3>Limitations</h3>
<ul>
<li>No humidity/latent load (SHR is used instead) and no surface radiation</li>
<li>Room walls are adiabatic — envelope heat is a total load (W) spread over the surfaces</li>
<li>Coarse grids (10–25 cm) cannot resolve the jets right at the grilles; values near units are approximate — best used to compare layout options</li>
<li>CO2 / PM2.5 are passive (no effect on the flow) · PM2.5 deposition is a constant rate (1/h)</li>
</ul>
`);
}
