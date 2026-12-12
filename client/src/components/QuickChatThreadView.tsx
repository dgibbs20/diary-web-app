/**
 * QuickChatThreadView — a saved quick chat (input_method 'ai_quick_chat')
 * opened from the journal list.
 *
 * Shows the chat's MESSAGE THREAD (AiCompanion, thread variant) instead of the
 * JournalEditor: the entry's content is only the transcript the app keeps for
 * export/preview, with "[Photo]" markers baked in. Opening this view never
 * loads that transcript into an editor and never re-saves the entry; the only
 * writes are the ones the user asks for (burn time, delete, clear chat).
 *
 * Entry actions kept from the editor: burn, export (PDF of the entry,
 * transcript markers and all), delete. Clear chat (with the media warning)
 * lives in the thread's header.
 *
 * Burn matches the app (ai_chat_screen.dart `_showBurnOptions`,
 * core/media/quick_chat_clear.dart `clearQuickChatNow`): the burn time is
 * saved, then the chat is cleared on the server at once (DELETE
 * ai-messages: messages and photo/video records); the entry itself burns at
 * the chosen time. As in the app, picking the date and time is the only
 * confirmation, and a failed clear is left to the server's burn.
 */
import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, Trash2, Flame, FileDown, Crown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import AiCompanion from './AiCompanion';
import BurnSwitch from './BurnSwitch';
import BurnTimePicker from './BurnTimePicker';
import BurnCountdown from './BurnCountdown';
import ExportDialog from './ExportDialog';
import PaywallModal from './PaywallModal';
import { journalApi, exportApi, aiMessagesApi } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext';
import type { JournalEntry } from '@/pages/Dashboard';

const FONT = "'Cormorant Garamond', Georgia, serif";

interface QuickChatThreadViewProps {
  entry: JournalEntry;
  userName?: string;
  onBack: () => void;
  onDeleted: (id: number) => void;
  onUpdated: (entry: JournalEntry) => void;
}

export default function QuickChatThreadView({ entry, userName, onBack, onDeleted, onUpdated }: QuickChatThreadViewProps) {
  const { t } = useTranslation();
  const { isElite, user } = useAuth();

  const [burnMode, setBurnMode] = useState(entry.burn_mode || false);
  const [burnDate, setBurnDate] = useState<Date | null>(entry.burn_date ? new Date(entry.burn_date) : null);
  const [showBurnPicker, setShowBurnPicker] = useState(false);
  const [isSavingBurn, setIsSavingBurn] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [showExportPaywall, setShowExportPaywall] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  // Bumped after a burn clears the chat: the thread remounts and reloads
  // (empty) from the server.
  const [threadVersion, setThreadVersion] = useState(0);

  // Another quick chat selected while this view stays mounted.
  useEffect(() => {
    setBurnMode(entry.burn_mode || false);
    setBurnDate(entry.burn_date ? new Date(entry.burn_date) : null);
    setShowBurnPicker(false);
    setShowDeleteConfirm(false);
  }, [entry.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Burn: only burn_mode/end_time are sent (a partial PUT), so the entry's
  // content, title and input_method stay as the app wrote them.
  const saveBurn = async (on: boolean, date: Date | null) => {
    setIsSavingBurn(true);
    try {
      const res = await journalApi.updateEntry(entry.id, {
        burn_mode: on,
        end_time: on && date ? date.toISOString() : null,
      });
      if (res?.success) {
        setBurnMode(on);
        setBurnDate(on ? date : null);
        if (res.entry) onUpdated(res.entry);
        if (on) {
          try {
            await aiMessagesApi.deleteMessages(entry.id);
          } catch {
            console.error('[QuickChatThreadView] Clear on burn failed; the server removes everything at burn time');
          }
          setThreadVersion(v => v + 1);
        }
      } else {
        toast.error(res?.error?.message || t('common_networkError'));
      }
    } catch {
      toast.error(t('common_networkError'));
    }
    setIsSavingBurn(false);
  };

  const handleBurnToggle = (next: boolean) => {
    if (next) {
      setShowBurnPicker(true); // turned on once a time is confirmed
    } else {
      saveBurn(false, null);
    }
  };

  const handleBurnTimeConfirm = (date: Date) => {
    setShowBurnPicker(false);
    saveBurn(true, date);
  };

  const handleDelete = async () => {
    try {
      const res = await journalApi.deleteEntry(entry.id);
      if (res.success) {
        toast.success('Entry deleted');
        onDeleted(entry.id);
      } else {
        toast.error('Failed to delete entry');
      }
    } catch {
      toast.error('Failed to delete entry');
    }
  };

  return (
    <div className="h-full flex flex-col" style={{ backgroundColor: 'var(--background)' }}>
      {/* Top bar */}
      <header
        className="flex items-center justify-between gap-3 px-4 lg:px-6 py-2.5"
        style={{ borderBottom: '1px solid var(--border)' }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onBack}
            aria-label={t('common_close')}
            className="p-2 rounded-lg hover:bg-accent transition-colors"
            style={{ color: 'var(--muted-foreground)' }}
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h2
              className="text-base truncate"
              style={{ color: 'var(--foreground)', fontFamily: FONT, fontWeight: 600 }}
            >
              {entry.title}
            </h2>
            <p
              className="text-[11px] tracking-widest uppercase"
              style={{ color: 'var(--muted-foreground)', fontFamily: FONT, fontWeight: 600, letterSpacing: '0.14em' }}
            >
              {new Date(entry.created_at).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <BurnSwitch
            value={burnMode}
            onChange={handleBurnToggle}
            disabled={isSavingBurn}
            id="quick-chat-burn-switch"
          />

          <button
            onClick={() => (isElite ? setShowExportDialog(true) : setShowExportPaywall(true))}
            disabled={isExporting}
            aria-label={isElite ? t('journalEditor_exportPdf') : t('journalEditor_exportElite')}
            title={isElite ? t('journalEditor_exportPdf') : t('journalEditor_exportElite')}
            className="p-2 rounded-lg transition-colors relative hover:bg-accent"
            style={{ color: 'var(--muted-foreground)' }}
          >
            <FileDown size={16} aria-hidden="true" />
            {!isElite && (
              <Crown size={8} className="absolute -top-0.5 -right-0.5" style={{ color: '#C9A84C' }} aria-hidden="true" />
            )}
          </button>

          <button
            onClick={() => setShowDeleteConfirm(true)}
            aria-label={t('journalEditor_deleteEntry')}
            title={t('journalEditor_deleteEntry')}
            className="p-2 rounded-lg hover:bg-destructive/10 transition-colors"
            style={{ color: 'var(--muted-foreground)' }}
          >
            <Trash2 size={16} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Burn indicator */}
      {burnMode && (
        <div
          className="px-4 py-2 text-center text-xs flex items-center justify-center gap-3 tracking-wider uppercase"
          style={{ background: 'rgba(232,93,74,0.06)', color: '#E85D4A', fontFamily: FONT, fontWeight: 600, letterSpacing: '0.1em' }}
        >
          <Flame size={12} aria-hidden="true" />
          <span>{t('journalEditor_burnMode')}</span>
          {burnDate && (
            <>
              <span style={{ opacity: 0.55 }}>·</span>
              <BurnCountdown target={burnDate} />
            </>
          )}
          <button
            type="button"
            onClick={() => setShowBurnPicker(true)}
            className="underline-offset-2 hover:underline"
            style={{ color: '#E85D4A', fontFamily: FONT, letterSpacing: '0.1em' }}
          >
            {burnDate ? t('journalEditor_editBurnTime') : t('journalEditor_setBurnTime')}
          </button>
        </div>
      )}

      {/* The thread */}
      <div className="flex-1 min-h-0 flex justify-center">
        <div className="h-full w-full max-w-2xl" style={{ borderLeft: '1px solid var(--border)', borderRight: '1px solid var(--border)' }}>
          <AiCompanion
            key={`${entry.id}-${threadVersion}`}
            variant="thread"
            entryId={entry.id}
            isQuickChat
            userName={userName}
            onEntryUpdated={onUpdated}
            onClose={onBack}
          />
        </div>
      </div>

      <BurnTimePicker
        open={showBurnPicker}
        initialValue={burnDate ?? undefined}
        onConfirm={handleBurnTimeConfirm}
        onCancel={() => setShowBurnPicker(false)}
      />

      {showDeleteConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm"
          onClick={() => setShowDeleteConfirm(false)}
        >
          <motion.div
            role="alertdialog"
            aria-label={t('journalEditor_deleteTitle')}
            className="rounded-xl p-6 max-w-sm w-full mx-4 shadow-xl"
            style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Escape') setShowDeleteConfirm(false); }}
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
          >
            <h3 className="text-lg mb-2 font-medium" style={{ fontFamily: FONT, color: 'var(--foreground)' }}>
              {t('journalEditor_deleteTitle')}
            </h3>
            <p className="text-sm mb-6" style={{ color: 'var(--muted-foreground)', fontFamily: FONT }}>
              {t('journalEditor_deleteBody')}
            </p>
            <div className="flex gap-3">
              <button
                autoFocus
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 py-2.5 rounded-lg border text-sm font-semibold tracking-wide"
                style={{ borderColor: 'var(--border)', color: 'var(--foreground)', fontFamily: FONT }}
              >
                {t('common_cancel')}
              </button>
              <button
                onClick={handleDelete}
                className="flex-1 py-2.5 rounded-lg text-sm font-semibold tracking-wide bg-destructive text-destructive-foreground"
                style={{ fontFamily: FONT }}
              >
                {t('common_delete')}
              </button>
            </div>
          </motion.div>
        </div>
      )}

      {/* Export: PDF of the entry (its transcript keeps the [Photo] markers) */}
      <ExportDialog
        isOpen={showExportDialog}
        onClose={() => setShowExportDialog(false)}
        onConfirm={async (delivery) => {
          setIsExporting(true);
          try {
            const res = await exportApi.exportEntry(entry.id, delivery);
            if (res.success) {
              toast.success(delivery === 'email' ? t('journalEditor_exportSentEmail') : t('journalEditor_exportDownloaded'));
            } else {
              toast.error('Export failed');
            }
          } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Export failed');
          }
          setIsExporting(false);
          setShowExportDialog(false);
        }}
        isExporting={isExporting}
        userEmail={user?.email ?? ''}
        mode="entry"
      />

      <PaywallModal
        isOpen={showExportPaywall}
        onClose={() => setShowExportPaywall(false)}
        feature="export"
      />
    </div>
  );
}
