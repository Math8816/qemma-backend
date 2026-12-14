-- ═══════════════════════════════════════════════════════════════
--  001_perf_indexes.sql
--  فهارس موجّهة للجداول الأكبر — مبنية على الاستعلامات الفعلية
--  (تقارير · لوحة تحكم · إشعارات · مرتجعات · قائمة مشتريات · تسجيل تجريبي)
--  Idempotent
-- ═══════════════════════════════════════════════════════════════

SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;

-- 1) تقارير الأرباح: sales_invoice_items WHERE tenant_id GROUP BY product_id
CREATE INDEX IF NOT EXISTS idx_sales_items_tenant_product
  ON public.sales_invoice_items USING btree (tenant_id, product_id)
  INCLUDE (total, quantity);

-- 2) تقارير الأرباح اليومية/الشهرية: inventory_log WHERE tenant_id AND entry_type='sale' AND date ...
CREATE INDEX IF NOT EXISTS idx_inventory_tenant_entry_date
  ON public.inventory_log USING btree (tenant_id, entry_type, date);

-- 3) تقرير الأرباح حسب المنتج
CREATE INDEX IF NOT EXISTS idx_inventory_tenant_entry_product
  ON public.inventory_log USING btree (tenant_id, entry_type, product_id)
  INCLUDE (change_amount, unit_cost);

-- 4) تقارير/قوائم الفواتير بالتاريخ
CREATE INDEX IF NOT EXISTS idx_sales_invoices_tenant_date
  ON public.sales_invoices USING btree (tenant_id, date DESC);

-- 5) لوحة التحكم: أعلى المنتجات مبيعًا حسب المنظمة
CREATE INDEX IF NOT EXISTS idx_sales_invoices_organization
  ON public.sales_invoices USING btree (organization_id);

-- 6) قائمة فواتير الشراء
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_tenant_date
  ON public.purchase_invoices USING btree (tenant_id, date DESC);

-- 7) الإشعارات: WHERE user_id=$1 ORDER BY created_at DESC (يحل محل فهرس user_id المفرد)
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON public.notifications USING btree (user_id, created_at DESC);
DROP INDEX IF EXISTS public.idx_notifications_user;

-- 8) المرتجعات: البحث حسب الفاتورة
CREATE INDEX IF NOT EXISTS idx_returns_invoice
  ON public.returns USING btree (invoice_id);
CREATE INDEX IF NOT EXISTS idx_returns_purchase_invoice
  ON public.returns USING btree (purchase_invoice_id);

-- 9) تسجيل دخول التجربة: WHERE email=$1
CREATE INDEX IF NOT EXISTS idx_trial_signups_email
  ON public.trial_signups USING btree (email);
