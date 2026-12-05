# تعديلات الواجهة (Frontend) — لتصبح تقارير المتجر حقيقية

الملف الوحيد المطلوب تعديله: **`src/api/store/index.js`**
لا تُعدَّل أي صفحة JSX — الصفحات تستدعي هذه الدوال وتبقى كما هي.

---

## 1) أضف الاستيراد أعلى الملف

```js
import { api } from '../api';
```

## 2) استبدل قسم Stubs (الأسطر 111-275 تقريبًا)

### المرتجعات

```js
export const getReturnStats = async (days = 30) => {
  const empty = { total: 0, totalValue: 0, byType: {}, byStatus: {}, reasons: {} };
  try {
    const { data } = await api.get('/api/reports/returns', { params: { days } });
    return data?.stats || empty;
  } catch (e) {
    console.error('getReturnStats:', e);
    return empty;
  }
};

export const getReturnsByPeriod = async (days = 30) => {
  try {
    const { data } = await api.get('/api/reports/returns', { params: { days } });
    return data?.returns || [];
  } catch (e) {
    console.error('getReturnsByPeriod:', e);
    return [];
  }
};

export const getReturnsByMonth = async (year = new Date().getFullYear()) => {
  try {
    const { data } = await api.get('/api/reports/returns', { params: { year } });
    return data?.monthly || [];
  } catch (e) {
    console.error('getReturnsByMonth:', e);
    return [];
  }
};

export const getReturnReasons = async (days = 30) => {
  try {
    const { data } = await api.get('/api/reports/returns', { params: { days } });
    return data?.reasons || [];
  } catch (e) {
    console.error('getReturnReasons:', e);
    return [];
  }
};
```

### الفواتير (مبيعات)

```js
export const getInvoiceStats = async (days = 30) => {
  const empty = {
    total: 0, totalValue: 0, totalPaid: 0, totalRemaining: 0,
    byStatus: {}, byMonth: [],
  };
  try {
    const { data } = await api.get('/api/reports/invoices', {
      params: { type: 'sales', days },
    });
    return data?.stats || empty;
  } catch (e) {
    console.error('getInvoiceStats:', e);
    return empty;
  }
};

export const getInvoicesByPeriod = async (days = 30) => {
  try {
    const { data } = await api.get('/api/reports/invoices', {
      params: { type: 'sales', days },
    });
    return data?.invoices || [];
  } catch (e) {
    console.error('getInvoicesByPeriod:', e);
    return [];
  }
};

export const getInvoicesByMonth = async (year = new Date().getFullYear()) => {
  try {
    const { data } = await api.get('/api/reports/invoices', {
      params: { type: 'sales', year },
    });
    return data?.monthly || [];
  } catch (e) {
    console.error('getInvoicesByMonth:', e);
    return [];
  }
};
```

### الفواتير (مشتريات) — دوال جديدة اختيارية

```js
export const getPurchaseInvoiceStats = async (days = 30) => {
  const empty = {
    total: 0, totalValue: 0, totalPaid: 0, totalRemaining: 0,
    byStatus: {}, byMonth: [],
  };
  try {
    const { data } = await api.get('/api/reports/invoices', {
      params: { type: 'purchase', days },
    });
    return data?.stats || empty;
  } catch (e) {
    console.error('getPurchaseInvoiceStats:', e);
    return empty;
  }
};

export const getPurchaseInvoicesReport = async (days = 30) => {
  try {
    const { data } = await api.get('/api/reports/invoices', {
      params: { type: 'purchase', days },
    });
    return data?.invoices || []; // كل فاتورة تحتوي items_count
  } catch (e) {
    console.error('getPurchaseInvoicesReport:', e);
    return [];
  }
};
```

### العملاء

```js
export const getCustomerStats = async (days = 30) => {
  const empty = {
    totalCustomers: 0, activeCustomers: 0, customerCount: 0,
    totalRevenue: 0, totalPaid: 0, totalRemaining: 0,
    invoicesCount: 0, avgSpending: 0,
  };
  try {
    const { data } = await api.get('/api/reports/customers', { params: { days } });
    return data?.stats || empty;
  } catch (e) {
    console.error('getCustomerStats:', e);
    return empty;
  }
};

export const getCustomersWithPurchases = async () => {
  try {
    const { data } = await api.get('/api/reports/customers');
    return data?.customers || [];
  } catch (e) {
    console.error('getCustomersWithPurchases:', e);
    return [];
  }
};

export const getNewCustomers = async (days = 30) => {
  try {
    const { data } = await api.get('/api/reports/customers', { params: { days } });
    return data?.newCustomers || [];
  } catch (e) {
    console.error('getNewCustomers:', e);
    return [];
  }
};

export const getCustomersByRegion = async () => {
  try {
    const { data } = await api.get('/api/reports/customers');
    return data?.regions || [];
  } catch (e) {
    console.error('getCustomersByRegion:', e);
    return [];
  }
};
```

### الأرباح

```js
export const getTotalProfit = async (days = 30) => {
  const empty = { totalRevenue: 0, totalCost: 0, totalProfit: 0, profitMargin: 0 };
  try {
    const { data } = await api.get('/api/reports/profit', { params: { days } });
    return data?.total || empty;
  } catch (e) {
    console.error('getTotalProfit:', e);
    return empty;
  }
};

export const getDailyProfit = async (days = 30) => {
  try {
    const { data } = await api.get('/api/reports/profit', { params: { days } });
    return data?.daily || [];
  } catch (e) {
    console.error('getDailyProfit:', e);
    return [];
  }
};

export const getMonthlyProfit = async (year = new Date().getFullYear()) => {
  try {
    const { data } = await api.get('/api/reports/profit', { params: { year } });
    return data?.monthly || [];
  } catch (e) {
    console.error('getMonthlyProfit:', e);
    return [];
  }
};

export const getProductProfit = async () => {
  try {
    const { data } = await api.get('/api/reports/profit');
    return data?.byProduct || [];
  } catch (e) {
    console.error('getProductProfit:', e);
    return [];
  }
};

export const getCategoryProfit = async () => {
  try {
    const { data } = await api.get('/api/reports/profit');
    return data?.byCategory || [];
  } catch (e) {
    console.error('getCategoryProfit:', e);
    return [];
  }
};
```

---

## 3) الدوال التي تبقى stubs (غير مستخدمة في صفحات التقارير)

هذه لا تحتاج تعديلًا الآن لأن الصفحات المرفقة لا تستدعيها:

`getAccounts` · `getTransactions` · `getDailySales` · `getMonthlySales` ·
`getYearlySales` · `getTopCustomers` · `getTopProducts` · `getSalesByCategory` ·
`getCustomerStatement` · `getSupplierStatement` · `getSettings`

إن استخدمتها صفحة أخرى، أرسل اسم الصفحة وسأضيف لها endpoint بنفس النمط.

---

## 4) الأشكال المتوقعة (للمراجعة)

| الدالة | تُرجع |
|---|---|
| `getReturnStats` | `{ total, totalValue, byType:{sales_return,purchase_return}, byStatus, reasons }` |
| `getReturnsByPeriod` | `[{ return_number, type, customer_name, supplier_name, total, reason, status, date }]` |
| `getReturnsByMonth` | `[{ month, count, total, salesReturn, purchaseReturn }]` |
| `getReturnReasons` | `[{ reason, count, total, salesReturnCount, purchaseReturnCount }]` |
| `getInvoiceStats` | `{ total, totalValue, totalPaid, totalRemaining, byStatus, byMonth }` |
| `getInvoicesByPeriod` | `[{ invoice_number, party_name, total, paid, remaining, status, date, items_count }]` |
| `getInvoicesByMonth` | `[{ month, count, total, paid, remaining }]` |
| `getCustomerStats` | `{ totalCustomers, activeCustomers, customerCount, totalRevenue, totalPaid, totalRemaining, invoicesCount, avgSpending }` |
| `getCustomersWithPurchases` | `[{ id, full_name, phone, invoice_count, total_spent, average_invoice, last_purchase }]` |
| `getNewCustomers` | نفس الشكل (بقيم صفرية للفواتير) |
| `getCustomersByRegion` | `[{ region, count }]` |
| `getTotalProfit` | `{ totalRevenue, totalCost, totalProfit, profitMargin }` |
| `getDailyProfit` | `[{ date, revenue, cost, profit, items }]` |
| `getMonthlyProfit` | `[{ month, revenue, cost, profit, items }]` |
| `getProductProfit` | `[{ product_name, category, quantity, revenue, cost, profit }]` |
| `getCategoryProfit` | `[{ category, revenue, cost, profit, quantity }]` |

---

## 5) ملاحظات

- `profit` = إيراد المبيعات − تكلفة البيع من `inventory_log.unit_cost`.
  إن كانت بعض الأصناف بلا `unit_cost` تظهر هوامش مرتفعة — مشكلة بيانات لا كود.
- `date` تُعاد نصًا `YYYY-MM-DD` (تم تعديل parser في الخلفية).
- كل المسارات تمر عبر RLS + فلترة المستأجر.
