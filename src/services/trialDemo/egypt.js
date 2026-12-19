// Trial demo dataset — Egypt (EGP)
// Used only when the platform currency is EGP.

module.exports = {
  key: 'egypt',
  country: 'مصر',
  currency: 'EGP',
  currencySymbol: 'ج.م',
  taxRate: 14,
  capital: 25000,
  salesInvoiceCount: 30,
  purchaseInvoiceCount: 5,
  returnCount: 2,

  regions: [
    { name: 'القاهرة', code: 'CAI' },
    { name: 'الجيزة', code: 'GIZ' },
    { name: 'الإسكندرية', code: 'ALX' },
    { name: 'الدقهلية', code: 'DKH' },
  ],

  categories: ['مواد غذائية', 'مشروبات', 'مخبوزات', 'منظفات', 'عناية شخصية'],

  companies: [
    'النيل للأغذية',
    'الأصيل للمشروبات',
    'الوادي للمخبوزات',
    'دلتا للمنظفات',
    'مصر للعناية',
  ],

  units: [
    { name: 'قطعة', symbol: 'قطعة', type: 'count', conversionFactor: 1, isBase: true },
    { name: 'علبة', symbol: 'علبة', type: 'count', conversionFactor: 12, isBase: false },
    { name: 'كرتونة', symbol: 'كرتونة', type: 'count', conversionFactor: 24, isBase: false },
  ],

  salesReps: [
    { fullName: 'أحمد محمود', phone: '01000000101', email: 'ahmed.rep@example.com' },
    { fullName: 'منى عبد الرحمن', phone: '01000000102', email: 'mona.rep@example.com' },
  ],

  operatingExpenses: [
    { name: 'إيجار المحل', description: 'الإيجار الشهري للمحل', color: '#8e44ad' },
    { name: 'فواتير ومرافق', description: 'كهرباء ومياه', color: '#f39c12' },
    { name: 'صيانة ونظافة', description: 'صيانة ونظافة المحل', color: '#e74c3c' },
  ],

  expenses: [
    { category: 'إيجار المحل', entryType: 'rent', description: 'إيجار المحل - الشهر الحالي', vendorName: 'مالك العقار', amount: 4500, paidAmount: 4500, daysAgo: 6, paymentMethod: 'cash' },
    { category: 'فواتير ومرافق', entryType: 'utility', description: 'فاتورة كهرباء', vendorName: 'شركة الكهرباء', amount: 620, paidAmount: 400, daysAgo: 12, paymentMethod: 'cash' },
    { category: 'صيانة ونظافة', entryType: 'maintenance', description: 'صيانة مكيفات', vendorName: 'ورشة النور للصيانة', amount: 150, paidAmount: 0, daysAgo: 20, paymentMethod: 'cash' },
  ],

  products: [
    { name: 'أرز مصري 1 كجم', category: 'مواد غذائية', company: 'النيل للأغذية', baseUnit: 'قطعة', cost: 18, retail: 26, wholesale: 24, stock: 140, minStock: 20, barcode: '100000000001', packUnit: 'علبة', packFactor: 12 },
    { name: 'سكر أبيض 1 كجم', category: 'مواد غذائية', company: 'النيل للأغذية', baseUnit: 'قطعة', cost: 15, retail: 22, wholesale: 20, stock: 130, minStock: 20, barcode: '100000000002', packUnit: 'علبة', packFactor: 12 },
    { name: 'زيت عباد الشمس 1 لتر', category: 'مواد غذائية', company: 'النيل للأغذية', baseUnit: 'قطعة', cost: 42, retail: 55, wholesale: 52, stock: 90, minStock: 15, barcode: '100000000003', packUnit: 'علبة', packFactor: 12 },
    { name: 'مكرونة إيطالي 400 جم', category: 'مواد غذائية', company: 'النيل للأغذية', baseUnit: 'قطعة', cost: 8, retail: 12, wholesale: 11, stock: 180, minStock: 25, barcode: '100000000004', packUnit: 'كرتونة', packFactor: 24 },
    { name: 'دقيق فاخر 1 كجم', category: 'مواد غذائية', company: 'النيل للأغذية', baseUnit: 'قطعة', cost: 16, retail: 23, wholesale: 21, stock: 100, minStock: 20, barcode: '100000000005', packUnit: 'علبة', packFactor: 12 },
    { name: 'شاي العروسة 100 جم', category: 'مشروبات', company: 'الأصيل للمشروبات', baseUnit: 'قطعة', cost: 12, retail: 18, wholesale: 16, stock: 160, minStock: 20, barcode: '100000000006', packUnit: 'كرتونة', packFactor: 24 },
    { name: 'نسكافيه 150 جم', category: 'مشروبات', company: 'الأصيل للمشروبات', baseUnit: 'قطعة', cost: 70, retail: 95, wholesale: 90, stock: 60, minStock: 10, barcode: '100000000007', packUnit: 'علبة', packFactor: 12 },
    { name: 'مياه معدنية 600 مل', category: 'مشروبات', company: 'الأصيل للمشروبات', baseUnit: 'قطعة', cost: 3, retail: 5, wholesale: 4.5, stock: 300, minStock: 40, barcode: '100000000008', packUnit: 'كرتونة', packFactor: 24 },
    { name: 'عصير مانجو 1 لتر', category: 'مشروبات', company: 'الأصيل للمشروبات', baseUnit: 'قطعة', cost: 11, retail: 16, wholesale: 15, stock: 120, minStock: 20, barcode: '100000000009', packUnit: 'علبة', packFactor: 12 },
    { name: 'لبن كامل الدسم 1 لتر', category: 'مواد غذائية', company: 'النيل للأغذية', baseUnit: 'قطعة', cost: 17, retail: 24, wholesale: 22, stock: 80, minStock: 15, barcode: '100000000010', packUnit: 'علبة', packFactor: 12 },
    { name: 'جبنة فيتا 500 جم', category: 'مواد غذائية', company: 'النيل للأغذية', baseUnit: 'قطعة', cost: 30, retail: 42, wholesale: 39, stock: 70, minStock: 10, barcode: '100000000011', packUnit: 'علبة', packFactor: 12 },
    { name: 'بيض 30 بيضة', category: 'مواد غذائية', company: 'النيل للأغذية', baseUnit: 'قطعة', cost: 90, retail: 120, wholesale: 112, stock: 45, minStock: 8, barcode: '100000000012', packUnit: 'علبة', packFactor: 12 },
    { name: 'صابون غسيل 1 كجم', category: 'منظفات', company: 'دلتا للمنظفات', baseUnit: 'قطعة', cost: 25, retail: 36, wholesale: 33, stock: 95, minStock: 15, barcode: '100000000013', packUnit: 'علبة', packFactor: 12 },
    { name: 'سائل غسيل أطباق 1 لتر', category: 'منظفات', company: 'دلتا للمنظفات', baseUnit: 'قطعة', cost: 18, retail: 26, wholesale: 24, stock: 110, minStock: 15, barcode: '100000000014', packUnit: 'علبة', packFactor: 12 },
    { name: 'شامبو 400 مل', category: 'عناية شخصية', company: 'مصر للعناية', baseUnit: 'قطعة', cost: 45, retail: 65, wholesale: 60, stock: 50, minStock: 8, barcode: '100000000015', packUnit: 'علبة', packFactor: 12 },
    { name: 'بسكويت شاي 200 جم', category: 'مخبوزات', company: 'الوادي للمخبوزات', baseUnit: 'قطعة', cost: 7, retail: 11, wholesale: 10, stock: 6, minStock: 15, barcode: '100000000016', packUnit: 'كرتونة', packFactor: 24 },
  ],

  customers: [
    { fullName: 'محمد أحمد', phone: '01000000001', email: 'customer1@example.com', address: 'القاهرة - مدينة نصر', region: 'القاهرة', rep: 'أحمد محمود', creditLimit: 300, openingBalance: 0 },
    { fullName: 'أحمد سمير', phone: '01000000002', email: 'customer2@example.com', address: 'الجيزة - الدقي', region: 'الجيزة', rep: 'منى عبد الرحمن', creditLimit: 500, openingBalance: 0 },
    { fullName: 'فاطمة حسن', phone: '01000000003', email: 'customer3@example.com', address: 'الإسكندرية - سيدي جابر', region: 'الإسكندرية', rep: 'أحمد محمود', creditLimit: 400, openingBalance: 0 },
    { fullName: 'علي محمود', phone: '01000000004', email: 'customer4@example.com', address: 'الدقهلية - المنصورة', region: 'الدقهلية', rep: 'منى عبد الرحمن', creditLimit: 250, openingBalance: 0 },
    { fullName: 'مريم مصطفى', phone: '01000000005', email: 'customer5@example.com', address: 'القاهرة - المعادي', region: 'القاهرة', rep: 'أحمد محمود', creditLimit: 600, openingBalance: 175 },
    { fullName: 'عمر خالد', phone: '01000000006', email: 'customer6@example.com', address: 'الجيزة - الهرم', region: 'الجيزة', rep: 'منى عبد الرحمن', creditLimit: 350, openingBalance: 0 },
    { fullName: 'سارة إبراهيم', phone: '01000000007', email: 'customer7@example.com', address: 'الإسكندرية - العجمي', region: 'الإسكندرية', rep: 'أحمد محمود', creditLimit: 450, openingBalance: 0 },
    { fullName: 'خالد عبد الله', phone: '01000000008', email: 'customer8@example.com', address: 'الدقهلية - طلخا', region: 'الدقهلية', rep: 'منى عبد الرحمن', creditLimit: 300, openingBalance: 0 },
    { fullName: 'هبة يوسف', phone: '01000000009', email: 'customer9@example.com', address: 'القاهرة - شبرا', region: 'القاهرة', rep: 'أحمد محمود', creditLimit: 500, openingBalance: 0 },
    { fullName: 'مصطفى كمال', phone: '01000000010', email: 'customer10@example.com', address: 'الجيزة - فيصل', region: 'الجيزة', rep: 'منى عبد الرحمن', creditLimit: 250, openingBalance: 0 },
    { fullName: 'نورا عادل', phone: '01000000011', email: 'customer11@example.com', address: 'الإسكندرية - المنتزه', region: 'الإسكندرية', rep: 'أحمد محمود', creditLimit: 400, openingBalance: 0 },
    { fullName: 'ياسر فتحي', phone: '01000000012', email: 'customer12@example.com', address: 'الدقهلية - ميت غمر', region: 'الدقهلية', rep: 'منى عبد الرحمن', creditLimit: 300, openingBalance: 0 },
  ],

  suppliers: [
    { name: 'شركة النيل للتوريدات', phone: '01000000111', email: 'supplier1@example.com', address: 'القاهرة - عابدين' },
    { name: 'مؤسسة الأمانة التجارية', phone: '01000000112', email: 'supplier2@example.com', address: 'الجيزة - بولاق الدكرور' },
    { name: 'شركة الدلتا للتوزيع', phone: '01000000113', email: 'supplier3@example.com', address: 'الدقهلية - المنصورة' },
    { name: 'الشركة المتحدة للأغذية', phone: '01000000114', email: 'supplier4@example.com', address: 'الإسكندرية - محرم بك' },
  ],
};
