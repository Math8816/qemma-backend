// src/api/store/index.js
// ═══════════════════════════════════════════════════════════
//  📤 Store API — نقطة استيراد موحدة
//  ✅ تقارير المرتجعات/الفواتير/العملاء/الأرباح مرتبطة بالخادم
// ═══════════════════════════════════════════════════════════

import { api } from '../api';

// ─────────── Helper ───────────
export { getCurrentUserWithRole } from './_user';

// ─────────── CRUD Modules (كلها Backend Only) ───────────
export {
  getProducts,
  getProductById,
  addProduct,
  updateProduct,
  deleteProduct,
} from './products';

export {
  getCategories,
  getActiveCategories,
  addCategory,
  updateCategory,
  deleteCategory,
} from './categories';

export {
  getCompanies,
  getActiveCompanies,
  addCompany,
  updateCompany,
  deleteCompany,
} from './companies';

export {
  getUnits,
  getActiveUnits,
  addUnit,
  updateUnit,
  deleteUnit,
} from './units';

export {
  getCustomers,
  getCustomerById,
  addCustomer,
  updateCustomer,
  deleteCustomer,
} from './customers';

export {
  getSuppliers,
  getSupplierById,
  addSupplier,
  updateSupplier,
  deleteSupplier,
} from './suppliers';

export {
  getSalesReps,
  getActiveSalesReps,
  getSalesRepById,
  addSalesRep,
  updateSalesRep,
  deleteSalesRep,
} from './salesReps';

export {
  getProductUnits,
  getProductUnitsByProduct,
  addProductUnit,
  updateProductUnit,
  deleteProductUnit,
  generateUniqueBarcode,
} from './productUnits';

export {
  getSalesInvoices,
  getSalesInvoiceById,
  createSalesInvoice,
  updateSalesInvoice,
  deleteSalesInvoice,
} from './salesInvoices';

export {
  getPurchaseInvoices,
  getPurchaseInvoiceById,
  createPurchaseInvoice,
  updatePurchaseInvoice,
  deletePurchaseInvoice,
} from './purchaseInvoices';

export {
  getReturns,
  getReturnById,
  createReturn,
  updateReturn,
  updateReturnStatus,
  deleteReturn,
} from './returns';

export {
  getCurrentInventory,
  getLowStockProducts,
  getInventoryLog,
  getInventoryMovements,
  addInventoryLog,
  getInventoryValue,
  getSlowMovingProducts,
} from './inventory';

// ═══════════════════════════════════════════════════════════
//  📊 Reports — Backend Only (/api/reports/*)
// ═══════════════════════════════════════════════════════════

const reportGet = async (path, params, fallback) => {
  try {
    const { data } = await api.get(path, { params });
    return data ?? fallback;
  } catch (error) {
    console.error(`❌ GET ${path}:`, error);
    return fallback;
  }
};

// ─────────── Returns ───────────
const RETURN_STATS_EMPTY = {
  total: 0,
  totalValue: 0,
  byType: {},
  byStatus: {},
  reasons: {},
};

export const getReturnStats = async (days = 30) => {
  const data = await reportGet('/api/reports/returns', { days }, null);
  return data?.stats || RETURN_STATS_EMPTY;
};

export const getReturnsByPeriod = async (days = 30) => {
  const data = await reportGet('/api/reports/returns', { days }, null);
  return data?.returns || [];
};

export const getReturnsByMonth = async (year = new Date().getFullYear()) => {
  const data = await reportGet('/api/reports/returns', { year }, null);
  return data?.monthly || [];
};

export const getReturnReasons = async (days = 30) => {
  const data = await reportGet('/api/reports/returns', { days }, null);
  return data?.reasons || [];
};

// ─────────── Invoices (Sales) ───────────
const INVOICE_STATS_EMPTY = {
  total: 0,
  totalValue: 0,
  totalPaid: 0,
  totalRemaining: 0,
  byStatus: {},
  byMonth: [],
};

export const getInvoiceStats = async (days = 30) => {
  const data = await reportGet('/api/reports/invoices', { type: 'sales', days }, null);
  return data?.stats || INVOICE_STATS_EMPTY;
};

export const getInvoicesByPeriod = async (days = 30) => {
  const data = await reportGet('/api/reports/invoices', { type: 'sales', days }, null);
  return data?.invoices || [];
};

export const getInvoicesByMonth = async (year = new Date().getFullYear()) => {
  const data = await reportGet('/api/reports/invoices', { type: 'sales', year }, null);
  return data?.monthly || [];
};

// ─────────── Invoices (Purchases) ───────────
export const getPurchaseInvoiceStats = async (days = 30) => {
  const data = await reportGet('/api/reports/invoices', { type: 'purchase', days }, null);
  return data?.stats || INVOICE_STATS_EMPTY;
};

export const getPurchaseInvoicesReport = async (days = 30) => {
  const data = await reportGet('/api/reports/invoices', { type: 'purchase', days }, null);
  return data?.invoices || [];
};

// ─────────── Customers ───────────
const CUSTOMER_STATS_EMPTY = {
  totalCustomers: 0,
  activeCustomers: 0,
  customerCount: 0,
  totalRevenue: 0,
  totalPaid: 0,
  totalRemaining: 0,
  invoicesCount: 0,
  avgSpending: 0,
};

export const getCustomerStats = async (days = 30) => {
  const data = await reportGet('/api/reports/customers', { days }, null);
  return data?.stats || CUSTOMER_STATS_EMPTY;
};

export const getCustomersWithPurchases = async () => {
  const data = await reportGet('/api/reports/customers', {}, null);
  return data?.customers || [];
};

export const getNewCustomers = async (days = 30) => {
  const data = await reportGet('/api/reports/customers', { days }, null);
  return data?.newCustomers || [];
};

export const getCustomersByRegion = async () => {
  const data = await reportGet('/api/reports/customers', {}, null);
  return data?.regions || [];
};

// ─────────── Profit ───────────
const PROFIT_TOTAL_EMPTY = {
  totalRevenue: 0,
  totalCost: 0,
  totalProfit: 0,
  profitMargin: 0,
};

export const getTotalProfit = async (days = 30) => {
  const data = await reportGet('/api/reports/profit', { days }, null);
  return data?.total || PROFIT_TOTAL_EMPTY;
};

export const getDailyProfit = async (days = 30) => {
  const data = await reportGet('/api/reports/profit', { days }, null);
  return data?.daily || [];
};

export const getMonthlyProfit = async (year = new Date().getFullYear()) => {
  const data = await reportGet('/api/reports/profit', { year }, null);
  return data?.monthly || [];
};

export const getProductProfit = async () => {
  const data = await reportGet('/api/reports/profit', {}, null);
  return data?.byProduct || [];
};

export const getCategoryProfit = async () => {
  const data = await reportGet('/api/reports/profit', {}, null);
  return data?.byCategory || [];
};

// ═══════════════════════════════════════════════════════════
//  ⏳ Stubs — لم تُحوَّل بعد (غير مستخدمة في صفحات التقارير)
// ═══════════════════════════════════════════════════════════

// ─────────── Accounts ───────────
export const getAccounts = async () => {
  console.warn('⚠️ getAccounts stub — لم يُحوَّل بعد');
  return [];
};
export const addAccount = async () => {
  throw new Error('addAccount not migrated yet');
};
export const updateAccount = async () => {
  throw new Error('updateAccount not migrated yet');
};
export const deleteAccount = async () => {
  throw new Error('deleteAccount not migrated yet');
};

// ─────────── Transactions ───────────
export const getTransactions = async () => {
  console.warn('⚠️ getTransactions stub');
  return [];
};
export const addTransaction = async () => {
  throw new Error('addTransaction not migrated yet');
};

// ─────────── Sales Reports (غير مستخدمة حاليًا) ───────────
export const getDailySales = async () => {
  console.warn('⚠️ getDailySales stub');
  return [];
};
export const getMonthlySales = async () => {
  console.warn('⚠️ getMonthlySales stub');
  return [];
};
export const getYearlySales = async () => {
  console.warn('⚠️ getYearlySales stub');
  return [];
};
export const getTopCustomers = async () => {
  console.warn('⚠️ getTopCustomers stub');
  return [];
};
export const getTopProducts = async () => {
  console.warn('⚠️ getTopProducts stub');
  return [];
};
export const getSalesByCategory = async () => {
  console.warn('⚠️ getSalesByCategory stub');
  return [];
};

// ─────────── Statements ───────────
export const getCustomerStatement = async () => ({
  statement: [],
  summary: {
    totalDebit: 0,
    totalCredit: 0,
    balance: 0,
    totalInvoices: 0,
    totalPayments: 0,
  },
});
export const getSupplierStatement = async () => ({
  statement: [],
  summary: {
    totalDebit: 0,
    totalCredit: 0,
    balance: 0,
    totalInvoices: 0,
    totalPayments: 0,
  },
});

// ─────────── Settings ───────────
export const getSettings = async () => {
  console.warn('⚠️ getSettings stub');
  return [];
};

// ═══════════════════════════════════════════════════════════
//  🌐 Offline Helpers — Real implementations
// ═══════════════════════════════════════════════════════════

import { getProducts as _getProducts } from './products';
import { getCustomers as _getCustomers } from './customers';
import { getSuppliers as _getSuppliers } from './suppliers';
import { syncInventoryFromServer as _syncInventoryFromServer } from '../syncApi';
import { offlineStorage } from '../../services/offlineStorage';

// ─── syncInventoryFromServer (Real) ───
export const syncInventoryFromServer = async () => {
  return await _syncInventoryFromServer();
};

// ─── getProductsWithOffline ───
export const getProductsWithOffline = async () => {
  try {
    if (!navigator.onLine) {
      const localProducts = await offlineStorage.getLocalProducts();
      return localProducts || [];
    }
    return await _getProducts();
  } catch (error) {
    console.error('❌ getProductsWithOffline:', error);
    const localProducts = await offlineStorage.getLocalProducts();
    return localProducts || [];
  }
};

// ─── getCustomersWithOffline ───
export const getCustomersWithOffline = async () => {
  try {
    if (!navigator.onLine) {
      const local = await offlineStorage.getLocalCustomers();
      return local || [];
    }
    return await _getCustomers();
  } catch (error) {
    console.error('❌ getCustomersWithOffline:', error);
    const local = await offlineStorage.getLocalCustomers();
    return local || [];
  }
};

// ─── getSuppliersWithOffline ───
export const getSuppliersWithOffline = async () => {
  try {
    if (!navigator.onLine) {
      const local = await offlineStorage.getLocalSuppliers();
      return local || [];
    }
    return await _getSuppliers();
  } catch (error) {
    console.error('❌ getSuppliersWithOffline:', error);
    const local = await offlineStorage.getLocalSuppliers();
    return local || [];
  }
};

// ─── getOfflineStatus (Real) ───
export const getOfflineStatus = async () => {
  try {
    const [pendingInvoices, pendingReturns, pendingPayments] = await Promise.all([
      offlineStorage.getPendingInvoices(),
      offlineStorage.getPendingReturns(),
      offlineStorage.getPendingPayments(),
    ]);

    const totalPending =
      (pendingInvoices?.length || 0) +
      (pendingReturns?.length || 0) +
      (pendingPayments?.length || 0);

    return {
      pendingInvoices: pendingInvoices?.length || 0,
      pendingReturns: pendingReturns?.length || 0,
      pendingPayments: pendingPayments?.length || 0,
      totalPending,
      isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    };
  } catch (error) {
    console.error('❌ getOfflineStatus:', error);
    return {
      pendingInvoices: 0,
      pendingReturns: 0,
      pendingPayments: 0,
      totalPending: 0,
      isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    };
  }
};

// ─── stubs للمهام الثقيلة (نادرة الاستخدام) ───
export const updateInventoryOffline = async () => {
  throw new Error('updateInventoryOffline not migrated yet');
};
export const saveLocalProduct = async () => {
  throw new Error('saveLocalProduct not migrated yet');
};
