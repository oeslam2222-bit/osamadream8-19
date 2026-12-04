import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { useEffect, useState } from 'react';
import { TrendingUp } from 'lucide-react';

// ───────── Design tokens ─────────
const NAVY = '#0B1220';
const NAVY_1 = '#0F2B3D';
const TEAL = '#0D9488';
const BLUE = '#2563EB';
const AMBER = '#F59E0B';
const GREEN = '#16A34A';
const VIOLET = '#7C3AED';
const SLATE = '#475569';
const WHITE = '#FFFFFF';
const LIGHT_BG = '#F1F5F9';

const FONT_ARABIC = "'Cairo', 'Tajawal', system-ui, sans-serif";

// ───────── Background ─────────
const BackgroundFrames = ({ frame, dark }) => {
  const config = useVideoConfig();
  const progress = (frame / config.durationInFrames) * 100;

  return (
    <AbsoluteFill
      style={{
        background: dark
          ? `radial-gradient(1200px 600px at 80% 20%, rgba(13,148,136,0.12), transparent 60%), radial-gradient(900px 500px at 10% 80%, rgba(37,99,235,0.10), transparent 50%), ${NAVY}`
          : `radial-gradient(1200px 600px at 80% 20%, rgba(13,148,136,0.18), transparent 60%), radial-gradient(900px 500px at 10% 80%, rgba(37,99,235,0.12), transparent 50%), ${LIGHT_BG}`,
        color: dark ? '#F1F5F9' : '#0F172A',
      }}
    />
  );
};

// ───────── Title / Cover ─────────
const TitleFrame = ({ dark }) => {
  return (
    <AbsoluteFill
      style={{
        justifyContent: 'center',
        alignItems: 'center',
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        padding: 48,
      }}
    >
      <div
        style={{
          width: 96,
          height: 96,
          borderRadius: 24,
          background: 'linear-gradient(135deg, #2563EB, #0D9488)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: '0 12px 40px rgba(37,99,235,0.35)',
          fontSize: 36,
          fontWeight: 800,
          color: '#fff',
          flexShrink: 0,
        }}
      >
          <TrendingUp style={{ width: 24, height: 24, color: '#fff' }} />
      </div>
      <div style={{ textAlign: 'center', maxWidth: 720, padding: '0 24px' }}>
        <h1 style={{ fontSize: 44, fontWeight: 800, lineHeight: 1.2, fontFamily: FONT_ARABIC, color: dark ? '#F1F5F9' : '#0F172A', margin: 0, letterSpacing: -1 }}>
          منظومة المبيعات والتحصيلات
        </h1>
        <p style={{ fontSize: 22, fontWeight: 600, fontFamily: FONT_ARABIC, color: TEAL, marginTop: 8, marginBottom: 16, letterSpacing: 0.5 }}>
          مجموعة الطنطاوي للتجارة والتوزيع
        </p>
        <div style={{ width: 60, height: 4, borderRadius: 999, background: 'linear-gradient(90deg, #2563EB, #0D9488)', opacity: 0.8 }} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, maxWidth: 400 }}>
        <div style={{ flex: 1, height: 6, borderRadius: 999, background: dark ? 'rgba(255,255,255,0.12)' : 'rgba(148,163,184,0.3)' }} />
        <span style={{ fontSize: 18, fontWeight: 700, fontFamily: FONT_ARABIC, color: dark ? '#94A3B8' : '#475569' }}>
          {Math.round((useCurrentFrame() / config.durationInFrames) * 100)}%
        </span>
      </div>
    </AbsoluteFill>
  );
};

export const config = {
  durationInFrames: 600,
  fps: 30,
  width: 1280,
  height: 720,
};

export const TantawyGroupVideo = () => {
  const config = useVideoConfig();
  const frame = useCurrentFrame();
  const [dark, setDark] = useState(true);
  const [showContent, setShowContent] = useState(false);

  useEffect(() => {
    const interval = setInterval(() => {
      setDark(prev => !prev);
    }, config.durationInFrames * 2);

    // معاينة تدريجية للنص
    if (frame > 60) setShowContent(true);

    return () => clearInterval(interval);
  }, [frame, config.durationInFrames]);

  return (
    <>
      <BackgroundFrames frame={frame} dark={dark} />
      {!showContent ? (
        <TitleFrame dark={dark} />
      ) : (
        <div style={{ position: 'absolute', inset: 0 }}>
          <div style={{ fontSize: 24, fontWeight: 800, fontFamily: FONT_ARABIC, color: dark ? '#F1F5F9' : '#0F172A', padding: 40 }}>
            المحتوى الأمني
          </div>
        </div>
      )}
    </>
  );
};
