// ═══════════════════════════════════════════════
//  src/routes/salesInvoices.js
//  فواتير المبيعات + الأصناف + Ledger + Stock
//  ✅ inventory_log = المصدر الوحيد
// ═══════════════════════════════════════════════

const express = require('express');
const pool = require('../db');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { recordMovement } = require('../services/inventorySync');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { notifyAdmins } = require('../services/notificationService');
const { computeTotals, money } = require('../utils/money');

const router = express.Router();
router.use(auditMiddleware);

// ═══════════════════════════════════════════════
//  GET /api/sales-invoices/rls/list
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const { customer_id, status, start_date, end_date, limit = 200 } = req.query;

    let where = 'WHERE 1=1';
    const params = [];

    if (customer_id) {
      params.push(customer_id);
      where += ` AND si.customer_id = $${params.length}`;
    }
    if (status) {
      params.push(status);
      where += ` AND si.status = $${params.length}`;
    }
    if (start_date) {
      params.push(start_date);
      where += ` AND si.date >= $${params.length}`;
    }
    if (end_date) {
      params.push(end_date);
      where += ` AND si.date <= $${params.length}`;
    }

    params.push(Math.min(parseInt(limit) || 200, 500));

    const result = await queryAsUser(
      user,
      `SELECT 
         si.*,
         COALESCE(
           (SELECT json_agg(sii ORDER BY sii.created_at)
            FROM sales_invoice_items sii
            WHERE sii.invoice_id = si.id),
           '[]'::json
         ) AS sales_invoice_items
       FROM sales_invoices si
       ${where}
       ORDER BY si.created_at DESC
       LIMIT $${params.length}`,
      params
    );

    res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /sales-invoices/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/sales-invoices/rls/:id
// ═══════════════════════════════════════════════
router.get('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const result = await queryAsUser(
      user,
      `SELECT 
         si.*,
         COALESCE(
           (SELECT json_agg(sii ORDER BY sii.created_at)
            FROM sales_invoice_items sii
            WHERE sii.invoice_id = si.id),
           '[]'::json
         ) AS sales_invoice_items
       FROM sales_invoices si
       WHERE si.id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Invoice not found or access denied' });
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('GET /sales-invoices/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/sales-invoices/rls
//  إنشاء فاتورة كاملة: invoice + items + stock + ledger
// ═══════════════════════════════════════════════
router.post('/rls', optionalAuth, idempotencyMiddleware, async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const {
      invoice_number,
      customer_id, customer_name, customer_phone, sales_rep_id,
      price_type, previous_balance,
      discount = 0, tax = 0,
      paid = 0,
      date, notes,
      items = [],
    } = req.body;

    if (!invoice_number) {
      return res.status(400).json({ ok: false, error: 'invoice_number is required' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ ok: false, error: 'items are required' });
    }

    // ✅ الإجماليات تُحسب على الخادم من البنود — لا تُقبل من العميل
    let totals;
    try {
      totals = computeTotals(items, { discount, tax, paid });
    } catch (calcErr) {
      return res.status(calcErr.statusCode || 400).json({
        ok: false,
        error: calcErr.code || 'invalid_invoice',
        message: calcErr.message,
      });
    }
    const { subtotal, total, paid: paidAmount, remaining } = totals;

    // جلب اسم الموظف
  const empRes = await pool.query(
    `SELECT full_name FROM users WHERE id = $1`,
    [user.sub]
  );
  const employeeName = empRes.rows[0]?.full_name || user.email || null;

    // ═══════════════════════════════════════════════════════
    //  🔐 session vars لتفعيل RLS
    // ═══════════════════════════════════════════════════════
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    if (tenantId) {
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    }

    // ─── 1. sales_invoices ───
    const invResult = await client.query(
      `INSERT INTO sales_invoices
        (invoice_number, customer_id, customer_name, customer_phone,
         sales_rep_id,employee_id, employee_name, price_type, previous_balance,
         subtotal, discount, tax, total, paid, remaining,
         date, notes, tenant_id, organization_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       RETURNING *`,
      [
        invoice_number,
        customer_id || null,
        customer_name || null,
        customer_phone || null,
        sales_rep_id || null,
        user.sub,
        employeeName,
        price_type || 'retail',
        money(previous_balance),
        totals.subtotal,
        totals.discount,
        totals.tax,
        totals.total,
        totals.paid,
        totals.remaining,
        date || new Date().toISOString().split('T')[0],
        notes || null,
        tenantId,
        user.organization_id || null,
      ]
    );
    const invoice = invResult.rows[0];
    const invoiceId = invoice.id;

    // ─── 2. sales_invoice_items ───
    for (const item of items) {
      // جلب اسم الوحدة إن لم يُمرر
      let uName = item.unit_name;
      if (!uName && item.unit_id) {
        const uRes = await client.query(`SELECT name FROM units WHERE id = $1`, [item.unit_id]);
        uName = uRes.rows[0]?.name || null;
      }
      await client.query(
        `INSERT INTO sales_invoice_items
          (invoice_id, product_id, product_name, quantity, price, total,
           unit_id, unit_name, tenant_id, organization_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          invoiceId,
          item.product_id || null,
          item.product_name || null,
          Number(item.quantity) || 0,
          money(item.price),
          money((Number(item.quantity) || 0) * (Number(item.price) || 0)),
          item.unit_id || null,
          uName,
          tenantId,
          user.organization_id || null,
        ]
      );
    }

    // ─── 3. تسجيل حركة المخزون ───
    // ✅ inventory_log = المصدر الوحيد
    // ✅ stock + product_units يُزامنان تلقائياً
    for (const item of items) {
      if (!item.product_id || !item.unit_id) continue;

      await recordMovement(client, {
        tenantId,
        organizationId: user.organization_id || null,
        productId: item.product_id,
        productName: item.product_name,
        unitId: item.unit_id,
        changeAmount: -Number(item.quantity || 0),
        entryType: 'sale',
        reason: 'فاتورة مبيعات',
        referenceId: invoiceId,
        referenceNumber: invoice_number,
        unitCost: Number(item.cost || 0),
        createdBy: user.sub,
        createdByName: user.email,
        date: date || new Date().toISOString().split('T')[0],
      });
    }

    // ─── 4. Ledger (قيد مدين على العميل) ───
    if (customer_id && totals.total > 0) {
      await client.query(
        `INSERT INTO ledger_entries
          (tenant_id, organization_id, account_id, account_type,
           entry_type, reference_id, reference_number,
           debit, credit, description, entry_date, metadata)
         VALUES ($1,$2,$3,'customer','invoice',$4,$5,$6,0,$7,$8,$9)`,
        [
          tenantId,
          user.organization_id || null,
          customer_id,
          invoiceId,
          invoice_number,
          totals.total,
          `فاتورة مبيعات ${invoice_number}`,
          date || new Date().toISOString().split('T')[0],
          JSON.stringify({ invoice_number }),
        ]
      );
    }

    // ─── 5. Ledger (قيد payment إذا paid > 0) ───
    if (customer_id && totals.paid > 0) {
      await client.query(
        `INSERT INTO ledger_entries
          (tenant_id, organization_id, account_id, account_type,
           entry_type, reference_id, reference_number,
           debit, credit, description, entry_date, metadata)
         VALUES ($1,$2,$3,'customer','payment',$4,$5,0,$6,$7,$8,$9)`,
        [
          tenantId,
          user.organization_id || null,
          customer_id,
          invoiceId,
          invoice_number,
          totals.paid,
          `دفعة فاتورة ${invoice_number}`,
          date || new Date().toISOString().split('T')[0],
          JSON.stringify({
            payment_type: 'invoice_payment',
            invoice_number,
          }),
        ]
      );
    }

    // ─── 6. تحديث cache (مرة واحدة للفاتورة والدفعة) ───
    if (customer_id && (totals.total > 0 || totals.paid > 0)) {
      await client.query(
        `UPDATE customers c
         SET balance = COALESCE(
           (SELECT COALESCE(SUM(debit),0) - COALESCE(SUM(credit),0)
            FROM ledger_entries
            WHERE tenant_id = $1 AND account_id = $2 AND account_type = 'customer'),
           0
         ), updated_at = NOW()
         WHERE id = $2 AND tenant_id = $1`,
        [tenantId, customer_id]
      );
    }

    await client.query('COMMIT');

    await req.audit({
      action: 'create',
      tableName: 'sales_invoices',
      recordId: invoiceId,
      newData: invoice,
    });

    // 🔔 إشعار لمديري المحل
    try {
      await notifyAdmins({
        tenantId,
        organizationId: user.organization_id || null,
        title: '✅ فاتورة مبيعات جديدة',
        message: `${invoice_number} — ${totals.total.toFixed(3)} ر.ع${customer_name ? ` — ${customer_name}` : ''}`,
        type: 'success',
        link: '/store/sales',
      });
    } catch (notifErr) {
      console.warn('⚠️ Notification failed (non-fatal):', notifErr.message);
    }

    res.status(201).json({ ok: true, data: invoice });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('POST /sales-invoices/rls error:', err.message);
    if (err.code === '23505') {
      return res.status(409).json({ ok: false, error: 'Invoice number already exists' });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/sales-invoices/rls/:id
// ═══════════════════════════════════════════════
router.put('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const allowed = ['status', 'paid', 'notes'];
    const updates = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) updates[k] = req.body[k];
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ ok: false, error: 'No valid fields to update' });
    }

    // ✅ الدفعة تُعاد حسابها مع المتبقي — ولا يُقبل remaining من العميل
    if (updates.paid !== undefined) {
      const paid = money(updates.paid);
      if (!Number.isFinite(Number(updates.paid)) || paid < 0) {
        return res.status(400).json({ ok: false, error: 'invalid_paid_amount' });
      }

      const current = await queryAsUser(
        user,
        'SELECT total FROM sales_invoices WHERE id = $1',
        [req.params.id]
      );

      if (current.rows.length === 0) {
        return res.status(404).json({ ok: false, error: 'Invoice not found or access denied' });
      }

      const total = money(current.rows[0].total);
      if (paid > total) {
        return res.status(400).json({
          ok: false,
          error: 'paid_exceeds_total',
          message: 'المبلغ المدفوع أكبر من إجمالي الفاتورة',
        });
      }

      updates.paid = paid;
      updates.remaining = money(total - paid);
    }

    const setClause = Object.keys(updates)
      .map((k, i) => `${k} = $${i + 1}`)
      .join(', ');
    const values = Object.values(updates);
    values.push(req.params.id);

    const result = await queryAsUser(
      user,
      `UPDATE sales_invoices
       SET ${setClause}, updated_at = NOW()
       WHERE id = $${values.length}
       RETURNING *`,
      values
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Invoice not found or access denied' });
    }

    await req.audit({
      action: 'update',
      tableName: 'sales_invoices',
      recordId: req.params.id,
      newData: result.rows[0],
    });

    // 🔔 إشعار تحديث
    try {
      await notifyAdmins({
        tenantId: user.tenant_id,
        organizationId: user.organization_id || null,
        title: '📝 تحديث فاتورة مبيعات',
        message: `${result.rows[0].invoice_number} — ${result.rows[0].status || 'updated'}`,
        type: 'info',
        link: '/store/sales',
      });
    } catch (notifErr) {
      console.warn('⚠️ Notification failed (non-fatal):', notifErr.message);
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('PUT /sales-invoices/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  DELETE /api/sales-invoices/rls/:id
// ═══════════════════════════════════════════════
router.delete('/rls/:id', optionalAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    if (user.tenant_id) {
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [user.tenant_id]);
    }

    // احذف الأصناف أولاً
    await client.query(`DELETE FROM sales_invoice_items WHERE invoice_id = $1`, [req.params.id]);

    const result = await client.query(
      `DELETE FROM sales_invoices WHERE id = $1 RETURNING *`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'Invoice not found or access denied' });
    }

    await client.query('COMMIT');

    await req.audit({
      action: 'delete',
      tableName: 'sales_invoices',
      recordId: req.params.id,
      oldData: result.rows[0],
    });

    res.json({ ok: true, deleted: result.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('DELETE /sales-invoices/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

module.exports = router;