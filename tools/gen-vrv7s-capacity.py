#!/usr/bin/env python3
"""
gen-vrv7s-capacity.py — สร้าง src/vrv7s-capacity.js จาก PDF Engineering Data ของ Daikin VRV 7 S (EDTRTH332549-TH)
  RSUA7AYMS / RSUA8AYMS / RSUA9AYMS — "ขนาดการทำความเย็นของเครื่องภายในระบบ VRV เท่านั้น (VRT)"
  อุณหภูมิอากาศภายนอก 10 – 39 °CDB · ทุกคอลัมน์อุณหภูมิอากาศภายใน 14 / 16 / 18 / 19 / 20 / 22 / 24 °CWB
  × อัตราส่วนขนาดปรับอากาศ 30 – 130 % (ในแต่ละหน้า: ซ้าย 130 – 70 %, ขวา 60 – 30 %)

ใช้: python3 tools/gen-vrv7s-capacity.py <ไฟล์ PDF> [src/vrv7s-capacity.js]
ต้องมี pdftotext (poppler-utils)
"""
import re
import subprocess
import sys

TEMPS = [10, 12, 14, 16, 18, 20, 21, 23, 25, 27, 29, 31, 33, 35, 37, 39]
WBS = [14, 16, 18, 19, 20, 22, 24]
LEFT = [130, 120, 110, 100, 90, 80, 70]
RIGHT = [60, 50, 40, 30]
COMBOS = sorted(LEFT + RIGHT)
RATED_WB = 19
MODELS = ['RSUA7AYMS', 'RSUA8AYMS', 'RSUA9AYMS']
NUM = re.compile(r'^\d+(\.\d+)?$')
W = 1 + 2 * len(WBS)  # อุณหภูมิ + (TC, PI) × °CWB


def parse(pdf):
    """รุ่น → combo → temp → [TC, PI ของแต่ละ °CWB สลับกัน]"""
    txt = subprocess.run(['pdftotext', '-layout', pdf, '-'], capture_output=True, text=True, check=True).stdout
    out = {}
    for page in txt.split('\f'):
        m = re.search(r'(RSUA\dAYMS) ขนาดการท', page)
        if not m or 'TC' not in page or m.group(1) in out:
            continue
        rows = {'L': [], 'R': []}
        for line in page.splitlines():
            toks = []
            for t in line.split():   # เก็บเฉพาะตัวเลขต้นบรรทัด (บางบรรทัดมีหมายเหตุต่อท้าย)
                if not NUM.match(t):
                    break
                toks.append(t)
            if len(toks) not in (W, 2 * W):
                continue
            v = [float(t) for t in toks]
            if len(v) == 2 * W:
                rows['L'].append(v[:W]); rows['R'].append(v[W:])
            elif len(v) == W:
                rows['L'].append(v)   # ตารางขวาจบก่อน (ตารางซ้ายยาวกว่า)
        if len(rows['L']) + len(rows['R']) < 100:
            continue   # หน้าตัวอย่างการเลือกใช้งานมีตารางย่อของรุ่นนี้ — ใช้เฉพาะหน้าตารางเต็ม
        d = out.setdefault(m.group(1), {})
        for side, combos in (('L', LEFT), ('R', RIGHT)):
            r = rows[side]
            if len(r) != len(combos) * len(TEMPS):
                sys.exit(f'{m.group(1)} ({side}): ได้ {len(r)} แถว ต้องการ {len(combos) * len(TEMPS)}')
            for n, v in enumerate(r):
                c, T = combos[n // len(TEMPS)], TEMPS[n % len(TEMPS)]
                if v[0] != T:
                    sys.exit(f'{m.group(1)} {c}%: แถว {n} อุณหภูมิ {v[0]} ≠ {T}')
                d.setdefault(c, {})[T] = v[1:]
    if sorted(out) != MODELS:
        sys.exit(f'รุ่นไม่ครบ: {sorted(out)}')
    return out


def num(v):
    return '%g' % v


def block(d, wi, k, ind):
    rows = ['[' + ','.join(num(d[c][T][2 * wi + k]) for T in TEMPS) + ']' for c in COMBOS]
    return '[\n' + ',\n'.join(ind + r for r in rows) + ']'


def main():
    pdf = sys.argv[1]
    dst = sys.argv[2] if len(sys.argv) > 2 else 'src/vrv7s-capacity.js'
    data = parse(pdf)
    ri = WBS.index(RATED_WB)
    lines = [
        '/*',
        ' * vrv7s-capacity.js — ตาราง Cooling Capacity ของ VRV 7 S (RSUA7AYMS / RSUA8AYMS / RSUA9AYMS, R-32)',
        ' *   ที่มา: Engineering Data EDTRTH332549-TH (202512) — ขนาดการทำความเย็นของเครื่องภายในระบบ VRV เท่านั้น (VRT)',
        ' *   อุณหภูมิอากาศภายนอก 10 – 39 °CDB · TC = ความสามารถทำความเย็นรวม (kW), PI = กำลังไฟฟ้าเข้า (kW)',
        ' *   อัตราส่วนขนาดปรับอากาศ 30 – 130 % (130 – 100 % = อัตราส่วนการเชื่อมต่อ, 90 – 30 % = อัตราส่วนโหลดบางส่วน)',
        ' *   อุณหภูมิอากาศภายใน (ลมเข้าคอยล์เย็น) 14 / 16 / 18 / 19 / 20 / 22 / 24 °CWB',
        ' *     tc / pi = 19 °CWB (สภาวะพิกัด) · byWb[wb] = คอลัมน์ °CWB อื่น',
        ' *   ไฟล์นี้สร้างจาก PDF ของ Daikin ด้วย tools/gen-vrv7s-capacity.py — ห้ามแก้ด้วยมือ',
        ' */',
        'export const VRV7S_CAP = {',
        f'  wb: {RATED_WB},',
        f'  wbs: [{", ".join(map(str, WBS))}],',
        f'  temps: [{", ".join(map(str, TEMPS))}],',
        f'  combos: [{", ".join(map(str, COMBOS))}],',
        '  /** รุ่น → { tc: [combo][temp], pi: [combo][temp], byWb: { wb: { tc, pi } } } (ลำดับตาม combos / temps) */',
        '  data: {',
    ]
    for key in MODELS:
        d = data[key]
        lines.append(f'    {key}: {{')
        lines.append(f'      tc: {block(d, ri, 0, "        ")},')
        lines.append(f'      pi: {block(d, ri, 1, "        ")},')
        lines.append('      byWb: {')
        for wi, wb in enumerate(WBS):
            if wb == RATED_WB:
                continue
            lines.append(f'        {wb}: {{')
            lines.append(f'          tc: {block(d, wi, 0, "            ")},')
            lines.append(f'          pi: {block(d, wi, 1, "            ")},')
            lines.append('        },')
        lines.append('      },')
        lines.append('    },')
    lines += ['  },', '};', '']
    with open(dst, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    for key in MODELS:
        print(key, '100% 35°C 19WB:', data[key][100][35][2 * ri], 'kW, PI', data[key][100][35][2 * ri + 1])
    print(f'{dst}: {len(data)} รุ่น × {len(COMBOS)} combination × {len(TEMPS)} อุณหภูมิ × {len(WBS)} °CWB')


if __name__ == '__main__':
    main()
