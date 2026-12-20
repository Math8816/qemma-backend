// ═══════════════════════════════════════════════════════════
//  Page-visit analytics for the Store and Owner sidebars.
//  Tracking is aggregate-only: no user id, IP, or per-visit rows.
// ═══════════════════════════════════════════════════════════

const express = require('express');
const router = express.Router();

const { requireAuth } = require('../middleware/auth');
const servicePool = require('../db-service');
const { getPlatformSettings } = require('../services/platformSettings');

const PLATFORM_TEAM_ROLES = new Set(['dev_assistant', 'support', 'auditor']);
const SCREEN_KEY_RE = /^(store|owner)\.([a-z0-9_]+)$/;
const VISITS_MENU_KEY = 'visits';

function parseScreenKey(raw) {
  const screenKey = String(raw || '').trim();
  const match = SCREEN_KEY_RE.exec(screenKey);
  if (!match || screenKey.length > 100) return null;

  return { screenKey, portal: match[1] };
}

function resolveScope(user, portal) {
  if (portal === 'owner') {
    if (!user.organization_id) return null;
    return {
      tenant_id: null,
      organization_id: String(user.organization_id),
    };
  }

  if (!user.tenant_id) return null;
  return {
    tenant_id: String(user.tenant_id),
    organization_id: user.organization_id ? String(user.organization_id) : null,
  };
}

async function canViewVisits(user) {
  if (!user?.sub) return false;
  if (user.role === 'developer') return true;
  if (!PLATFORM_TEAM_ROLES.has(user.role)) return false;

  const settings = await getPlatformSettings();
  const visible = settings?.teamRolePermissions?.[user.role]?.visible;
  return Array.isArray(visible) && visible.includes(VISITS_MENU_KEY);
}

// POST /api/analytics/screen-open — count one screen open
router.post('/screen-open', requireAuth, async (req, res) => {
  try {
    const parsed = parseScreenKey(req.body?.screen_key);
    if (!parsed) {
      return res.status(400).json({ ok: false, error: 'invalid_screen_key' });
    }

    const scope = resolveScope(req.user, parsed.portal);
    if (!scope) {
      return res.status(400).json({ ok: false, error: 'analytics_scope_required' });
    }

    await servicePool.query(
      `INSERT INTO public.analytics_visits
         (tenant_id, organization_id, screen_key, day_date, open_count, total_seconds)
       VALUES ($1, $2, $3, CURRENT_DATE, 1, 0)
       ON CONFLICT (tenant_id, organization_id, screen_key, day_date)
       DO UPDATE SET open_count = public.analytics_visits.open_count + 1`,
      [scope.tenant_id, scope.organization_id, parsed.screenKey]
    );

    return res.json({ ok: true });
  } catch (err) {
    console.error('POST /api/analytics/screen-open error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// POST /api/analytics/screen-time — add visible seconds to a screen
router.post('/screen-time', requireAuth, async (req, res) => {
  try {
    const parsed = parseScreenKey(req.body?.screen_key);
    if (!parsed) {
      return res.status(400).json({ ok: false, error: 'invalid_screen_key' });
    }

    const scope = resolveScope(req.user, parsed.portal);
    if (!scope) {
      return res.status(400).json({ ok: false, error: 'analytics_scope_required' });
    }

    const rawSeconds = Number(req.body?.seconds);
    const seconds = Number.isFinite(rawSeconds)
      ? Math.min(86400, Math.max(0, Math.floor(rawSeconds)))
      : 0;
    if (seconds <= 0) return res.json({ ok: true });

    await servicePool.query(
      `INSERT INTO public.analytics_visits
         (tenant_id, organization_id, screen_key, day_date, open_count, total_seconds)
       VALUES ($1, $2, $3, CURRENT_DATE, 0, $4)
       ON CONFLICT (tenant_id, organization_id, screen_key, day_date)
       DO UPDATE SET total_seconds = public.analytics_visits.total_seconds + EXCLUDED.total_seconds`,
      [scope.tenant_id, scope.organization_id, parsed.screenKey, seconds]
    );

    return res.json({ ok: true });
  } catch (err) {
    console.error('POST /api/analytics/screen-time error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// GET /api/analytics/visits — developer / granted admin-team members only
router.get('/visits', requireAuth, async (req, res) => {
  try {
    if (!(await canViewVisits(req.user))) {
      return res.status(403).json({ ok: false, error: 'forbidden' });
    }

    const { from, to, portal } = req.query || {};
    if (portal && !['store', 'owner'].includes(portal)) {
      return res.status(400).json({ ok: false, error: 'invalid_portal' });
    }

    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    if (from && !dateRe.test(String(from))) {
      return res.status(400).json({ ok: false, error: 'invalid_from_date' });
    }
    if (to && !dateRe.test(String(to))) {
      return res.status(400).json({ ok: false, error: 'invalid_to_date' });
    }

    const params = [];
    const where = [];

    if (from) {
      params.push(from);
      where.push(`day_date >= $${params.length}::date`);
    }
    if (to) {
      params.push(to);
      where.push(`day_date <= $${params.length}::date`);
    }
    if (portal) {
      params.push(`${portal}.%`);
      where.push(`screen_key LIKE $${params.length}`);
    }

    const { rows } = await servicePool.query(
      `SELECT screen_key,
              SUM(open_count)::bigint AS open_count,
              SUM(total_seconds)::bigint AS total_seconds
         FROM public.analytics_visits
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        GROUP BY screen_key
        ORDER BY open_count DESC, total_seconds DESC`,
      params
    );

    return res.json({
      ok: true,
      data: rows.map((row) => ({
        screen_key: row.screen_key,
        open_count: Number(row.open_count) || 0,
        total_seconds: Number(row.total_seconds) || 0,
      })),
    });
  } catch (err) {
    console.error('GET /api/analytics/visits error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;
