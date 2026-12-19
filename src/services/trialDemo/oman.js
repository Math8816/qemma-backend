// Trial demo dataset — Oman (OMR)
// Used only when the platform currency is OMR.

module.exports = {
  key: 'oman',
  country: 'عمان',
  currency: 'OMR',
  currencySymbol: 'ر.ع',
  taxRate: 5,
  capital: 1200,
  salesInvoiceCount: 30,
  purchaseInvoiceCount: 5,
  returnCount: 2,

  regions: [
    { name: 'مسقط', code: 'MCT' },
    { name: 'ظفار', code: 'DHR' },
    { name: 'شمال الباطنة', code: 'NBA' },
    { name: 'جنوب الباطنة', code: 'SBA' },
    { name: 'الداخلية', code: 'DAK' },
  ],

  categories: ['مواد غذائية', 'مشروبات', 'تمور وعسل', 'منظفات', 'عناية شخصية'],

  companies: [
    'عمان للأغذية',
    'الخليج للمشروبات',
    'صحار للتمور',
    'مسقط للمنظفات',
    'ظفار للعناية',
  ],

  units: [
    { name: 'حبة', symbol: 'حبة', type: 'count', conversionFactor: 1, isBase: true },
    { name: 'علبة', symbol: 'علبة', type: 'count', conversionFactor: 12, isBase: false },
    { name: 'كرتونة', symbol: 'كرتونة', type: 'count', conversionFactor: 24, isBase: false },
  ],

  salesReps: [
    { fullName: 'سالم بن ناصر', phone: '92000001', email: 'salem.rep@example.com' },
    { fullName: 'خولة بنت سعيد', phone: '92000002', email: 'kholoud.rep@example.com' },
  ],

  operatingExpenses: [
    { name: 'إيجار المحل', description: 'الإيجار الشهري للمحل', color: '#8e44ad' },
    { name: 'فواتير ومرافق', description: 'كهرباء ومياه', color: '#f39c12' },
    { name: 'صيانة ونظافة', description: 'صيانة ونظافة المحل', color: '#e74c3c' },
  ],

  expenses: [
    { category: 'إيجار المحل', entryType: 'rent', description: 'إيجار المحل - الشهر الحالي', vendorName: 'مالك العقار', amount: 350, paidAmount: 350, daysAgo: 6, paymentMethod: 'cash' },
    { category: 'فواتير ومرافق', entryType: 'utility', description: 'فاتورة كهرباء', vendorName: 'شركة الكهرباء', amount: 42, paidAmount: 30, daysAgo: 12, paymentMethod: 'cash' },
    { category: 'صيانة ونظافة', entryType: 'maintenance', description: 'صيانة مكيفات', vendorName: 'ورشة صحار للصيانة', amount: 15, paidAmount: 0, daysAgo: 20, paymentMethod: 'cash' },
  ],

  products: [
    { name: 'أرز بسمتي 1 كجم', category: 'مواد غذائية', company: 'عمان للأغذية', baseUnit: 'حبة', cost: 0.75, retail: 1.05, wholesale: 0.98, stock: 120, minStock: 20, barcode: '200000000001', packUnit: 'علبة', packFactor: 12 },
    { name: 'سكر أبيض 1 كجم', category: 'مواد غذائية', company: 'عمان للأغذية', baseUnit: 'حبة', cost: 0.55, retail: 0.8, wholesale: 0.75, stock: 130, minStock: 20, barcode: '200000000002', packUnit: 'علبة', packFactor: 12 },
    { name: 'زيت طهي 1.5 لتر', category: 'مواد غذائية', company: 'عمان للأغذية', baseUnit: 'حبة', cost: 1.95, retail: 2.5, wholesale: 2.35, stock: 80, minStock: 15, barcode: '200000000003', packUnit: 'علبة', packFactor: 12 },
    { name: 'مكرونة 500 جم', category: 'مواد غذائية', company: 'عمان للأغذية', baseUnit: 'حبة', cost: 0.32, retail: 0.48, wholesale: 0.45, stock: 160, minStock: 25, barcode: '200000000004', packUnit: 'كرتونة', packFactor: 24 },
    { name: 'دقيق 1 كجم', category: 'مواد غذائية', company: 'عمان للأغذية', baseUnit: 'حبة', cost: 0.48, retail: 0.7, wholesale: 0.65, stock: 100, minStock: 20, barcode: '200000000005', packUnit: 'علبة', packFactor: 12 },
    { name: 'شاي عماني 100 جم', category: 'مشروبات', company: 'الخليج للمشروبات', baseUnit: 'حبة', cost: 0.65, retail: 0.95, wholesale: 0.88, stock: 150, minStock: 20, barcode: '200000000006', packUnit: 'كرتونة', packFactor: 24 },
    { name: 'قهوة عربية 250 جم', category: 'مشروبات', company: 'الخليج للمشروبات', baseUnit: 'حبة', cost: 1.8, retail: 2.6, wholesale: 2.4, stock: 55, minStock: 10, barcode: '200000000007', packUnit: 'علبة', packFactor: 12 },
    { name: 'مياه معدنية 500 مل', category: 'مشروبات', company: 'الخليج للمشروبات', baseUnit: 'حبة', cost: 0.1, retail: 0.2, wholesale: 0.18, stock: 300, minStock: 40, barcode: '200000000008', packUnit: 'كرتونة', packFactor: 24 },
    { name: 'عصير برتقال 1 لتر', category: 'مشروبات', company: 'الخليج للمشروبات', baseUnit: 'حبة', cost: 0.6, retail: 0.9, wholesale: 0.84, stock: 110, minStock: 20, barcode: '200000000009', packUnit: 'علبة', packFactor: 12 },
    { name: 'حليب طويل الأجل 1 لتر', category: 'مواد غذائية', company: 'عمان للأغذية', baseUnit: 'حبة', cost: 0.55, retail: 0.8, wholesale: 0.75, stock: 90, minStock: 15, barcode: '200000000010', packUnit: 'علبة', packFactor: 12 },
    { name: 'جبنة بيضاء 500 جم', category: 'مواد غذائية', company: 'عمان للأغذية', baseUnit: 'حبة', cost: 1.2, retail: 1.7, wholesale: 1.6, stock: 60, minStock: 10, barcode: '200000000011', packUnit: 'علبة', packFactor: 12 },
    { name: 'بيض 30 حبة', category: 'مواد غذائية', company: 'عمان للأغذية', baseUnit: 'حبة', cost: 2.8, retail: 3.8, wholesale: 3.6, stock: 40, minStock: 8, barcode: '200000000012', packUnit: 'علبة', packFactor: 12 },
    { name: 'مسحوق غسيل 1 كجم', category: 'منظفات', company: 'مسقط للمنظفات', baseUnit: 'حبة', cost: 1.1, retail: 1.65, wholesale: 1.55, stock: 90, minStock: 15, barcode: '200000000013', packUnit: 'علبة', packFactor: 12 },
    { name: 'سائل غسيل أطباق 1 لتر', category: 'منظفات', company: 'مسقط للمنظفات', baseUnit: 'حبة', cost: 0.7, retail: 1.05, wholesale: 0.98, stock: 100, minStock: 15, barcode: '200000000014', packUnit: 'علبة', packFactor: 12 },
    { name: 'تمر عماني 500 جم', category: 'تمور وعسل', company: 'صحار للتمور', baseUnit: 'حبة', cost: 1.5, retail: 2.2, wholesale: 2.05, stock: 70, minStock: 10, barcode: '200000000015', packUnit: 'علبة', packFactor: 12 },
    { name: 'شامبو 400 مل', category: 'عناية شخصية', company: 'ظفار للعناية', baseUnit: 'حبة', cost: 1.6, retail: 2.3, wholesale: 2.15, stock: 6, minStock: 15, barcode: '200000000016', packUnit: 'علبة', packFactor: 12 },
  ],

  customers: [
    { fullName: 'محمد بن سعيد', phone: '90000001', email: 'customer1@example.com', address: 'مسقط - الخوير', region: 'مسقط', rep: 'سالم بن ناصر', creditLimit: 25, openingBalance: 0 },
    { fullName: 'أحمد بن خالد', phone: '90000002', email: 'customer2@example.com', address: 'صلالة - الحافة', region: 'ظفار', rep: 'خولة بنت سعيد', creditLimit: 40, openingBalance: 0 },
    { fullName: 'فاطمة بنت علي', phone: '90000003', email: 'customer3@example.com', address: 'مسقط - القرم', region: 'مسقط', rep: 'سالم بن ناصر', creditLimit: 30, openingBalance: 0 },
    { fullName: 'سالم بن حمد', phone: '90000004', email: 'customer4@example.com', address: 'صحار - الولجة', region: 'شمال الباطنة', rep: 'خولة بنت سعيد', creditLimit: 20, openingBalance: 0 },
    { fullName: 'مريم بنت ناصر', phone: '90000005', email: 'customer5@example.com', address: 'بركاء - ولاية بركاء', region: 'جنوب الباطنة', rep: 'سالم بن ناصر', creditLimit: 50, openingBalance: 8.5 },
    { fullName: 'خالد بن عبدالله', phone: '90000006', email: 'customer6@example.com', address: 'نزوى - المدينة', region: 'الداخلية', rep: 'خولة بنت سعيد', creditLimit: 30, openingBalance: 0 },
    { fullName: 'عائشة بنت سعيد', phone: '90000007', email: 'customer7@example.com', address: 'السيب - الموالح', region: 'مسقط', rep: 'سالم بن ناصر', creditLimit: 25, openingBalance: 0 },
    { fullName: 'ناصر بن راشد', phone: '90000008', email: 'customer8@example.com', address: 'صلالة - السعادة', region: 'ظفار', rep: 'خولة بنت سعيد', creditLimit: 35, openingBalance: 0 },
    { fullName: 'هدى بنت خميس', phone: '90000009', email: 'customer9@example.com', address: 'المصنعة - ولاية المصنعة', region: 'جنوب الباطنة', rep: 'سالم بن ناصر', creditLimit: 20, openingBalance: 0 },
    { fullName: 'حمد بن محمد', phone: '90000010', email: 'customer10@example.com', address: 'بهلاء - ولاية بهلاء', region: 'الداخلية', rep: 'خولة بنت سعيد', creditLimit: 45, openingBalance: 0 },
    { fullName: 'سعاد بنت سالم', phone: '90000011', email: 'customer11@example.com', address: 'بركاء - الموالح', region: 'جنوب الباطنة', rep: 'سالم بن ناصر', creditLimit: 30, openingBalance: 0 },
    { fullName: 'يوسف بن يحيى', phone: '90000012', email: 'customer12@example.com', address: 'صحار - المدينة', region: 'شمال الباطنة', rep: 'خولة بنت سعيد', creditLimit: 25, openingBalance: 0 },
  ],

  suppliers: [
    { name: 'شركة مسقط للتوريدات', phone: '92000011', email: 'supplier1@example.com', address: 'مسقط - روي' },
    { name: 'مؤسسة ظفار التجارية', phone: '92000012', email: 'supplier2@example.com', address: 'صلالة - السعادة' },
    { name: 'شركة الخليج للتوزيع', phone: '92000013', email: 'supplier3@example.com', address: 'صحار - المنطقة الصناعية' },
    { name: 'شركة صحار للأغذية', phone: '92000014', email: 'supplier4@example.com', address: 'صحار - الولجة' },
  ],
};
