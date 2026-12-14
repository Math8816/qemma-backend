// ═══════════════════════════════════════════════
//  scripts/split-schema.js
//  يقسم مخرج scripts/dump-schema.js إلى 3 ملفات مرجعية:
//    000_1_tables.sql       (أدوار · schemas · extensions · جداول)
//    000_2_functions.sql    (دوال · مشغّلات · RLS · سياسات · صلاحيات)
//    000_3_constraints.sql  (قيود · مفاتيح أجنبية · فهارس)
//
//  الاستخدام:
//    node scripts/split-schema.js <schema.sql> <outDir>
// ═══════════════════════════════════════════════

const fs = require('fs');
const path = require('path');

const input = process.argv[2];
const outDir = process.argv[3] || path.join(__dirname, '..', 'migrations');

if (!input) {
  console.error('الاستخدام: node scripts/split-schema.js <schema.sql> [outDir]');
  process.exit(1);
}

const lines = fs.readFileSync(input, 'utf8').split(/\r?\n/);

let headerEnd = lines.findIndex((l) => l.startsWith('-- ─── Roles'));
if (headerEnd === -1) headerEnd = 0;
const header = lines.slice(0, headerEnd).join('\n');

const sections = [];
let current = null;
for (let i = headerEnd; i < lines.length; i++) {
  const m = theirMatch(lines[i]);
  if (m) {
    current = { title: m, lines: [lines[i]] };
    sections.push(current);
  } else if (current) {
    current.lines.push(lines[i]);
  }
}
function theirMatch(line) {
  const m = line.match(/^-- ─── (.+) ───$/);
  return m ? m[1] : null;
}

const pick = (titles) =>
  sections
    .filter((s) => titles.includes(s.title))
    .map((s) => s.lines.join('\n'))
    .join('\n\n');

const write = (name, title, body) => {
  const out = `${header}\n\n${title}\n\n${body}\n`;
  fs.writeFileSync(path.join(outDir, name), out, 'utf8');
  console.log('✅', name, `(${out.split('\n').length} سطر)`);
};

write(
  '000_1_tables.sql',
  '-- ══ 000_1_tables.sql — أدوار · schemas · extensions · جداول ══',
  [
    pick(['Roles', 'Schemas', 'Extensions']),
    pick(sections.filter((s) => s.title.startsWith('Table: ')).map((s) => s.title)),
  ]
    .filter(Boolean)
    .join('\n\n')
);

write(
  '000_3_constraints.sql',
  '-- ══ 000_3_constraints.sql — قيود · مفاتيح أجنبية · فهارس ══',
  pick(['Constraints', 'Foreign Keys', 'Indexes'])
);

write(
  '000_2_functions.sql',
  '-- ══ 000_2_functions.sql — دوال · مشغّلات · RLS · سياسات · صلاحيات ══',
  pick(['Functions', 'Triggers', 'Row Level Security', 'Policies', 'Grants', 'Done'])
);
