import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { aiConsentApi, aiConsentNeedsRefresh, registerAiConsentUi } from '@/lib/api';

const FONT = "'Cormorant Garamond', Georgia, serif";
const GOLD = '#C9A84C';
const PRIVACY_URL = 'https://diary.gmxquantum.com/privacy.html';

/**
 * Apple 5.1.2(i) disclosure, shared with the mobile app: what is sent, to
 * whom, how long it is kept, and a choice. Mounted once; api.ts asks it to
 * open (ensureAiConsent) before any AI request. Closing it is "Not now".
 */
export default function AiConsentDialog() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const resolver = useRef<((allowed: boolean) => void) | null>(null);

  useEffect(() => {
    registerAiConsentUi(
      () =>
        new Promise<boolean>(resolve => {
          resolver.current = resolve;
          setOpen(true);
        }),
    );
    return () => registerAiConsentUi(null);
  }, []);

  const finish = (allowed: boolean) => {
    setOpen(false);
    resolver.current?.(allowed);
    resolver.current = null;
  };

  const allow = async () => {
    setSaving(true);
    try {
      await aiConsentApi.grant();
      finish(true);
    } catch {
      toast.error(aiConsentNeedsRefresh() ? t('aiConsent_refreshRequired') : t('aiConsent_saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const bullet = (key: string) => (
    <li key={key} className="ms-4 list-disc">{t(key)}</li>
  );

  return (
    <Dialog open={open} onOpenChange={next => { if (!next && !saving) finish(false); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" style={{ fontFamily: FONT }}>
        <DialogHeader>
          <DialogTitle style={{ fontFamily: FONT }}>{t('aiConsent_title')}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-4 text-sm text-foreground" data-testid="ai-consent-body">
              <div>
                <p>{t('aiConsent_intro')}</p>
                <ul className="mt-2 space-y-1">
                  {bullet('aiConsent_anthropic')}
                  {bullet('aiConsent_openai')}
                </ul>
              </div>
              <div>
                <p className="font-semibold" style={{ color: GOLD }}>{t('aiConsent_whatHeading')}</p>
                <ul className="mt-2 space-y-1">
                  {bullet('aiConsent_whatEntries')}
                  {bullet('aiConsent_whatVoice')}
                  {bullet('aiConsent_whatHandwriting')}
                  {bullet('aiConsent_whatPhotos')}
                  {bullet('aiConsent_whatProfile')}
                </ul>
              </div>
              <div>
                <p className="font-semibold" style={{ color: GOLD }}>{t('aiConsent_keptHeading')}</p>
                <ul className="mt-2 space-y-1">
                  {bullet('aiConsent_keptProviders')}
                  {bullet('aiConsent_keptVoice')}
                  {bullet('aiConsent_keptPhotos')}
                  {bullet('aiConsent_keptDiary')}
                </ul>
              </div>
              <div>
                <p className="font-semibold" style={{ color: GOLD }}>{t('aiConsent_choiceHeading')}</p>
                <p className="mt-1">{t('aiConsent_choiceBody')}</p>
              </div>
              <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="underline" style={{ color: GOLD }}>
                {t('aiConsent_privacyPolicy')}
              </a>
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <button
            type="button"
            onClick={() => finish(false)}
            disabled={saving}
            className="px-4 py-2 rounded-lg text-sm"
            style={{ border: '1px solid var(--border)', fontFamily: FONT }}
            data-testid="ai-consent-not-now"
          >
            {t('aiConsent_notNow')}
          </button>
          <button
            type="button"
            onClick={allow}
            disabled={saving}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-white"
            style={{ backgroundColor: GOLD, opacity: saving ? 0.6 : 1, fontFamily: FONT }}
            data-testid="ai-consent-allow"
          >
            {t('aiConsent_allow')}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
