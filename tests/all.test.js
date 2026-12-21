// ═══════════════════════════════════════════════
//  tests/all.test.js
//  نقطة تشغيل واحدة لكل الاختبارات
//  (node --test spawns child processes; وهذه البيئة تمنع ذلك)
// ═══════════════════════════════════════════════

require('./authz.test');
require('./money.test');
require('./invoice-percent.test');
require('./errors.test');
require('./accounting.test');
require('./inventory.test');
require('./sales-stock-validation.test');
require('./report-range.test');
