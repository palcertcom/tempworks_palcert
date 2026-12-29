import { useTranslation } from 'react-i18next';
import { dirOf, normalizeLocale } from '../../../i18n/config';
import type messages from '../../../i18n/locales/en/tools.json';

export type ToolKey = keyof typeof messages;

export function useToolsLocale() {
  const { t, i18n } = useTranslation(['tools', 'pages']);
  const lang = normalizeLocale(i18n.resolvedLanguage || i18n.language);
  const fmt = (iso: string) => new Date(iso).toLocaleString(lang, { numberingSystem: 'latn' });
  // Catalog defaults store the enum as the label. Keep tenant overrides and payloads verbatim.
  function appointmentName(code: string, label = code) {
    if (label !== code || !/^[A-Z_]+$/.test(code)) return label;
    return t('appointments.types.' + code, { ns: 'pages', defaultValue: code });
  }
  const appointmentStatus = (code: string) =>
    t('appointments.status.' + code, { ns: 'pages', defaultValue: code });
  return { tr: (key: ToolKey) => t(key), lang, dir: dirOf(lang), fmt, appointmentName, appointmentStatus };
}
