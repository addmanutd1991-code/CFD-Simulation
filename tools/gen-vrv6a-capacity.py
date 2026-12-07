#!/usr/bin/env python3
"""
gen-vrv6a-capacity.py — สร้าง src/vrv6a-capacity.js จาก PDF ตาราง Cooling Capacity ของ Daikin VRV 6A
  "Cooling Capacity for VRV Indoor Units Only (VRT)" RXQ8B – RXQ60B · Outdoor temp. 10 – 52 °CDB
  เก็บทุกคอลัมน์ Indoor air temp. 14 / 16 / 18 / 19 / 20 / 22 / 24 °CWB × Combination ratio 10 – 130 %

ใช้: python3 tools/gen-vrv6a-capacity.py <ไฟล์ PDF> [src/vrv6a-capacity.js]
ต้องมี pdftotext (poppler-utils)
"""
import re
import subprocess
import sys

TEMPS = [10, 12, 14, 16, 18, 20, 21, 23, 25, 27, 29, 31, 33, 35, 37, 39, 41, 43, 45, 47, 49, 50, 52]
WBS = [14, 16, 18, 19, 20, 22, 24]
COMBOS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130]
RATED_WB = 19


def parse(pdf):
    """hp → combo → [แถวตามอุณหภูมิ: TC, PI ของแต่ละ WB สลับกัน (14 ค่า)]"""
    txt = subprocess.run(['pdftotext', '-layout', pdf, '-'], capture_output=True, text=True, check=True).stdout
    out = {}
    for page in txt.split('\f'):
        m = re.search(r'RXQ(\d+)B', page)
        if not m:
            continue
        d = out.setdefault(int(m.group(1)), {})
        combo = None
        for line in page.splitlines():
            toks = line.replace('%', '').split()
            # แถวแรกของแต่ละ combination มีป้าย combination นำหน้า ("130%" หรือ "10.00")
            if len(toks) == 1 + 1 + 2 * len(WBS):
                try:
                    combo = int(round(float(toks[0])))
                except ValueError:
                    continue
                toks = toks[1:]
            if combo is None or len(toks) != 1 + 2 * len(WBS):
                continue
            try:
                v = [float(x) for x in toks]
            except ValueError:
                continue
            if int(v[0]) in TEMPS and v[0] == int(v[0]):
                d.setdefault(combo, {})[int(v[0])] = v[1:]
    # ตรวจความครบถ้วน
    for hp, d in out.items():
        if sorted(d) != COMBOS:
            sys.exit(f'RXQ{hp}B: combination ไม่ครบ {sorted(d)}')
        for c, rows in d.items():
            if sorted(rows) != TEMPS:
                sys.exit(f'RXQ{hp}B {c}%: อุณหภูมิไม่ครบ {sorted(set(TEMPS) - set(rows))}')
    return out


def num(v):
    return '%g' % v


def block(d, wi, k, ind):
    """ตาราง [combo][temp] ของ WB ลำดับ wi — k = 0 (TC) / 1 (PI)"""
    rows = ['[' + ','.join(num(d[c][T][2 * wi + k]) for T in TEMPS) + ']' for c in COMBOS]
    return '[\n' + ',\n'.join(ind + r for r in rows) + ']'


def main():
    pdf = sys.argv[1]
    dst = sys.argv[2] if len(sys.argv) > 2 else 'src/vrv6a-capacity.js'
    data = parse(pdf)
    ri = WBS.index(RATED_WB)
    lines = [
        '/*',
        ' * vrv6a-capacity.js — ตาราง Cooling Capacity ของ VRV 6A (RXQ8B – RXQ60B (YM)(Y14)(Y1S)(YMG)(TL))',
        ' *   ที่มา: "Cooling Capacity for VRV Indoor Units Only (VRT)" — Outdoor temp. 10 – 52 °CDB',
        ' *   TC = ความสามารถทำความเย็นรวม (kW), PI = กำลังไฟฟ้าเข้า (kW)',
        ' *   แยกตาม Combination ratio 10 – 130 % (สัดส่วนผลรวมคอยล์เย็นต่อคอยล์ร้อน)',
        ' *   และ Indoor air temp. (อุณหภูมิกระเปาะเปียกลมเข้าคอยล์เย็น) 14 / 16 / 18 / 19 / 20 / 22 / 24 °CWB',
        ' *     tc / pi = 19 °CWB (สภาวะพิกัด) · byWb[wb] = คอลัมน์ °CWB อื่น',
        ' *   ไฟล์นี้สร้างจาก PDF ของ Daikin ด้วย tools/gen-vrv6a-capacity.py — ห้ามแก้ด้วยมือ',
        ' */',
        'export const VRV6A_CAP = {',
        f'  wb: {RATED_WB},',
        f'  wbs: [{", ".join(map(str, WBS))}],',
        f'  temps: [{", ".join(map(str, TEMPS))}],',
        f'  combos: [{", ".join(map(str, COMBOS))}],',
        '  /** hp → { tc: [combo][temp], pi: [combo][temp], byWb: { wb: { tc, pi } } } (ลำดับตาม combos / temps) */',
        '  data: {',
    ]
    for hp in sorted(data):
        d = data[hp]
        lines.append(f'    {hp}: {{')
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
    print(f'{dst}: {len(data)} รุ่น ({min(data)} – {max(data)} HP) × {len(COMBOS)} combination × {len(WBS)} °CWB')


if __name__ == '__main__':
    main()
