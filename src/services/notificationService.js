// src/services/notificationService.js
// ═══════════════════════════════════════════════════════════
//  🔔 Notification Service — Backend Only
//  ✅ إنشاء إشعار + إرسال فوري عبر WebSocket
// ═══════════════════════════════════════════════════════════

const pool = require('../db-service');
const { emitToUser } = require('../realtime/socket');

/**
 * إنشاء إشعار وإرساله فوراً عبر WebSocket
 *
 * @param {Object} params
 * @param {string} params.userId - معرف المستخدم المستقبِل
 * @param {string} params.tenantId - معرف المحل
 * @param {string} [params.organizationId] - معرف المؤسسة (اختياري)
 * @param {string} params.title - عنوان الإشعار
 * @param {string} params.message - نص الإشعار
 * @param {string} [params.type='info'] - النوع: info | warning | success | error
 * @param {string} [params.link] - رابط للانتقال
 * @param {Object} [params.client] - PostgreSQL client (للاستخدام داخل transactions)
 */
async function createNotification({
  userId,
  tenantId,
  organizationId = null,
  title,
  message,
  type = 'info',
  link = null,
  client = null,
}) {
  // ─── تحقق من البيانات ───
  if (!userId) throw new Error('userId is required');
  if (!tenantId) throw new Error('tenantId is required');
  if (!title) throw new Error('title is required');

  const db = client || pool;

  try {
    const result = await db.query(
      `INSERT INTO notifications
        (user_id, tenant_id, organization_id, title, message, type, link)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [userId, tenantId, organizationId, title, message, type, link]
    );

    const notification = result.rows[0];

    // ⚡ إرسال فوري عبر WebSocket
    try {
      emitToUser(userId, 'notification:new', notification);
      console.log(`🔔 Notification sent to ${userId}: ${title}`);
    } catch (socketErr) {
      console.warn('⚠️ WebSocket emit failed (non-fatal):', socketErr.message);
    }

    return notification;
  } catch (err) {
    console.error('❌ createNotification error:', err.message);
    throw err;
  }
}

/**
 * إنشاء إشعار لكل المديرين في المحل
 *
 * @param {Object} params - نفس createNotification (بدون userId)
 */
async function notifyAdmins({
  tenantId,
  organizationId = null,
  title,
  message,
  type = 'info',
  link = null,
  client = null,
}) {
  const db = client || pool;

  const adminsResult = await db.query(
    `SELECT id FROM users
     WHERE tenant_id = $1
       AND role IN ('store_admin', 'store_manager')
       AND is_active = true`,
    [tenantId]
  );

  const notifications = [];
  for (const admin of adminsResult.rows) {
    try {
      const notif = await createNotification({
        userId: admin.id,
        tenantId,
        organizationId,
        title,
        message,
        type,
        link,
        client,
      });
      notifications.push(notif);
    } catch (err) {
      console.error(`❌ Failed to notify admin ${admin.id}:`, err.message);
    }
  }

  return notifications;
}

module.exports = {
  createNotification,
  notifyAdmins,
};