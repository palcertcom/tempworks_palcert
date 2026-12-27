import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PILOT_MODE } from '../../pilot';

declare global {
  interface Window {
    grecaptcha: any;
    onRecaptchaLoad?: () => void;
  }
}

interface ReCaptchaV2Props {
  siteKey: string;
  onVerify: (token: string) => void;
  onExpired?: () => void;
}

const SCRIPT_ID = 'google-recaptcha-v2-script';

function ensureScript(onLoad: () => void) {
  if (window.grecaptcha?.render) {
    // Already fully loaded
    onLoad();
    return;
  }

  // Queue or replace callback
  const prev = window.onRecaptchaLoad;
  window.onRecaptchaLoad = () => {
    if (prev) prev();
    onLoad();
  };

  if (!document.getElementById(SCRIPT_ID)) {
    const script = document.createElement('script');
    script.id = SCRIPT_ID;
    script.src = 'https://www.google.com/recaptcha/api.js?onload=onRecaptchaLoad&render=explicit';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
  }
}

/**
 * Local pilot only (VITE_PILOT_MODE=1 and no site key): no Google script is
 * loaded; a local confirmation stands in for the widget. The pilot API runs
 * without RECAPTCHA_SECRET_KEY, so the server skips its own verification as it
 * already does when no secret is configured. Every other build is unchanged.
 */
function PilotCaptcha({ onVerify, onExpired }: Omit<ReCaptchaV2Props, 'siteKey'>) {
  const { t } = useTranslation('common');
  const [checked, setChecked] = useState(false);
  return (
    <label data-testid="pilot-captcha" title={t('pilot.captchaTitle')} className="flex min-h-[78px] items-center gap-2 rounded border border-dashed border-amber-500 px-3 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => { setChecked(e.target.checked); if (e.target.checked) onVerify('pilot-local'); else onExpired?.(); }}
      />
      {t('pilot.captchaConfirm')}
    </label>
  );
}

export function ReCaptchaV2(props: ReCaptchaV2Props) {
  if (PILOT_MODE && !props.siteKey) return <PilotCaptcha onVerify={props.onVerify} onExpired={props.onExpired} />;
  return <GoogleReCaptchaV2 {...props} />;
}

function GoogleReCaptchaV2({ siteKey, onVerify, onExpired }: ReCaptchaV2Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;

    const render = () => {
      if (cancelled || !containerRef.current || widgetIdRef.current !== null) return;
      widgetIdRef.current = window.grecaptcha.render(containerRef.current, {
        sitekey: siteKey,
        callback: (token: string) => { if (!cancelled) onVerify(token); },
        'expired-callback': () => { if (!cancelled && onExpired) onExpired(); },
      });
    };

    ensureScript(render);

    return () => {
      cancelled = true;
      if (widgetIdRef.current !== null) {
        try { window.grecaptcha?.reset(widgetIdRef.current); } catch {}
        widgetIdRef.current = null;
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKey]);

  return (
    <div
      ref={containerRef}
      style={{ minHeight: 78 }}
    />
  );
}
