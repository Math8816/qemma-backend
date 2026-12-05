// ═══════════════════════════════════════════════
//  scripts/codemod-errors.js
//  يستبدل err.message في ردود 5xx برسالة عامة
//  ✅ يتحقق من صحة كل ملف قبل الكتابة (vm.Script)
// ═══════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const files = walk(path.join(__dirname, '..', 'src'));

// ردود 5xx: من res.status(500).json({ حتى أول });
const block500 = /res\.status\(500\)\.json\(\{[\s\S]*?\}\);/g;

let changedFiles = 0;
let replaced = 0;
const skipped = [];

for (const file of files) {
  const original = fs.readFileSync(file, 'utf8');
  if (!original.includes('err.message')) continue;

  let fileReplaced = 0;

  const updated = original.replace(block500, (block) => {
    const next = block
      .replace(/error:\s*err\.message/g, () => {
        fileReplaced += 1;
        return "error: 'internal_server_error'";
      })
      .replace(/error_description:\s*err\.message/g, () => {
        fileReplaced += 1;
        return "error_description: 'internal_error'";
      });
    return next;
  });

  if (fileReplaced === 0) continue;

  try {
    new vm.Script(updated, { filename: file });
  } catch (err) {
    skipped.push(`${file}: ${err.message}`);
    continue;
  }

  fs.writeFileSync(file, updated, 'utf8');
  changedFiles += 1;
  replaced += fileReplaced;
  console.log(`✔ ${path.relative(process.cwd(), file)} — ${fileReplaced}`);
}

console.log(`\nملفات معدّلة: ${changedFiles} | استبدالات: ${replaced}`);
if (skipped.length) {
  console.log('تخطّي (خطأ صياغة):');
  skipped.forEach((s) => console.log('  - ' + s));
  process.exitCode = 1;
}
