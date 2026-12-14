import React, { useContext, useState } from 'react';
import { AlertCircle, ArrowLeft, Eye, EyeOff, Lock, User as UserIcon, Building2, BarChart3, ShoppingCart, Users, Sparkles, Link2, CheckCircle2 } from 'lucide-react';
import { AppContext } from '../context/AppContext';

const REMEMBER_ID_KEY = 'tantawy_remembered_login_id';

interface LoginPageProps {
  onSuccess?: () => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onSuccess }) => {
  const ctx = useContext(AppContext);
  const login = ctx?.login ?? (async () => ({ success: false, message: 'التطبيق لم يكتمل تحميله بعد، يرجى المحاولة مرة أخرى.' }));
  const authTerminationNotice = ctx?.authTerminationNotice ?? null;
  const clearAuthTerminationNotice = ctx?.clearAuthTerminationNotice ?? (() => {});

  const [rememberMe, setRememberMe] = useState<boolean>(() => {
    try {
      return localStorage.getItem(REMEMBER_ID_KEY) !== null;
    } catch {
      return true;
    }
  });
  const [loginIdentifier, setLoginIdentifier] = useState<string>(() => {
    try {
      return localStorage.getItem(REMEMBER_ID_KEY) || '';
    } catch {
      return '';
    }
  });
  const [loginPassword, setLoginPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    clearAuthTerminationNotice();
    setIsLoggingIn(true);

    if (!loginIdentifier.trim()) {
      setLoginError('يرجى إدخال اسم المستخدم أو البريد الإلكتروني');
      setIsLoggingIn(false);
      return;
    }

    if (!loginPassword.trim()) {
      setLoginError('يرجى إدخال كلمة المرور');
      setIsLoggingIn(false);
      return;
    }

    try {
      const result = await login(loginIdentifier, loginPassword);
      setIsLoggingIn(false);

      if (!result.success) {
        setLoginError(result.message);
      } else {
        try {
          if (rememberMe) {
            localStorage.setItem(REMEMBER_ID_KEY, loginIdentifier.trim());
          } else {
            localStorage.removeItem(REMEMBER_ID_KEY);
          }
        } catch {}
        if (onSuccess) onSuccess();
      }
    } catch (err: any) {
      setIsLoggingIn(false);
      setLoginError(err?.message || 'حدث خطأ أثناء التحقق من بيانات الدخول');
    }
  };

  const features = [
    { icon: Users, label: 'إدارة العملاء', color: '#3b82f6' },
    { icon: ShoppingCart, label: 'المبيعات والطلبات', color: '#10b981' },
    { icon: Building2, label: 'المخازن والأصناف', color: '#f59e0b' },
    { icon: BarChart3, label: 'تحليلات وتقارير', color: '#8b5cf6' },
  ];

  return (
    <div dir="rtl" className="tg-login">
      {/* ===== الخلفية الكحلية ===== */}
      <div className="tg-login__bg" aria-hidden="true">
        <div className="tg-login__blob tg-login__blob--1" />
        <div className="tg-login__blob tg-login__blob--2" />
        <div className="tg-login__blob tg-login__blob--3" />
        <div className="tg-login__grid" />
      </div>

      <div className="tg-login__inner">
        {/* ===== اللوحة اليسرى — العلامة والهوية ===== */}
        <aside className="tg-login__brand">
          <div className="tg-login__brand-head">
            <img src="/icon.svg" alt="طنطاوي جروب" className="tg-login__logo" />
            <div>
              <div className="tg-login__brand-name">طنطاوي جروب</div>
              <div className="tg-login__brand-sub">TANTAWY GROUP</div>
            </div>
          </div>

          <div className="tg-login__brand-body">
            <h1 className="tg-login__headline">
              مندوب<br /><span>دريم</span>
            </h1>
            <p className="tg-login__tagline">منظومة متكاملة لإدارة المبيعات، المخازن والفروع — كل شيء في مكان واحد.</p>
          </div>

          <div className="tg-login__features">
            {features.map((f) => {
              const Icon = f.icon;
              return (
                <div key={f.label} className="tg-login__feature">
                  <span className="tg-login__feature-icon" style={{ background: `${f.color}22`, color: f.color }}>
                    <Icon size={18} />
                  </span>
                  <span className="tg-login__feature-label">{f.label}</span>
                </div>
              );
            })}
          </div>

          <p className="tg-login__foot">© 2026 مجموعة الطنطاوي. جميع الحقوق محفوظة.</p>
        </aside>

        {/* ===== لوحة تسجيل الدخول ===== */}
        <main className="tg-login__panel">
          <div className="tg-login__card">
            <div className="tg-login__card-top">
              <div className="tg-login__pill"><Sparkles size={14} /> أهلاً بيك</div>
              <h2 className="tg-login__title">تسجيل الدخول</h2>
              <p className="tg-login__hint">ادخل بياناتك الخاصة بالمنظومة للمتابعة</p>
            </div>

            {authTerminationNotice && !loginError && (
              <div className="tg-login__error" role="alert">
                <AlertCircle size={16} className="shrink-0" />
                <span>{authTerminationNotice}</span>
              </div>
            )}

            {loginError && (
              <div className="tg-login__error" role="alert">
                <AlertCircle size={16} className="shrink-0" />
                <span>{loginError}</span>
              </div>
            )}

            <form onSubmit={handleLoginSubmit} className="tg-login__form">
              <label className="tg-login__label" htmlFor="login-id">اسم المستخدم أو البريد الإلكتروني</label>
              <div className="tg-login__input-wrap">
                <UserIcon size={17} className="tg-login__input-icon" />
                <input
                  id="login-id"
                  type="text"
                  value={loginIdentifier}
                  onChange={(e) => setLoginIdentifier(e.target.value)}
                  placeholder="مثال: osama"
                  autoComplete="username"
                  required
                  className="tg-login__input"
                />
              </div>

              <label className="tg-login__label" htmlFor="login-pass">كلمة المرور</label>
              <div className="tg-login__input-wrap">
                <Lock size={17} className="tg-login__input-icon" />
                <input
                  id="login-pass"
                  type={showPassword ? 'text' : 'password'}
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  required
                  className="tg-login__input tg-login__input--password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="tg-login__eye"
                  aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>

              <label className="tg-login__remember">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="tg-login__checkbox"
                />
                تذكرني على هذا الجهاز
              </label>

              <button type="submit" disabled={isLoggingIn} className="tg-login__submit">
                {isLoggingIn ? (
                  <>
                    <span className="tg-login__spinner" />
                    جاري تسجيل الدخول...
                  </>
                ) : (
                  <>
                    تسجيل الدخول
                    <ArrowLeft size={16} />
                  </>
                )}
              </button>
            </form>

            {/* تنويه الربط مع Dynamics 365 — وصف للتكامل الفعلي، مش ادعاء اعتماد من مايكروسوفت. */}
            <section className="tg-d365" role="note" aria-label="الربط مع Microsoft Dynamics 365">
              <div className="tg-d365__head">
                <span className="tg-d365__icon" aria-hidden="true">
                  <Link2 size={18} />
                </span>
                <div className="tg-d365__titles">
                  <span className="tg-d365__kicker">ربط مباشر</span>
                  <span className="tg-d365__title" dir="ltr">Microsoft Dynamics 365</span>
                </div>
              </div>
              <ul className="tg-d365__list">
                <li>
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>أوامر البيع بتترفع على النظام مباشرة</span>
                </li>
                <li>
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>حالة كل طلبية بتتحدّث من النظام تلقائيًا</span>
                </li>
              </ul>
            </section>

            <p className="tg-login__note">
              يتم إنشاء الحسابات وإعادة تعيين كلمات المرور حصرياً من قِبل إدارة النظام مباشرة دون الحاجة لبريد إلكتروني.
            </p>
          </div>
        </main>
      </div>
    </div>
  );
};

export default LoginPage;
