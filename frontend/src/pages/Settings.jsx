// src/components/store/Settings.jsx
// ═══════════════════════════════════════════════════════════
//  ⚙️ إعدادات النظام
// ═══════════════════════════════════════════════════════════

import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Typography,
  Grid,
  Paper,
  TextField,
  Button,
  Tabs,
  Tab,
  Divider,
  Switch,
  FormControlLabel,
  CircularProgress,
  InputAdornment,
  Avatar,
} from '@mui/material';
import {
  Store,
  Phone,
  Email,
  LocationOn,
  AttachMoney,
  Percent,
  Print,
  Notifications,
  Security,
  Backup,
  Save,
  Refresh,
  PhotoCamera,
  Home,
  AdminPanelSettings,
} from '@mui/icons-material';

import { useAuth } from '../../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { useBackup } from '../../context/BackupContext';
import { uploadImage } from '../../api/storage';
import { api } from '../../api/api';
import toast from 'react-hot-toast';
import { COLORS, buttonSx, inputSx, FONTS } from '../../theme';
import {
  PageBreadcrumbs,
  PageHeader,
  LoadingState,
  InfoBar,
  SectionTitle,
  ConfirmDialog,
  StatusBadge,
} from '../common/ui';

// ═══════════════════════════════════════════════════════════
//  🎯 Default Settings
// ═══════════════════════════════════════════════════════════
const DEFAULT_SETTINGS = {
  store_name: 'متجر تحدي القمة',
  store_phone: '96876609296',
  store_address: 'سلطنة عمان',
  store_email: 'info@qemma.com',
  tax_rate: 5,
  currency: 'OMR',
  currency_symbol: 'ر.ع',
  invoice_header: 'فاتورة مبيعات',
  invoice_footer: 'شكراً لتسوقكم معنا',
  low_stock_alert: true,
  notify_sales: true,
  notify_customers: true,
  notify_email: true,
  auto_backup: true,
  dark_mode: false,
};

// ─── تحويل قيم الإعدادات القادمة من DB ───
const BOOLEAN_KEYS = new Set([
  'low_stock_alert',
  'notify_sales',
  'notify_customers',
  'notify_email',
  'auto_backup',
  'dark_mode',
]);
const NUMBER_KEYS = new Set(['tax_rate']);

const unwrapValue = (raw) =>
  raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw
    ? raw.value
    : raw;

const coerceSettingValue = (key, raw) => {
  const v = unwrapValue(raw);

  if (BOOLEAN_KEYS.has(key)) {
    return v === true || v === 'true' || v === 1 || v === '1';
  }
  if (NUMBER_KEYS.has(key)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return v === null || v === undefined ? '' : v;
};

// القيمة كما تُخزَّن (نص مقروء يدعم text/jsonb)
const serializeSettingValue = (value) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  return value;
};

// ═══════════════════════════════════════════════════════════
//  📄 المكون الرئيسي
// ═══════════════════════════════════════════════════════════
const Settings = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { tenantId } = useAuth();

  // 🛡️ tenant_id آمن — يمنع إرسال 'undefined'/'null' كنص إلى الخادم (سبب 500)
  const rawTenantId =
    tenantId && !['undefined', 'null'].includes(String(tenantId))
      ? tenantId
      : null;

  // 👑 حسابات المنظمة (owner/org_*) بلا tenant_id:
  //    نختار أول محل داخل المنظمة تلقائيًا حتى تعمل الإعدادات
  const [safeTenantId, setSafeTenantId] = useState(rawTenantId);

  useEffect(() => {
    if (rawTenantId) {
      setSafeTenantId(rawTenantId);
      return undefined;
    }

    let alive = true;
    (async () => {
      try {
        const res = await api.get('/api/tenants/rls/list');
        const first = res.data?.data?.[0]?.id || null;
        if (alive) setSafeTenantId(first);
      } catch {
        if (alive) setSafeTenantId(null);
      }
    })();

    return () => {
      alive = false;
    };
  }, [rawTenantId]);
  const {
    createBackup,
    restoreBackup,
    backupStatus,
    lastBackup,
    backupSize,
  } = useBackup();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [tabValue, setTabValue] = useState(0);
  const [tenant, setTenant] = useState({ logo: '' });
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);

  const [resetDialog, setResetDialog] = useState(false);

  // ═══════════════════════════════════════════════════════════
  //  📥 تحميل البيانات
  // ═══════════════════════════════════════════════════════════
  const loadSettings = async () => {
    if (!safeTenantId) {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);

      const [settingsRes, tenantRes] = await Promise.allSettled([
        api.get('/api/generic/settings', {
          params: { tenant_id: safeTenantId, limit: 500 },
        }),
        api.get(`/api/tenants/rls/${safeTenantId}`),
      ]);

      const settingsData =
        settingsRes.status === 'fulfilled'
          ? settingsRes.value.data?.data || []
          : [];
      const tenantData =
        tenantRes.status === 'fulfilled' ? tenantRes.value.data?.data : null;

      if (settingsData.length > 0) {
        const settingsObj = {};
        settingsData.forEach((item) => {
          settingsObj[item.key] = coerceSettingValue(item.key, item.value);
        });
        setSettings((prev) => ({ ...prev, ...settingsObj }));
      }

      if (tenantData) {
        setTenant({ logo: tenantData.logo || '' });
      }
    } catch (error) {
      console.error('Error loading settings:', error);
      toast.error(t('settings.error_loading'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, [safeTenantId]);

  // ═══════════════════════════════════════════════════════════
  //  🎯 Category Helper
  // ═══════════════════════════════════════════════════════════
  const getCategory = (key) => {
    const categories = {
      store_name: 'general',
      store_phone: 'general',
      store_address: 'general',
      store_email: 'general',
      tax_rate: 'tax',
      currency: 'general',
      currency_symbol: 'general',
      invoice_header: 'printing',
      invoice_footer: 'printing',
      low_stock_alert: 'notifications',
      notify_sales: 'notifications',
      notify_customers: 'notifications',
      notify_email: 'notifications',
      auto_backup: 'general',
      dark_mode: 'general',
    };
    return categories[key] || 'general';
  };

  // ═══════════════════════════════════════════════════════════
  //  💾 حفظ الإعدادات
  // ═══════════════════════════════════════════════════════════
  const saveSettings = async (nextSettings = settings, { silent = false } = {}) => {
    // 🛡️ حماية: قد يُمرَّر حدث React بدل كائن الإعدادات (onClick بدون سهم)
    if (
      nextSettings &&
      typeof nextSettings === 'object' &&
      (nextSettings.nativeEvent || typeof nextSettings.preventDefault === 'function')
    ) {
      nextSettings = settings;
    }
    if (!safeTenantId) {
      toast.error('لم يتم تحميل بيانات المتجر — أعد تسجيل الدخول');
      return false;
    }

    try {
      setSaving(true);

      // 1. جلب الإعدادات الحالية لمعرفة الـ id لكل key
      const existingRes = await api.get('/api/generic/settings', {
        params: { tenant_id: safeTenantId, limit: 500 },
      });
      const existing = existingRes.data?.data || [];
      const existingMap = {};
      existing.forEach((item) => {
        existingMap[item.key] = item.id;
      });

      // 2. Upsert متوازٍ (PUT للموجود · POST للجديد)
      const entries = Object.entries(nextSettings);
      const results = await Promise.allSettled(
        entries.map(([key, value]) => {
          const payload = {
            key,
            value: serializeSettingValue(value),
            description: key.replace(/_/g, ' '),
            category: getCategory(key),
            tenant_id: safeTenantId,
          };

          return existingMap[key]
            ? api.put(`/api/generic/settings/${existingMap[key]}`, payload)
            : api.post('/api/generic/settings', payload);
        })
      );

      const failed = results.filter((r) => r.status === 'rejected');
      if (failed.length > 0) {
        console.error(
          '❌ settings save failures:',
          failed.map((f) => f.reason?.response?.data || f.reason?.message)
        );
        toast.error(
          `❌ ${t('common.error_occurred')} (${entries.length - failed.length}/${entries.length})`
        );
        return false;
      }

      if (!silent) toast.success(t('settings.saved_success'));
      return true;
    } catch (error) {
      console.error('Error saving settings:', error);
      toast.error(`❌ ${t('common.error_occurred')}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  // ═══════════════════════════════════════════════════════════
  //  🖼️ رفع الشعار
  // ═══════════════════════════════════════════════════════════
  const handleLogoUpload = async (event) => {
    const file = event.target.files[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      toast.error(t('settings.invalid_image'));
      return;
    }

    if (file.size > 2 * 1024 * 1024) {
      toast.error(t('settings.image_too_large'));
      return;
    }

    try {
      setUploading(true);
      const imageUrl = await uploadImage(file, 'logos');

      await api.put(`/api/generic/tenants/${safeTenantId}`, {
        logo: imageUrl,
      });

      setTenant((prev) => ({ ...prev, logo: imageUrl }));
      toast.success(t('settings.logo_updated'));
    } catch (error) {
      console.error('Error uploading logo:', error);
      toast.error(`❌ ${t('common.error_occurred')}`);
    } finally {
      setUploading(false);
    }
  };

  // ═══════════════════════════════════════════════════════════
  //  🔄 استعادة الإعدادات الافتراضية
  // ═══════════════════════════════════════════════════════════
  const handleResetConfirmed = async () => {
    const resetValues = {
      ...DEFAULT_SETTINGS,
      currency_symbol: t('common.currency'),
    };

    setSettings(resetValues);
    setResetDialog(false);

    // ✅ إعادة التعيين تُحفظ فعليًا (وليست محلية)
    const ok = await saveSettings(resetValues, { silent: true });
    if (ok) toast.success(t('settings.reset_success'));
    else toast.error(`❌ ${t('common.error_occurred')}`);
  };

  // ═══════════════════════════════════════════════════════════
  //  ⏳ Loading State
  // ═══════════════════════════════════════════════════════════
  if (loading) {
    return <LoadingState variant="full" />;
  }

  // ═══════════════════════════════════════════════════════════
  //  🎨 RENDER
  // ═══════════════════════════════════════════════════════════
  return (
    <Box sx={{ p: { xs: 1.5, sm: 2 } }}>
      <PageBreadcrumbs
        items={[
          {
            label: t('nav.dashboard'),
            path: '/store',
            icon: <Home sx={{ fontSize: 14 }} />,
          },
          { label: t('settings.title') },
        ]}
      />

      {/* ═══════════ HEADER ═══════════ */}
      <PageHeader
        title={`⚙️ ${t('settings.title')}`}
        onRefresh={loadSettings}
        extraActions={
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
            <Button
              variant="outlined"
              onClick={() => setResetDialog(true)}
              sx={buttonSx('secondary')}
            >
              {t('settings.reset_defaults')}
            </Button>
            <Button
              variant="contained"
              startIcon={saving ? <CircularProgress size={16} color="inherit" /> : <Save />}
              onClick={() => saveSettings()}
              disabled={saving}
              sx={buttonSx('primary')}
            >
              {saving ? t('common.saving') : t('settings.save')}
            </Button>
          </Box>
        }
      />

      {/* ═══════════ TABS ═══════════ */}
      <Paper
        sx={{
          borderRadius: '8px',
          border: `1px solid ${COLORS.border.default}`,
          overflow: 'hidden',
        }}
      >
        <Tabs
          value={tabValue}
          onChange={(e, v) => setTabValue(v)}
          variant="scrollable"
          scrollButtons="auto"
          sx={{
            borderBottom: `1px solid ${COLORS.border.subtle}`,
            '& .MuiTab-root': {
              fontWeight: 600,
              fontSize: '13px',
              py: 1.5,
              minHeight: 48,
              textTransform: 'none',
            },
          }}
        >
          <Tab
            icon={<Store sx={{ fontSize: 18 }} />}
            iconPosition="start"
            label={t('settings.tabs.store')}
          />
          <Tab
            icon={<AttachMoney sx={{ fontSize: 18 }} />}
            iconPosition="start"
            label={t('settings.tabs.tax_currency')}
          />
          <Tab
            icon={<Print sx={{ fontSize: 18 }} />}
            iconPosition="start"
            label={t('settings.tabs.printing')}
          />
          <Tab
            icon={<Notifications sx={{ fontSize: 18 }} />}
            iconPosition="start"
            label={t('settings.tabs.notifications')}
          />
          <Tab
            icon={<Security sx={{ fontSize: 18 }} />}
            iconPosition="start"
            label={t('settings.tabs.security')}
          />
          <Tab
            icon={<Backup sx={{ fontSize: 18 }} />}
            iconPosition="start"
            label={t('settings.tabs.backup')}
          />
        </Tabs>

        <Box sx={{ p: { xs: 1.5, sm: 2, md: 3 } }}>
          {/* ═══════════════════════════════════════════════════ */}
          {/* TAB 0: بيانات المحل                                 */}
          {/* ═══════════════════════════════════════════════════ */}
          {tabValue === 0 && (
            <Box>
              <SectionTitle>
                <Store sx={{ fontSize: 16, mr: 1, verticalAlign: 'middle' }} />
                {t('settings.store_info')}
              </SectionTitle>

              <Grid container spacing={2}>
                <Grid size={{ xs: 12, md: 6 }}>
                  <TextField
                    fullWidth
                    label={t('settings.store_name')}
                    value={settings.store_name}
                    onChange={(e) =>
                      setSettings({ ...settings, store_name: e.target.value })
                    }
                    sx={inputSx}
                    slotProps={{
                      input: {
                        startAdornment: (
                          <InputAdornment position="start">
                            <Store sx={{ color: COLORS.text.tertiary, fontSize: 18 }} />
                          </InputAdornment>
                        ),
                      },
                    }}
                  />
                </Grid>

                <Grid size={{ xs: 12, md: 6 }}>
                  <TextField
                    fullWidth
                    label={t('settings.store_phone')}
                    value={settings.store_phone}
                    onChange={(e) =>
                      setSettings({ ...settings, store_phone: e.target.value })
                    }
                    sx={inputSx}
                    slotProps={{
                      input: {
                        startAdornment: (
                          <InputAdornment position="start">
                            <Phone sx={{ color: COLORS.text.tertiary, fontSize: 18 }} />
                          </InputAdornment>
                        ),
                      },
                    }}
                  />
                </Grid>

                <Grid size={{ xs: 12 }}>
                  <TextField
                    fullWidth
                    label={t('settings.store_address')}
                    value={settings.store_address}
                    onChange={(e) =>
                      setSettings({ ...settings, store_address: e.target.value })
                    }
                    sx={inputSx}
                    slotProps={{
                      input: {
                        startAdornment: (
                          <InputAdornment position="start">
                            <LocationOn sx={{ color: COLORS.text.tertiary, fontSize: 18 }} />
                          </InputAdornment>
                        ),
                      },
                    }}
                  />
                </Grid>

                <Grid size={{ xs: 12 }}>
                  <TextField
                    fullWidth
                    label={t('settings.store_email')}
                    type="email"
                    value={settings.store_email}
                    onChange={(e) =>
                      setSettings({ ...settings, store_email: e.target.value })
                    }
                    sx={inputSx}
                    slotProps={{
                      input: {
                        startAdornment: (
                          <InputAdornment position="start">
                            <Email sx={{ color: COLORS.text.tertiary, fontSize: 18 }} />
                          </InputAdornment>
                        ),
                      },
                    }}
                  />
                </Grid>

                {/* ═══ الشعار ═══ */}
                <Grid size={{ xs: 12 }}>
                  <Divider sx={{ my: 2 }} />
                  <SectionTitle underline={false} sx={{ mb: 2, mt: 1 }}>
                    🖼️ {t('settings.store_logo')}
                  </SectionTitle>

                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 3,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Avatar
                      src={tenant?.logo || ''}
                      sx={{
                        width: 120,
                        height: 120,
                        bgcolor: COLORS.bg.subtle,
                        border: `2px dashed ${COLORS.border.default}`,
                        fontSize: '11px',
                        color: COLORS.text.tertiary,
                      }}
                    >
                      {!tenant?.logo && t('settings.no_logo')}
                    </Avatar>

                    <Box>
                      <Button
                        variant="contained"
                        component="label"
                        startIcon={uploading ? <CircularProgress size={16} color="inherit" /> : <PhotoCamera />}
                        disabled={uploading}
                        sx={{
                          ...buttonSx('primary'),
                          mb: 1,
                        }}
                      >
                        {uploading ? t('common.loading') : t('settings.upload_logo')}
                        <input
                          type="file"
                          hidden
                          accept="image/*"
                          onChange={handleLogoUpload}
                        />
                      </Button>
                      <Typography
                        sx={{
                          fontSize: '11px',
                          color: COLORS.text.tertiary,
                          display: 'block',
                        }}
                      >
                        {t('settings.logo_formats')}
                      </Typography>
                    </Box>
                  </Box>
                </Grid>
              </Grid>
            </Box>
          )}

          {/* ═══════════════════════════════════════════════════ */}
          {/* TAB 1: الضرائب والعملة                              */}
          {/* ═══════════════════════════════════════════════════ */}
          {tabValue === 1 && (
            <Box>
              <SectionTitle>
                <AttachMoney sx={{ fontSize: 16, mr: 1, verticalAlign: 'middle' }} />
                {t('settings.tax_currency')}
              </SectionTitle>

              <Grid container spacing={2}>
                <Grid size={{ xs: 12, md: 4 }}>
                  <TextField
                    fullWidth
                    type="number"
                    label={t('settings.tax_rate')}
                    value={settings.tax_rate}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        tax_rate: parseFloat(e.target.value) || 0,
                      })
                    }
                    sx={inputSx}
                    slotProps={{
                      input: {
                        startAdornment: (
                          <InputAdornment position="start">
                            <Percent sx={{ color: COLORS.text.tertiary, fontSize: 18 }} />
                          </InputAdornment>
                        ),
                      },
                    }}
                  />
                </Grid>

                <Grid size={{ xs: 12, md: 4 }}>
                  <TextField
                    fullWidth
                    label={t('settings.currency')}
                    value={settings.currency}
                    onChange={(e) =>
                      setSettings({ ...settings, currency: e.target.value })
                    }
                    placeholder={t('settings.currency_placeholder')}
                    sx={inputSx}
                  />
                </Grid>

                <Grid size={{ xs: 12, md: 4 }}>
                  <TextField
                    fullWidth
                    label={t('settings.currency_symbol')}
                    value={settings.currency_symbol}
                    onChange={(e) =>
                      setSettings({ ...settings, currency_symbol: e.target.value })
                    }
                    placeholder={t('settings.currency_symbol_placeholder')}
                    sx={inputSx}
                  />
                </Grid>
              </Grid>
            </Box>
          )}

          {/* ═══════════════════════════════════════════════════ */}
          {/* TAB 2: الطباعة                                      */}
          {/* ═══════════════════════════════════════════════════ */}
          {tabValue === 2 && (
            <Box>
              <SectionTitle>
                <Print sx={{ fontSize: 16, mr: 1, verticalAlign: 'middle' }} />
                {t('settings.printing')}
              </SectionTitle>

              <Grid container spacing={2}>
                <Grid size={{ xs: 12 }}>
                  <TextField
                    fullWidth
                    label={t('settings.invoice_header')}
                    value={settings.invoice_header}
                    onChange={(e) =>
                      setSettings({ ...settings, invoice_header: e.target.value })
                    }
                    sx={inputSx}
                  />
                </Grid>

                <Grid size={{ xs: 12 }}>
                  <TextField
                    fullWidth
                    label={t('settings.invoice_footer')}
                    value={settings.invoice_footer}
                    onChange={(e) =>
                      setSettings({ ...settings, invoice_footer: e.target.value })
                    }
                    sx={inputSx}
                  />
                </Grid>

                <Grid size={{ xs: 12 }}>
                  <InfoBar variant="info" message={t('settings.printing_hint')} />
                </Grid>
              </Grid>
            </Box>
          )}

          {/* ═══════════════════════════════════════════════════ */}
          {/* TAB 3: الإشعارات                                    */}
          {/* ═══════════════════════════════════════════════════ */}
          {tabValue === 3 && (
            <Box>
              <SectionTitle>
                <Notifications sx={{ fontSize: 16, mr: 1, verticalAlign: 'middle' }} />
                {t('settings.notifications')}
              </SectionTitle>

              <Grid container spacing={2}>
                {[
                  {
                    key: 'low_stock_alert',
                    label: t('settings.low_stock_alert'),
                    desc: t('settings.low_stock_alert_desc'),
                  },
                  {
                    key: 'notify_sales',
                    label: t('settings.notify_sales'),
                    desc: t('settings.notify_sales_desc'),
                  },
                  {
                    key: 'notify_customers',
                    label: t('settings.notify_customers'),
                    desc: t('settings.notify_customers_desc'),
                  },
                  {
                    key: 'notify_email',
                    label: t('settings.notify_email'),
                    desc: t('settings.notify_email_desc'),
                  },
                ].map((item) => (
                  <Grid size={{ xs: 12, md: 6 }} key={item.key}>
                    <Paper
                      sx={{
                        p: 2,
                        borderRadius: '8px',
                        border: `1px solid ${COLORS.border.default}`,
                        height: '100%',
                      }}
                    >
                      <FormControlLabel
                        control={
                          <Switch
                            checked={settings[item.key]}
                            onChange={(e) =>
                              setSettings({
                                ...settings,
                                [item.key]: e.target.checked,
                              })
                            }
                            color="primary"
                          />
                        }
                        label={
                          <Typography
                            sx={{
                              fontSize: '13px',
                              fontWeight: 600,
                              color: COLORS.navy[900],
                            }}
                          >
                            {item.label}
                          </Typography>
                        }
                      />
                      <Typography
                        sx={{
                          fontSize: '11px',
                          color: COLORS.text.tertiary,
                          mt: 0.5,
                          display: 'block',
                        }}
                      >
                        {item.desc}
                      </Typography>
                    </Paper>
                  </Grid>
                ))}
              </Grid>
            </Box>
          )}

          {/* ═══════════════════════════════════════════════════ */}
          {/* TAB 4: الأمان                                       */}
          {/* ═══════════════════════════════════════════════════ */}
          {tabValue === 4 && (
            <Box>
              <SectionTitle>
                <Security sx={{ fontSize: 16, mr: 1, verticalAlign: 'middle' }} />
                {t('settings.security')}
              </SectionTitle>

              <Grid container spacing={2}>
                <Grid size={{ xs: 12, md: 6 }}>
                  <Paper
                    sx={{
                      p: 2.5,
                      borderRadius: '8px',
                      border: `1px solid ${COLORS.border.default}`,
                      height: '100%',
                    }}
                  >
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1,
                        mb: 1.5,
                      }}
                    >
                      <AdminPanelSettings
                        sx={{ fontSize: 20, color: COLORS.navy[800] }}
                      />
                      <Typography
                        sx={{
                          fontSize: '14px',
                          fontWeight: 700,
                          color: COLORS.navy[900],
                        }}
                      >
                        {t('settings.user_permissions')}
                      </Typography>
                    </Box>

                    <Divider sx={{ mb: 1.5 }} />

                    <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', mb: 2 }}>
                      <StatusBadge variant="info" label={t('settings.admin')} size="sm" />
                      <StatusBadge variant="neutral" label={t('settings.employee')} size="sm" />
                      <StatusBadge variant="neutral" label={t('settings.accountant')} size="sm" />
                    </Box>

                    <Button
                      variant="outlined"
                      sx={buttonSx('secondary')}
                      onClick={() => navigate('/store/employees')}
                    >
                      {t('settings.manage_permissions')}
                    </Button>
                  </Paper>
                </Grid>

                <Grid size={{ xs: 12, md: 6 }}>
                  <Paper
                    sx={{
                      p: 2.5,
                      borderRadius: '8px',
                      border: `1px solid ${COLORS.border.default}`,
                      height: '100%',
                    }}
                  >
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1,
                        mb: 1.5,
                      }}
                    >
                      <Security sx={{ fontSize: 20, color: COLORS.navy[800] }} />
                      <Typography
                        sx={{
                          fontSize: '14px',
                          fontWeight: 700,
                          color: COLORS.navy[900],
                        }}
                      >
                        {t('settings.user_session')}
                      </Typography>
                    </Box>

                    <Divider sx={{ mb: 1.5 }} />

                    <Typography
                      sx={{
                        fontSize: '12px',
                        color: COLORS.text.secondary,
                        mb: 2,
                      }}
                    >
                      {t('settings.session_duration')}
                    </Typography>

                    <Button
                      variant="outlined"
                      color="error"
                      sx={buttonSx('danger')}
                      disabled
                      title={t('common.coming_soon') || 'قيد التطوير'}
                    >
                      {t('settings.logout_all')}
                    </Button>
                    <Typography sx={{ fontSize: '11px', color: COLORS.text.tertiary, mt: 1 }}>
                      {t('common.coming_soon') || 'قيد التطوير — يتطلب مسار إدارة الجلسات في الخادم'}
                    </Typography>
                  </Paper>
                </Grid>
              </Grid>
            </Box>
          )}

          {/* ═══════════════════════════════════════════════════ */}
          {/* TAB 5: النسخ الاحتياطي                              */}
          {/* ═══════════════════════════════════════════════════ */}
          {tabValue === 5 && (
            <Box>
              <SectionTitle>
                <Backup sx={{ fontSize: 16, mr: 1, verticalAlign: 'middle' }} />
                {t('settings.backup')}
              </SectionTitle>

              <Grid container spacing={2}>
                {/* ═══ إنشاء نسخة ═══ */}
                <Grid size={{ xs: 12, md: 6 }}>
                  <Paper
                    sx={{
                      p: 2.5,
                      borderRadius: '8px',
                      border: `1px solid ${COLORS.border.default}`,
                      borderTop: `3px solid ${COLORS.status.success.main}`,
                      height: '100%',
                    }}
                  >
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1,
                        mb: 1.5,
                      }}
                    >
                      <Backup sx={{ fontSize: 20, color: COLORS.status.success.main }} />
                      <Typography
                        sx={{
                          fontSize: '14px',
                          fontWeight: 700,
                          color: COLORS.navy[900],
                        }}
                      >
                        {t('settings.auto_backup')}
                      </Typography>
                    </Box>

                    <Divider sx={{ mb: 1.5 }} />

                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.auto_backup}
                          onChange={(e) =>
                            setSettings({ ...settings, auto_backup: e.target.checked })
                          }
                          color="primary"
                        />
                      }
                      label={
                        <Typography sx={{ fontSize: '13px', color: COLORS.navy[900] }}>
                          {t('settings.enable_auto_backup')}
                        </Typography>
                      }
                    />

                    <Typography
                      sx={{
                        fontSize: '11px',
                        color: COLORS.text.tertiary,
                        mt: 0.5,
                        display: 'block',
                        mb: 2,
                      }}
                    >
                      {t('settings.auto_backup_desc')}
                    </Typography>

                    <Button
                      variant="contained"
                      onClick={async () => {
                        if (backupStatus === 'backing-up') return;
                        await createBackup();
                      }}
                      disabled={backupStatus === 'backing-up'}
                      startIcon={
                        backupStatus === 'backing-up' ? (
                          <CircularProgress size={16} color="inherit" />
                        ) : (
                          <Backup />
                        )
                      }
                      sx={buttonSx('success')}
                    >
                      {backupStatus === 'backing-up'
                        ? t('common.loading')
                        : t('settings.create_backup_now')}
                    </Button>

                    {backupStatus === 'success' && (
                      <Box sx={{ mt: 2 }}>
                        <InfoBar variant="success" message={`✅ ${t('settings.backup_success')}`} />
                      </Box>
                    )}

                    {backupStatus === 'error' && (
                      <Box sx={{ mt: 2 }}>
                        <InfoBar variant="danger" message={`❌ ${t('settings.backup_failed')}`} />
                      </Box>
                    )}
                  </Paper>
                </Grid>

                {/* ═══ استعادة نسخة ═══ */}
                <Grid size={{ xs: 12, md: 6 }}>
                  <Paper
                    sx={{
                      p: 2.5,
                      borderRadius: '8px',
                      border: `1px solid ${COLORS.border.default}`,
                      borderTop: `3px solid ${COLORS.status.warning.main}`,
                      height: '100%',
                    }}
                  >
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1,
                        mb: 1.5,
                      }}
                    >
                      <Refresh sx={{ fontSize: 20, color: COLORS.status.warning.main }} />
                      <Typography
                        sx={{
                          fontSize: '14px',
                          fontWeight: 700,
                          color: COLORS.navy[900],
                        }}
                      >
                        {t('settings.restore_data')}
                      </Typography>
                    </Box>

                    <Divider sx={{ mb: 1.5 }} />

                    <Box sx={{ mb: 2 }}>
                      <InfoBar
                        variant="warning"
                        message={`⚠️ ${t('settings.restore_warning')}`}
                      />
                    </Box>

                    <Button
                      variant="contained"
                      onClick={restoreBackup}
                      startIcon={<Refresh />}
                      sx={buttonSx('warning')}
                    >
                      📥 {t('settings.restore_backup')}
                    </Button>

                    {lastBackup && (
                      <Box
                        sx={{
                          mt: 2,
                          p: 1.5,
                          bgcolor: COLORS.bg.subtle,
                          borderRadius: '6px',
                          border: `1px solid ${COLORS.border.subtle}`,
                        }}
                      >
                        <Typography
                          sx={{
                            fontSize: '11px',
                            color: COLORS.text.secondary,
                            fontFamily: FONTS.mono,
                          }}
                        >
                          {t('settings.last_backup')}:{' '}
                          {new Date(lastBackup).toLocaleString(t('common.locale'))}
                        </Typography>
                        <Typography
                          sx={{
                            fontSize: '11px',
                            color: COLORS.text.tertiary,
                            mt: 0.25,
                            fontFamily: FONTS.mono,
                          }}
                        >
                          {t('settings.size')}: {(backupSize / 1024).toFixed(1)} KB
                        </Typography>
                      </Box>
                    )}
                  </Paper>
                </Grid>
              </Grid>
            </Box>
          )}
        </Box>
      </Paper>

      {/* ═══════════ CONFIRM RESET ═══════════ */}
      <ConfirmDialog
        open={resetDialog}
        onClose={() => setResetDialog(false)}
        onConfirm={handleResetConfirmed}
        variant="warning"
        title={t('settings.reset_defaults')}
        message={t('settings.confirm_reset')}
        confirmLabel={t('settings.reset_defaults')}
        cancelLabel={t('common.cancel')}
      />
    </Box>
  );
};

export default Settings;