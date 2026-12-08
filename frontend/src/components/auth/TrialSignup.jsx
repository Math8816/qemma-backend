// src/components/auth/TrialSignup.jsx
// ═══════════════════════════════════════════════════════════
//  🎁 TrialSignup — تسجيل تجريبي (7 أيام)
//  ✅ Backend-Only
//  ✅ كلمة مرور عشوائية Trial### — Modal يعرضها مرة واحدة
//  ✅ يوجّه إلى /login بعد التسجيل
// ═══════════════════════════════════════════════════════════

import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useLanguage } from '../../context/LanguageContext';
import {
  Box, Card, Typography, TextField, Button, InputAdornment,
  Alert, CircularProgress, Grid, Dialog, DialogTitle,
  DialogContent, DialogActions, Paper, IconButton, Tooltip,
} from '@mui/material';
import {
  Person, Email, Phone, Storefront, ContentCopy,
  CheckCircle, Lock,
} from '@mui/icons-material';
import { api } from '../../api/api';
import toast from 'react-hot-toast';

const TrialSignup = () => {
  const { t } = useTranslation();
  const { currentLanguage } = useLanguage();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [registrationClosed, setRegistrationClosed] = useState(false);
  const [formData, setFormData] = useState({
    fullName: '',
    email: '',
    phone: '',
    tenantName: '',
  });

  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [registeredData, setRegisteredData] = useState(null);

  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
    if (error) setError('');
  };

  const handleCopy = (text) => {
    navigator.clipboard.writeText(text);
    toast.success('✅ ' + t('trial.copied', 'تم النسخ'));
  };

  // ═══════════════════════════════════════════════════════════
  //  🚀 التسجيل
  // ═══════════════════════════════════════════════════════════
  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    // ─── Validation ───
    if (!formData.fullName.trim()) {
      setError('⚠️ ' + t('trial.required_name', 'الاسم مطلوب'));
      return;
    }
    if (!formData.email || !formData.email.includes('@')) {
      setError('⚠️ ' + t('trial.required_email', 'البريد غير صحيح'));
      return;
    }

    setLoading(true);

    try {
      // ═══════════════════════════════════════════════════════
      //  ✅ طلب واحد فقط — Backend ينشئ tenant + trial_signup
      //  ⚠️ لا نحفظ الجلسة — المستخدم يذهب لـ /login
      // ═══════════════════════════════════════════════════════
      const res = await api.post('/auth/v1/trial-signup', {
        email: formData.email.toLowerCase().trim(),
        full_name: formData.fullName.trim(),
        phone: formData.phone.trim() || null,
        store_name: formData.tenantName.trim() || null,
      });

      const data = res.data;

      // ─── عرض Modal ───
      setRegisteredData({
        fullName: data.user?.full_name || formData.fullName,
        email: data.user?.email || formData.email,
        password: data.temporary_password,
        tenantName:
          data.context?.tenant?.name ||
          formData.tenantName ||
          `محل ${formData.fullName}`,
        trialEndsAt: data.context?.subscription_expires_at,
      });

      setShowSuccessModal(true);

    } catch (err) {
      console.error('❌ Trial signup error:', err);

      // يدعم شكل Axios وشكل المعترض (err.details)
      const payload = err?.response?.data || err?.details || {};
      const code = payload.error || err?.code || 'unknown';
      const description =
        payload.error_description ||
        payload.message ||
        err?.message ||
        t('common.error_occurred', 'حدث خطأ');

      if (code === 'registration_disabled') {
        setRegistrationClosed(true);
        setError(
          '🔒 ' +
            t(
              'trial.registration_disabled',
              'التسجيل التجريبي مغلق حاليًا. تواصل مع الدعم.'
            )
        );
      } else if (code === 'store_limit_reached') {
        setError(
          '⚠️ ' +
            t(
              'trial.store_limit_reached',
              'تم الوصول إلى الحد الأقصى لعدد المحلات. تواصل مع الدعم.'
            )
        );
      } else if (code === 'maintenance_mode') {
        setError(
          '🛠️ ' +
            t(
              'trial.maintenance',
              'المنصة في وضع الصيانة حاليًا. جرّب بعد قليل.'
            )
        );
      } else if (code === 'email_taken' || code === 'user_already_exists') {
        setError(
          '⚠️ ' + t('trial.email_exists_user', 'هذا البريد مسجّل مسبقاً')
        );
      } else if (code === 'trial_exists') {
        setError(
          '⚠️ ' +
            t('trial.email_exists_trial', 'لديك تجربة سابقة بنفس البريد')
        );
      } else {
        setError('❌ ' + description);
      }
    } finally {
      setLoading(false);
    }
  };

  // ═══════════════════════════════════════════════════════════
  //  ➡️ الذهاب لتسجيل الدخول
  // ═══════════════════════════════════════════════════════════
  const goToLogin = () => {
    setShowSuccessModal(false);
    navigate('/login', { replace: true });
  };

  // ═══════════════════════════════════════════════════════════
  //  🎨 RENDER
  // ═══════════════════════════════════════════════════════════
  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: '#1a223a',
        p: 2,
      }}
      dir={currentLanguage === 'ar' ? 'rtl' : 'ltr'}
    >
      <Card sx={{ maxWidth: 500, width: '100%', p: 4, borderRadius: 4 }}>
        {/* ═══ Header ═══ */}
        <Box sx={{ textAlign: 'center', mb: 3 }}>
          <Box
            component="img"
            src="/qemma-logo.png"
            alt="خدمات منصة القمة"
            sx={{
              height: 64,
              width: 'auto',
              maxWidth: '100%',
              mb: 2,
              display: 'inline-block',
            }}
          />
          <Typography variant="h5" fontWeight="900">
            🚀 {t('trial.title', 'جرب النظام مجاناً')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {t('trial.subtitle', 'فترة تجريبية 7 أيام بدون أي التزام')}
          </Typography>
        </Box>

        {/* ═══ Error ═══ */}
        {error && (
          <Alert severity="error" sx={{ mb: 2, borderRadius: 2 }}>
            {error}
          </Alert>
        )}

        {/* ═══ التسجيل مغلق ═══ */}
        {registrationClosed && (
          <Alert severity="warning" sx={{ mb: 2, borderRadius: 2 }}>
            {t(
              'trial.registration_closed',
              'التسجيل التجريبي مغلق حاليًا — تواصل مع الدعم للاشتراك.'
            )}
          </Alert>
        )}

        {/* ═══ Form ═══ */}
        <form onSubmit={handleSubmit} autoComplete="off">
          <Grid container spacing={2}>
            {/* الاسم */}
            <Grid size={{ xs: 12 }}>
              <TextField
                fullWidth
                label={t('trial.full_name', 'الاسم الكامل')}
                name="fullName"
                value={formData.fullName}
                onChange={handleChange}
                required
                autoFocus
                autoComplete="off"
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <Person color="action" />
                      </InputAdornment>
                    ),
                  },
                }}
              />
            </Grid>

            {/* البريد */}
            <Grid size={{ xs: 12 }}>
              <TextField
                fullWidth
                label={t('trial.email', 'البريد الإلكتروني')}
                name="email"
                type="email"
                value={formData.email}
                onChange={handleChange}
                required
                autoComplete="off"
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <Email color="action" />
                      </InputAdornment>
                    ),
                  },
                }}
              />
            </Grid>

            {/* الهاتف */}
            <Grid size={{ xs: 12 }}>
              <TextField
                fullWidth
                label={t('trial.phone', 'الهاتف (اختياري)')}
                name="phone"
                value={formData.phone}
                onChange={handleChange}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <Phone color="action" />
                      </InputAdornment>
                    ),
                  },
                }}
              />
            </Grid>

            {/* اسم المحل */}
            <Grid size={{ xs: 12 }}>
              <TextField
                fullWidth
                label={t('trial.store_name', 'اسم المحل (اختياري)')}
                name="tenantName"
                value={formData.tenantName}
                onChange={handleChange}
                placeholder={t('trial.store_placeholder', 'مثال: محل الأمانة')}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <Storefront color="action" />
                      </InputAdornment>
                    ),
                  },
                }}
              />
            </Grid>

            {/* زر التسجيل */}
            <Grid size={{ xs: 12 }}>
              <Button
                fullWidth
                type="submit"
                variant="contained"
                disabled={loading || registrationClosed}
                sx={{
                  py: 1.5,
                  borderRadius: 5,
                  bgcolor: '#1a8cff',
                  '&:hover': { bgcolor: '#0077b6' },
                }}
              >
                {loading ? (
                  <CircularProgress size={24} color="inherit" />
                ) : (
                  t('trial.start_button', 'ابدأ التجربة الآن')
                )}
              </Button>
            </Grid>
          </Grid>
        </form>

        {/* ═══ Footer Links ═══ */}
        <Box sx={{ textAlign: 'center', mt: 3 }}>
          <Typography variant="body2" color="text.secondary">
            {t('trial.have_account', 'لديك حساب بالفعل؟')}{' '}
            <Link
              to="/login"
              style={{ color: '#f39c12', textDecoration: 'none' }}
            >
              {t('auth.login', 'تسجيل الدخول')}
            </Link>
          </Typography>
        </Box>
      </Card>

      {/* ═══════════════════════════════════════════════════════ */}
      {/*  🎉 نافذة النجاح                                        */}
      {/* ═══════════════════════════════════════════════════════ */}
      <Dialog
        open={showSuccessModal}
        onClose={goToLogin}
        maxWidth="sm"
        fullWidth
        slotProps={{ paper: { sx: { borderRadius: 4, p: 2 } } }}
      >
        <DialogTitle sx={{ textAlign: 'center', pb: 1 }}>
          <CheckCircle sx={{ fontSize: 64, color: '#27ae60', mb: 1 }} />
          <Typography variant="h5" fontWeight="700">
            🎉 {t('trial.success_title', 'تم التسجيل بنجاح!')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {t('trial.success_subtitle', 'فترة تجريبية لمدة 7 أيام')}
          </Typography>
        </DialogTitle>

        <DialogContent sx={{ pt: 3, '&&': { pt: 3 } }}>
          <Paper
            elevation={0}
            sx={{
              p: 3,
              bgcolor: '#f0f7ff',
              borderRadius: 3,
              border: '1px solid rgba(26, 140, 255, 0.1)',
              mb: 2,
            }}
          >
            <Typography
              variant="subtitle1"
              fontWeight="700"
              sx={{ mb: 2, color: '#0a1628' }}
            >
              ✅ {t('trial.success_registered', 'احفظ بياناتك:')}
            </Typography>

            <Grid container spacing={2}>
              {/* الاسم */}
              <Grid size={{ xs: 12, sm: 6 }}>
                <InfoBlock
                  icon={<Person sx={{ color: '#f39c12', fontSize: 20 }} />}
                  bg="rgba(243, 156, 18, 0.1)"
                  label={t('trial.full_name', 'الاسم')}
                  value={registeredData?.fullName}
                />
              </Grid>

              {/* البريد */}
              <Grid size={{ xs: 12, sm: 6 }}>
                <InfoBlock
                  icon={<Email sx={{ color: '#1a8cff', fontSize: 20 }} />}
                  bg="rgba(26, 140, 255, 0.1)"
                  label={t('trial.email', 'البريد')}
                  value={registeredData?.email}
                />
              </Grid>

              {/* المحل */}
              <Grid size={{ xs: 12, sm: 6 }}>
                <InfoBlock
                  icon={<Storefront sx={{ color: '#27ae60', fontSize: 20 }} />}
                  bg="rgba(39, 174, 96, 0.1)"
                  label={t('trial.store', 'المحل')}
                  value={registeredData?.tenantName}
                />
              </Grid>

              {/* كلمة المرور */}
              <Grid size={{ xs: 12, sm: 6 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                  <Box
                    sx={{
                      width: 36,
                      height: 36,
                      borderRadius: '50%',
                      bgcolor: 'rgba(26, 140, 255, 0.1)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Lock sx={{ color: '#1a8cff', fontSize: 20 }} />
                  </Box>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography
                      variant="caption"
                      sx={{ color: '#888', display: 'block' }}
                    >
                      {t('trial.password', 'كلمة المرور')}
                    </Typography>
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 0.5,
                      }}
                    >
                      <Typography
                        variant="h6"
                        fontWeight="800"
                        sx={{
                          color: '#1a8cff',
                          letterSpacing: 1,
                          fontFamily: 'monospace',
                          fontSize: '1rem',
                        }}
                      >
                        {registeredData?.password}
                      </Typography>
                      <Tooltip title={t('trial.copy_password', 'نسخ')}>
                        <IconButton
                          size="small"
                          onClick={() => handleCopy(registeredData?.password)}
                          sx={{
                            color: '#1a8cff',
                            '&:hover': { bgcolor: 'rgba(26, 140, 255, 0.1)' },
                          }}
                        >
                          <ContentCopy fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </Box>
                  </Box>
                </Box>
              </Grid>
            </Grid>

            {/* Note */}
            <Box sx={{ mt: 3, p: 2, bgcolor: '#e8f4fd', borderRadius: 2 }}>
              <Typography
                variant="caption"
                sx={{ color: '#1a5276', display: 'block' }}
              >
                💡{' '}
                {t(
                  'trial.password_note',
                  'احفظ كلمة المرور — لن تظهر مرة أخرى'
                )}
              </Typography>
            </Box>
          </Paper>
        </DialogContent>

        <DialogActions sx={{ justifyContent: 'center', pb: 2 }}>
          <Button
            variant="contained"
            size="large"
            onClick={goToLogin}
            sx={{
              bgcolor: '#1a8cff',
              '&:hover': { bgcolor: '#0077b6' },
              px: 4,
              borderRadius: 50,
            }}
          >
            {t('trial.go_to_login', '🔑 اذهب لتسجيل الدخول')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

// ═══════════════════════════════════════════════════════════
//  🧩 Sub-Component — Info Block
// ═══════════════════════════════════════════════════════════
const InfoBlock = ({ icon, bg, label, value }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
    <Box
      sx={{
        width: 36,
        height: 36,
        borderRadius: '50%',
        bgcolor: bg,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {icon}
    </Box>
    <Box sx={{ minWidth: 0, flex: 1 }}>
      <Typography variant="caption" sx={{ color: '#888', display: 'block' }}>
        {label}
      </Typography>
      <Typography
        variant="body1"
        fontWeight="600"
        sx={{
          color: '#0a1628',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {value}
      </Typography>
    </Box>
  </Box>
);

export default TrialSignup;