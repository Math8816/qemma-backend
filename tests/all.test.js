// ═══════════════════════════════════════════════
//  tests/all.test.js
//  نقطة تشغيل واحدة لكل الاختبارات
//  (node --test spawns child processes; وهذه البيئة تمنع ذلك)
// ═══════════════════════════════════════════════

require('./authz.test');
require('./money.test');
require('./errors.test');
