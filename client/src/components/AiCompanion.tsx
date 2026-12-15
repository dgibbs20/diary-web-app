/**
 * AI Companion — Right drawer panel with chat interface
 * Premium branded: Cormorant Garamond, gold accents, refined layout
 * Supports all modes: auto, vault, friend, mirror, insight
 * Sends chat history to backend for context continuity
 *
 * QUICK CHAT ACTION BAR (when messages exist):
 * - Save as Journal Entry (name it inline, POST with type: chat, input_method: ai_quick_chat)
 * - Export as plain text (browser download)
 * - Burn (clear chat, no save)
 * - Delete / Discard (same as burn with confirmation)
 *
 * PAYWALL GATING:
 * - The server decides whether AI may reply (7-day trial, Day 8 farewell,
 *   Elite). There is no client-side reply count; when the server refuses
 *   (see TRIAL_ENDED_CODES) the upgrade screen opens.
 * - Free users: only Auto + Vault modes; Elite: all 5 modes
 */
import { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X, Send, Loader2, Crown, Lock,
  Save, Download, Flame, Trash2, Check, ChevronDown, Mail, FileText, Clock,
  Image as ImageIcon, Video,
} from 'lucide-react';
import { aiApi, aiMessagesApi, journalApi, exportApi, type CompanionHistoryTurn } from '@/lib/api';
import { buildQuickChatTranscript } from '@/lib/quickChatTranscript';
import { AI_MODES } from '@/lib/constants';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/contexts/AuthContext';
import { getLogoSrc } from '@/utils/logoHelper';
import { Streamdown } from 'streamdown';
import { toast } from 'sonner';
import PaywallModal from './PaywallModal';
import { buildCompanionHistory, hasUnknownMediaKind, withTimeout, type MediaKind } from '@/lib/companionHistory';
import { afterRendered, chatScrollAction, scrollTopForElementStart } from '@/lib/chatScroll';

const FONT = "'Cormorant Garamond', Georgia, serif";
const GOLD = '#C9A84C';
const GOLD_DARK = '#A8863A';

const FREE_MODES = ['auto', 'vault'];

// Server error codes meaning "AI is no longer free for this account": the
// Day 8 farewell is used up, or the trial has ended (Day 9+).
const TRIAL_ENDED_CODES = new Set([
  'DAY_8_LIMIT_REACHED',
  'AI_PERMANENTLY_BLOCKED',
  'TRIAL_EXPIRED',
  'AI_TRIAL_EXPIRED',
]);

interface AiCompanionProps {
  entryContext?: string;
  userName?: string;
  entryId?: number | null;
  // The open entry is a quick chat (input_method 'ai_quick_chat'): its
  // messages may carry media_ids from the app.
  isQuickChat?: boolean;
  // 'drawer': the right-hand AI panel (default). 'thread': a saved quick
  // chat shown in the main canvas (QuickChatThreadView): full width, no close.
  variant?: 'drawer' | 'thread';
  // Thread variant: the entry after its transcript content was rewritten.
  onEntryUpdated?: (entry: import('@/pages/Dashboard').JournalEntry) => void;
  onClose: () => void;
  onQuickChatSaved?: () => void;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  // Quick chat photos/videos sent from the app (lowercase client ids). The
  // files stay on the phone; the web only shows placeholders.
  mediaIds?: string[];
  // Shown here only (an error notice): never saved, never in the transcript.
  localOnly?: boolean;
}

interface AiMessageRecord {
  id: number;
  entry_id: number;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
  client_created_at?: string | null;
  media_ids?: string[] | null;
  reaction: string | null;
  ai_reaction: string | null;
}

interface MediaRecord {
  client_media_id: string | null;
  media_type: string;
  duration_seconds?: number | null;
}


// The backend writes created_at without an offset (naive UTC).
function parseServerTime(value: string | null | undefined): Date {
  if (!value) return new Date();
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
}

// ── Placeholders for quick chat media that lives on the user's phone ──
function MediaPlaceholders({ ids, kinds, alignEnd }: {
  ids: string[];
  kinds: Record<string, MediaKind>;
  alignEnd: boolean;
}) {
  const { t } = useTranslation();
  const items = ids.map(id => {
    // Unknown ids (no record) count as photos, as the backend does.
    const isVideo = kinds[id] === 'video';
    return { id, isVideo, label: t(isVideo ? 'aiCompanion_videoOnPhone' : 'aiCompanion_photoOnPhone') };
  });
  return (
    <div
      role={items.length > 1 ? 'group' : undefined}
      className={`flex flex-wrap gap-1.5 max-w-[85%] ${alignEnd ? 'justify-end' : 'justify-start'}`}
    >
      {items.map(item => (
        <div
          key={item.id}
          role="note"
          tabIndex={0}
          aria-label={item.label}
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A84C]"
          style={{
            background: 'var(--muted)',
            color: 'var(--muted-foreground)',
            border: '1px dashed var(--border)',
            fontFamily: FONT,
          }}
        >
          {item.isVideo
            ? <Video size={14} aria-hidden="true" />
            : <ImageIcon size={14} aria-hidden="true" />}
          <span aria-hidden="true">{item.label}</span>
        </div>
      ))}
    </div>
  );
}

// ── Utility: build transcript string from messages ──
function buildTranscript(messages: ChatMessage[]): string {
  return messages
    .map(m => `${m.role === 'user' ? 'You' : 'AI'}: ${m.content}`)
    .join('\n\n');
}

// ── Utility: download plain text file in browser ──
function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function AiCompanion({ entryContext, userName, entryId, isQuickChat = false, variant = 'drawer', onEntryUpdated, onClose, onQuickChatSaved }: AiCompanionProps) {
  const { t, i18n } = useTranslation();
  const { isElite, user } = useAuth();
  const companionName = user?.preferences?.companion_name;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Gates the auto-greet effect until an existing persisted thread (if any) has
  // been fetched — prevents re-greeting a resumed conversation. Mirrored by
  // `isHydratingRef` below (see that ref's comment for why both exist).
  const [isHydratingThread, setIsHydratingThread] = useState(!!entryId);
  const [input, setInput] = useState('');
  const [mode, setMode] = useState('auto');
  const [isLoading, setIsLoading] = useState(false);
  const [showModes, setShowModes] = useState(false);
  // Set only from the server: /api/ai/usage says ai_blocked, or a reply was refused.
  const [aiLocked, setAiLocked] = useState(false);
  const [paywallFeature, setPaywallFeature] = useState<'ai_modes' | 'ai_trial_ended' | null>(null);

  // ── Quick Chat action bar state ──
  const [entryTitle, setEntryTitle] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showBurnConfirm, setShowBurnConfirm] = useState(false);
  const [savedEntryId, setSavedEntryId] = useState<number | null>(null);
  const [burnMode, setBurnMode] = useState(false);
  const [burnDate, setBurnDate] = useState<string>('');
  const [burnTime, setBurnTime] = useState<string>('');
  const [showBurnPicker, setShowBurnPicker] = useState(false);
  const [burnCountdown, setBurnCountdown] = useState<string>('');

  // ── Saved quick chat thread: media kinds and clearing ──
  const [mediaKinds, setMediaKinds] = useState<Record<string, MediaKind>>({});
  // The pending media-records load (photo or video per id). A message sent
  // before it finishes waits for it briefly, so video notes say 'video' and
  // the server adds what is said in the video.
  const mediaKindsLoad = useRef<Promise<Record<string, MediaKind>> | null>(null);
  const [mediaDurations, setMediaDurations] = useState<Record<string, number>>({});
  // Saved quick chat shown as a thread: after messages are sent here, the
  // entry's transcript content is rewritten like the app does (debounced).
  const [transcriptDirty, setTranscriptDirty] = useState(0);
  const pendingTranscriptRef = useRef<{ entryId: number; content: string } | null>(null);
  const transcriptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  const messagesPanelRef = useRef<HTMLDivElement>(null);
  // Scroll bookkeeping (lib/chatScroll): the message count last seen, whether
  // the next change is a saved chat being loaded, and a token so a scroll
  // still waiting for a reply to render is dropped if a newer one starts.
  const scrolledCountRef = useRef(0);
  const loadedChatRef = useRef(false);
  const scrollTokenRef = useRef(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  // Previous entryId across renders — a ref (not state) so comparing it doesn't
  // itself trigger a re-render. 'unset' distinguishes "never run yet" from an
  // actual null entryId.
  const prevEntryIdRef = useRef<number | null | 'unset'>('unset');
  // Mirrors `isHydratingThread` state but updates synchronously. Refs (unlike
  // state) are visible immediately to any code that runs later in the same
  // commit, so the auto-greet effect below reads this instead of the state
  // value to avoid a race: when two entryId transition effects and the
  // auto-greet effect all fire in the same commit, an effect declared later
  // would otherwise see a stale pre-transition snapshot of `isHydratingThread`
  // from its own closure and could fire prematurely.
  const isHydratingRef = useRef(!!entryId);

  // Default title based on current date
  const defaultTitle = `Quick Chat — ${new Date().toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  })}`;

  // Ask the server whether AI is blocked for this account (trial over).
  useEffect(() => {
    if (isElite) {
      setAiLocked(false);
      return;
    }
    aiApi.getUsage().then(res => {
      if (res?.success && res.usage) setAiLocked(res.usage.ai_blocked === true);
    }).catch(() => {});
  }, [isElite]);

  // A refused reply: true when the server said the trial is over.
  const handleTrialEnded = (code: string | undefined): boolean => {
    if (!code || !TRIAL_ENDED_CODES.has(code)) return false;
    setAiLocked(true);
    setPaywallFeature('ai_trial_ended');
    return true;
  };

  // User sends: to the bottom. AI reply: its start to the top of the panel,
  // once it has rendered. Saved chat opened: shown from its first message.
  // Only the panel scrolls, never the page.
  useEffect(() => {
    const panel = messagesPanelRef.current;
    const action = chatScrollAction(scrolledCountRef.current, messages, loadedChatRef.current);
    scrolledCountRef.current = messages.length;
    loadedChatRef.current = false;
    if (!panel || action === 'none') return;
    const token = ++scrollTokenRef.current;
    if (action === 'top') {
      panel.scrollTop = 0;
      return;
    }
    if (action === 'bottom') {
      requestAnimationFrame(() => {
        if (token === scrollTokenRef.current) panel.scrollTo({ top: panel.scrollHeight, behavior: 'smooth' });
      });
      return;
    }
    const replies = panel.querySelectorAll<HTMLElement>('[data-chat-message]');
    const reply = replies[replies.length - 1];
    if (!reply) return;
    afterRendered(reply).then(() => {
      if (token !== scrollTokenRef.current) return;
      const gap = parseFloat(getComputedStyle(panel).paddingTop) || 0;
      const top = scrollTopForElementStart(
        panel.scrollTop, panel.getBoundingClientRect().top, reply.getBoundingClientRect().top, gap);
      panel.scrollTo({ top, behavior: 'smooth' });
    });
  }, [messages]);

  // "Thinking…" appears under the user's message: keep the bottom in view.
  useEffect(() => {
    const panel = messagesPanelRef.current;
    if (!isLoading || !panel) return;
    const token = ++scrollTokenRef.current;
    requestAnimationFrame(() => {
      if (token === scrollTokenRef.current) panel.scrollTo({ top: panel.scrollHeight, behavior: 'smooth' });
    });
  }, [isLoading]);

  useEffect(() => {
    if (editingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [editingTitle]);

  const setHydrating = (value: boolean) => {
    isHydratingRef.current = value;
    setIsHydratingThread(value);
  };

  // Resets everything scoped to "the current chat session" in the Quick Chat
  // action bar — used whenever entryId switches to a different thread so a
  // previous session's state (e.g. a stale savedEntryId) can't leak in.
  const resetChatSessionState = () => {
    setEntryTitle('');
    setEditingTitle(false);
    setIsSaving(false);
    setShowBurnConfirm(false);
    setSavedEntryId(null);
    setBurnMode(false);
    setBurnDate('');
    setBurnTime('');
    setShowBurnPicker(false);
    setBurnCountdown('');
    setMediaKinds({});
    mediaKindsLoad.current = null;
    setMediaDurations({});
    setShowClearConfirm(false);
    setIsClearing(false);
  };

  // Persists one message (with the time it was written) and swaps the local
  // id for the server's once saved. Fire-and-forget at call sites.
  // ── Saved quick chat: keep the entry's transcript in step (as the app does) ──
  // Only messages sent here mark it dirty, so opening a thread never writes.
  const tracksTranscript = variant === 'thread' && isQuickChat && typeof entryId === 'number';
  const markTranscriptDirty = () => {
    if (tracksTranscript) setTranscriptDirty(n => n + 1);
  };

  const cancelTranscriptSave = () => {
    if (transcriptTimerRef.current) clearTimeout(transcriptTimerRef.current);
    transcriptTimerRef.current = null;
    pendingTranscriptRef.current = null;
  };

  // Sends only `content` (a partial PUT): title, burn and input_method stay.
  const flushTranscript = () => {
    const pending = pendingTranscriptRef.current;
    cancelTranscriptSave();
    if (!pending) return;
    journalApi.updateEntry(pending.entryId, { content: pending.content })
      .then(res => {
        if (res?.success && res.entry) onEntryUpdated?.(res.entry);
        else console.error('[AiCompanion] Transcript update failed', { entryId: pending.entryId, code: res?.error?.code });
      })
      .catch(() => console.error('[AiCompanion] Transcript update failed', { entryId: pending.entryId }));
  };

  useEffect(() => {
    if (transcriptDirty === 0 || !tracksTranscript || typeof entryId !== 'number') return;
    const media: Record<string, { kind: MediaKind; durationSeconds?: number }> = {};
    for (const [id, kind] of Object.entries(mediaKinds)) media[id] = { kind, durationSeconds: mediaDurations[id] };
    const content = buildQuickChatTranscript(
      (key, options) => i18n.t(key, options) as string,
      messages.filter(m => !m.localOnly),
      media,
    );
    pendingTranscriptRef.current = { entryId, content };
    if (transcriptTimerRef.current) clearTimeout(transcriptTimerRef.current);
    transcriptTimerRef.current = setTimeout(flushTranscript, 1500);
  }, [transcriptDirty]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the thread (or switching entry) saves what is still pending.
  useEffect(() => () => flushTranscript(), [entryId]); // eslint-disable-line react-hooks/exhaustive-deps

  const persistMessage = async (id: number, msg: ChatMessage) => {
    const res = await aiMessagesApi.saveMessage(id, msg.role, msg.content, msg.timestamp.toISOString());
    const savedId = res?.id ?? res?.data?.id;
    if (res?.success && savedId != null) {
      setMessages(prev => prev.map(m => (m.id === msg.id ? { ...m, id: String(savedId) } : m)));
    } else {
      throw new Error(res?.error?.code || 'SAVE_FAILED');
    }
  };

  // Drives every entryId transition: initial mount, an ephemeral Quick Chat
  // getting autosaved into a real entry, switching between two saved entries'
  // threads while the drawer stays open, and a saved entry's thread going back
  // to ephemeral. The component now stays mounted across all of these (no more
  // `key`-based remount in Dashboard), since remounting used to destroy an
  // in-progress ephemeral chat the instant autosave assigned it an entryId.
  useEffect(() => {
    const prevEntryId = prevEntryIdRef.current;
    const isFirstRun = prevEntryId === 'unset';
    prevEntryIdRef.current = entryId ?? null;
    let cancelled = false;

    const hydrateFromServer = async (id: number) => {
      setHydrating(true);
      try {
        const res = await aiMessagesApi.getMessages(id);
        if (cancelled) return;
        if (res.success && Array.isArray(res.messages) && res.messages.length > 0) {
          const loaded: ChatMessage[] = res.messages.map((m: AiMessageRecord) => ({
            id: String(m.id),
            role: m.role,
            content: m.content ?? '',
            timestamp: parseServerTime(m.client_created_at || m.created_at),
            mediaIds: Array.isArray(m.media_ids) && m.media_ids.length > 0
              ? m.media_ids.map(mid => String(mid).toLowerCase())
              : undefined,
          }));
          loadedChatRef.current = true;
          setMessages(loaded);
          if (loaded.some(m => m.mediaIds)) {
            // Photo or video? Only the metadata records say; until they load
            // (or if they can't), placeholders read as photos.
            mediaKindsLoad.current = aiMessagesApi.getMediaRecords(id).then(mr => {
              const kinds: Record<string, MediaKind> = {};
              if (cancelled || !mr?.success || !Array.isArray(mr.media)) return kinds;
              const durations: Record<string, number> = {};
              for (const r of mr.media as MediaRecord[]) {
                if (r.client_media_id && (r.media_type === 'image' || r.media_type === 'video')) {
                  const key = r.client_media_id.toLowerCase();
                  kinds[key] = r.media_type;
                  if (typeof r.duration_seconds === 'number') durations[key] = r.duration_seconds;
                }
              }
              setMediaKinds(kinds);
              setMediaDurations(durations);
              return kinds;
            }).catch(() => ({} as Record<string, MediaKind>));
          }
        }
      } catch (err) {
        console.error('[AiCompanion] Failed to load persisted AI thread', { entryId: id, error: err });
      } finally {
        if (!cancelled) setHydrating(false);
      }
    };

    // Uploads whatever's currently in local `messages` (an in-progress
    // ephemeral Quick Chat) to the newly-autosaved entry, one at a time and in
    // order. Each carries client_created_at, so the thread keeps the order the
    // messages were written in.
    const migrateEphemeralMessages = async (id: number) => {
      if (messages.length === 0) return;
      for (const m of messages) {
        try {
          await persistMessage(id, m);
        } catch (err) {
          console.error('[AiCompanion] Failed to migrate ephemeral message to entry', { entryId: id, role: m.role, error: err });
        }
      }
      if (!cancelled) toast.success(t('aiCompanion_threadAttached'));
    };

    if (isFirstRun) {
      if (entryId) {
        hydrateFromServer(entryId);
      } else {
        setHydrating(false);
      }
    } else if (prevEntryId == null && typeof entryId === 'number') {
      // Ephemeral Quick Chat just got attached to a newly-autosaved entry.
      // Local `messages` are left untouched (not cleared) — only uploaded.
      migrateEphemeralMessages(entryId);
    } else if (typeof prevEntryId === 'number' && typeof entryId === 'number' && prevEntryId !== entryId) {
      // Switching between two different saved entries' threads.
      resetChatSessionState();
      setMessages([]);
      hydrateFromServer(entryId);
    } else if (typeof prevEntryId === 'number' && !entryId) {
      // Back to a clean ephemeral Quick Chat.
      resetChatSessionState();
      setMessages([]);
      setHydrating(false);
    }

    return () => { cancelled = true; };
  }, [entryId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-greet when entry context is provided — fires once, shows only AI response.
  // Waits for thread hydration to finish first so a resumed conversation (non-empty
  // `messages`) is never re-greeted. Checks the ref (not the `isHydratingThread`
  // state) — see isHydratingRef's declaration for why the ref is the one that's
  // race-safe within a single commit; `isHydratingThread` is still a dependency
  // here purely to force this effect to re-evaluate once hydration completes.
  useEffect(() => {
    if (isHydratingRef.current) return;
    if (!entryContext || messages.length > 0) return;
    const autoGreet = async () => {
      if (aiLocked) return;
      setIsLoading(true);
      try {
        const registerProfile = user?.preferences?.register_profile || 'general';
        const res = await aiApi.sendMessage(
          'I just wrote something. What do you notice?',
          mode,
          entryContext,
          [],
          userName,
          registerProfile,
          i18n.language
        );
        if (res.success && res.response) {
          const greet: ChatMessage = {
            id: Date.now().toString(),
            role: 'assistant',
            content: res.response,
            timestamp: new Date(),
          };
          setMessages([greet]);
          if (entryId) {
            persistMessage(entryId, greet).catch(err => {
              console.error('[AiCompanion] Failed to persist auto-greet reply', { entryId, role: 'assistant', error: err });
            });
          }
        } else {
          handleTrialEnded(res?.error?.code);
        }
      } catch {
        // silent fail — user can still type manually
      } finally {
        setIsLoading(false);
      }
    };
    autoGreet();
  }, [entryContext, isHydratingThread]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleModeSelect = (modeId: string) => {
    if (!isElite && !FREE_MODES.includes(modeId)) {
      setPaywallFeature('ai_modes');
      setShowModes(false);
      return;
    }
    setMode(modeId);
    setShowModes(false);
  };

  const handleSend = async () => {
    const msg = input.trim();
    if (!msg || isLoading) return;

    if (aiLocked) {
      setPaywallFeature('ai_trial_ended');
      return;
    }

    const userMsg: ChatMessage = {
      id: Date.now().toString(),
      role: 'user',
      content: msg,
      timestamp: new Date(),
    };
    setMessages(prev => [...prev, userMsg]);
    markTranscriptDirty();
    setInput('');
    setIsLoading(true);

    if (entryId) {
      persistMessage(entryId, userMsg).catch(err => {
        console.error('[AiCompanion] Failed to persist user message', { entryId, role: 'user', error: err });
      });
    }

    // Quick chat turns that had media carry their ids with a not_on_device
    // note each (the files are only on the phone); never attachments. Videos
    // say so (kind: 'video'): the server then adds what is said in them.
    let kinds = mediaKinds;
    if (hasUnknownMediaKind(messages, isQuickChat, kinds) && mediaKindsLoad.current) {
      kinds = { ...kinds, ...(await withTimeout(mediaKindsLoad.current, 3000, {})) };
    }
    const history: CompanionHistoryTurn[] = buildCompanionHistory(messages, isQuickChat, kinds);

    try {
      const registerProfile = user?.preferences?.register_profile || 'general';
      const res = await aiApi.sendMessage(msg, mode, entryContext, history, userName, registerProfile, i18n.language);
      if (res.success && res.response) {
        const aiMsg: ChatMessage = {
          id: (Date.now() + 1).toString(),
          role: 'assistant',
          content: res.response,
          timestamp: new Date(),
        };
        setMessages(prev => [...prev, aiMsg]);
        markTranscriptDirty();
        if (entryId) {
          persistMessage(entryId, aiMsg).catch(err => {
            console.error('[AiCompanion] Failed to persist assistant message', { entryId, role: 'assistant', error: err });
          });
        }
      } else {
        const errorCode = res.error?.code;
        if (handleTrialEnded(errorCode)) {
          // upgrade screen is open; never show the server's text
        } else if (errorCode === 'ELITE_ONLY' || errorCode === 'MODE_RESTRICTED') {
          setPaywallFeature('ai_modes');
        } else if (errorCode === 'AI_CONSENT_DECLINED') {
          toast(res.error?.message);
        } else {
          const errorMsg = res.error?.message || 'AI companion is unavailable right now.';
          toast.error(errorMsg);
          const aiMsg: ChatMessage = {
            id: (Date.now() + 1).toString(),
            role: 'assistant',
            content: `*${errorMsg}*`,
            timestamp: new Date(),
            localOnly: true,
          };
          setMessages(prev => [...prev, aiMsg]);
        }
      }
    } catch {
      toast.error('Failed to reach AI companion');
    }
    setIsLoading(false);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  // ── Save chat as journal entry ──
  const handleSave = async () => {
    if (messages.length === 0) return;
    setIsSaving(true);
    const title = entryTitle.trim() || defaultTitle;
    const content = buildTranscript(messages);
    try {
      const res = await journalApi.createEntry({
        title,
        content,
        input_method: 'ai_quick_chat',
        // type is passed as extra field — backend now accepts it
        ...(({ type: 'chat' } as unknown) as object),
      } as Parameters<typeof journalApi.createEntry>[0]);

      if (res && (res.success || res.id || res.entry)) {
        const id = res.id ?? res.entry?.id ?? null;
        setSavedEntryId(id);
        toast.success(t('aiCompanion_savedEntry', { title }));
        onQuickChatSaved?.();
        setEntryTitle('');
        setEditingTitle(false);
      } else {
        toast.error(res?.error?.message || 'Failed to save entry');
      }
    } catch {
      toast.error('Failed to save entry');
    }
    setIsSaving(false);
  };

  // ── Export transcript as .txt download ──
  const handleExportTxt = () => {
    if (messages.length === 0) return;
    const title = entryTitle.trim() || defaultTitle;
    const transcript = `${title}\n${'─'.repeat(title.length)}\n\n${buildTranscript(messages)}`;
    const filename = `${title.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.txt`;
    downloadTextFile(filename, transcript);
    toast.success(t('aiCompanion_exportedTxt'));
  };

  // ── Export saved entry as PDF (download or email) ──
  const handleExportPdf = async (delivery: 'download' | 'email') => {
    if (!savedEntryId) {
      toast.error('Save the chat first before exporting as PDF');
      return;
    }
    try {
      await exportApi.exportEntry(savedEntryId, delivery);
      toast.success(delivery === 'email' ? 'PDF sent to your email' : 'PDF downloaded');
    } catch {
      toast.error('Export failed');
    }
  };

  // ── Burn mode: save with scheduled burn date ──
  const handleBurnSchedule = async () => {
    if (!burnDate || !burnTime) {
      toast.error('Please select both a date and time');
      return;
    }
    const endTime = new Date(`${burnDate}T${burnTime}`);
    if (endTime <= new Date()) {
      toast.error('Burn time must be in the future');
      return;
    }
    if (messages.length === 0) return;
    setIsSaving(true);
    const title = entryTitle.trim() || defaultTitle;
    const content = buildTranscript(messages);
    try {
      const res = await journalApi.createEntry({
        title,
        content,
        input_method: 'ai_quick_chat',
        burn_mode: true,
        end_time: endTime.toISOString(),
        ...({ type: 'chat' } as object),
      } as Parameters<typeof journalApi.createEntry>[0]);

      if (res && (res.success || res.id || res.entry)) {
        const id = res.id ?? res.entry?.id ?? null;
        setSavedEntryId(id);
        setBurnMode(true);
        setShowBurnPicker(false);
        onQuickChatSaved?.();
        // Start countdown
        const tick = () => {
          const diff = endTime.getTime() - Date.now();
          if (diff <= 0) { setBurnCountdown('Burning...'); return; }
          const d = Math.floor(diff / 86400000);
          const h = Math.floor((diff % 86400000) / 3600000);
          const m = Math.floor((diff % 3600000) / 60000);
          const s = Math.floor((diff % 60000) / 1000);
          setBurnCountdown(d > 0 ? `Burns in ${d}d ${h}h ${m}m` : `Burns in ${h}h ${m}m ${s}s`);
        };
        tick();
        const interval = setInterval(tick, 1000);
        // Clean up interval after burn time
        setTimeout(() => clearInterval(interval), endTime.getTime() - Date.now() + 1000);
        toast.success(`Saved — will burn ${endTime.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
      } else {
        toast.error(res?.error?.message || 'Failed to save with burn mode');
      }
    } catch {
      toast.error('Failed to save with burn mode');
    }
    setIsSaving(false);
  };

  // ── Burn / clear chat immediately (discard) ──
  const handleBurn = () => {
    setMessages([]);
    setSavedEntryId(null);
    setEntryTitle('');
    setBurnMode(false);
    setBurnDate('');
    setBurnTime('');
    setBurnCountdown('');
    setShowBurnConfirm(false);
    toast.success(t('aiCompanion_chatCleared'));
  };

  // ── Clear a saved quick chat thread (server-side; deletes its media records) ──
  const handleClearSavedChat = async () => {
    if (!entryId || isClearing) return;
    setIsClearing(true);
    try {
      const res = await aiMessagesApi.deleteMessages(entryId);
      if (res?.success) {
        cancelTranscriptSave();
        setMessages([]);
        setMediaKinds({});
        mediaKindsLoad.current = null;
        setShowClearConfirm(false);
        toast.success(t('aiCompanion_chatCleared'));
      } else {
        toast.error(t('common_networkError'));
      }
    } catch {
      toast.error(t('common_networkError'));
    }
    setIsClearing(false);
  };

  const currentMode = AI_MODES.find(m => m.id === mode) || AI_MODES[0];
  const hasMessages = messages.length > 0;
  const chatHasMedia = isQuickChat && messages.some(m => m.mediaIds && m.mediaIds.length > 0);
  const canClearSavedChat = isQuickChat && !!entryId && hasMessages;

  const clearConfirmBody = (
    <>
      <p className="text-xs mb-2" style={{ color: 'var(--foreground)', fontFamily: FONT }}>
        {t('aiCompanion_discardConfirm')}
      </p>
      {chatHasMedia && (
        <p className="text-xs mb-2 font-semibold" style={{ color: '#ef4444', fontFamily: FONT }}>
          {t('aiCompanion_clearDeletesMedia')}
        </p>
      )}
    </>
  );

  return (
    <>
      <div className="h-full flex flex-col" style={{ width: variant === 'thread' ? '100%' : 380, backgroundColor: 'var(--card)' }}>

        {/* ── Header ── */}
        <div
          className="flex items-center justify-between px-4 py-3"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          <div className="flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-full flex items-center justify-center"
              style={{ background: `rgba(201,168,76,0.1)` }}
            >
              <img
                src={getLogoSrc(i18n.language, isElite)}
                alt="diAry"
                style={{ height: '28px', width: 'auto' }}
              />
            </div>
            <div>
              <h3
                className="text-sm font-semibold tracking-wide"
                style={{ color: 'var(--foreground)', fontFamily: FONT }}
              >
                {companionName || t('aiCompanion_title')}
              </h3>
              <button
                onClick={() => setShowModes(!showModes)}
                className="text-xs flex items-center gap-1 hover:underline"
                style={{ color: GOLD_DARK, fontFamily: FONT, fontWeight: 600 }}
              >
                {currentMode.icon} {t(`aiMode_${mode}_label`)} {t('aiCompanion_mode')}
                <ChevronDown size={10} />
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {isElite && (
              <div
                className="px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1"
                style={{ backgroundColor: 'rgba(201,168,76,0.1)', color: GOLD_DARK, fontFamily: FONT }}
              >
                <Crown size={10} /> {t('aiCompanion_unlimited')}
              </div>
            )}
            {canClearSavedChat && (
              <button
                onClick={() => setShowClearConfirm(v => !v)}
                aria-label={t('aiCompanion_clearChat')}
                aria-expanded={showClearConfirm}
                title={t('aiCompanion_clearChat')}
                className="p-1.5 rounded-lg hover:bg-accent transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A84C]"
                style={{ color: 'var(--muted-foreground)' }}
              >
                <Trash2 size={16} aria-hidden="true" />
              </button>
            )}
            {variant === 'drawer' && (
              <button
                onClick={onClose}
                className="p-1.5 rounded-lg hover:bg-accent transition-colors"
                style={{ color: 'var(--muted-foreground)' }}
              >
                <X size={16} />
              </button>
            )}
          </div>
        </div>

        {/* ── Clear a saved quick chat (confirm; warns when it has media) ── */}
        <AnimatePresence>
          {canClearSavedChat && showClearConfirm && (
            <motion.div
              role="alertdialog"
              aria-label={t('aiCompanion_clearChat')}
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className="mx-3 my-2 px-3 py-2 rounded-lg"
              style={{ backgroundColor: 'rgba(239,68,68,0.06)', border: '1px solid rgba(239,68,68,0.2)' }}
              onKeyDown={e => { if (e.key === 'Escape') setShowClearConfirm(false); }}
            >
              {clearConfirmBody}
              <div className="flex gap-2">
                <button
                  onClick={handleClearSavedChat}
                  disabled={isClearing}
                  className="flex-1 py-1 rounded-md text-xs font-semibold transition-colors disabled:opacity-50 flex items-center justify-center gap-1"
                  style={{ backgroundColor: '#ef4444', color: '#fff', fontFamily: FONT }}
                >
                  {isClearing && <Loader2 size={11} className="animate-spin" aria-hidden="true" />}
                  {t('aiCompanion_yesDiscard')}
                </button>
                <button
                  autoFocus
                  onClick={() => setShowClearConfirm(false)}
                  className="flex-1 py-1 rounded-md text-xs transition-colors"
                  style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)', fontFamily: FONT }}
                >
                  {t('common_cancel')}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ── Mode selector ── */}
        {showModes && (
          <motion.div
            className="px-3 py-2 space-y-1"
            style={{ borderBottom: '1px solid var(--border)' }}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
          >
            {AI_MODES.map(m => {
              const isRestricted = !isElite && !FREE_MODES.includes(m.id);
              return (
                <button
                  key={m.id}
                  onClick={() => handleModeSelect(m.id)}
                  className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left transition-colors relative"
                  style={{
                    backgroundColor: mode === m.id ? 'rgba(201,168,76,0.08)' : 'transparent',
                    color: mode === m.id ? GOLD_DARK : 'var(--foreground)',
                    opacity: isRestricted ? 0.7 : 1,
                  }}
                >
                  <span className="text-lg">{m.icon}</span>
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium" style={{ fontFamily: FONT }}>{t(`aiMode_${m.id}_label`)}</p>
                      {isRestricted && (
                        <span
                          className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold"
                          style={{ backgroundColor: 'rgba(201,168,76,0.15)', color: GOLD_DARK }}
                        >
                          <Lock size={8} /> ELITE
                        </span>
                      )}
                    </div>
                    <p className="text-xs" style={{ color: 'var(--muted-foreground)', fontFamily: FONT }}>{t(`aiMode_${m.id}_description`)}</p>
                  </div>
                </button>
              );
            })}
          </motion.div>
        )}

        {/* ── Quick Chat Action Bar (visible when messages exist) ── */}
        <AnimatePresence>
          {hasMessages && !entryId && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              style={{ borderBottom: '1px solid var(--border)', overflow: 'hidden' }}
            >
              <div className="px-3 py-2">
                {/* Title row */}
                <div className="flex items-center gap-2 mb-2">
                  {editingTitle ? (
                    <input
                      ref={titleInputRef}
                      type="text"
                      value={entryTitle}
                      onChange={e => setEntryTitle(e.target.value)}
                      onBlur={() => setEditingTitle(false)}
                      onKeyDown={e => { if (e.key === 'Enter') setEditingTitle(false); }}
                      placeholder={defaultTitle}
                      className="flex-1 text-xs px-2 py-1 rounded-md focus:outline-none"
                      style={{
                        border: `1px solid ${GOLD}`,
                        backgroundColor: 'var(--background)',
                        color: 'var(--foreground)',
                        fontFamily: FONT,
                      }}
                    />
                  ) : (
                    <button
                      onClick={() => setEditingTitle(true)}
                      className="flex-1 text-left text-xs px-2 py-1 rounded-md transition-colors hover:bg-accent truncate"
                      style={{ color: 'var(--muted-foreground)', fontFamily: FONT }}
                    >
                      {entryTitle || defaultTitle}
                    </button>
                  )}
                  {savedEntryId && (
                    <span className="flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full"
                      style={{ backgroundColor: 'rgba(34,197,94,0.1)', color: '#16a34a', fontFamily: FONT }}>
                      <Check size={9} /> Saved
                    </span>
                  )}
                </div>

                {/* Action buttons */}
                <div className="flex gap-1.5">
                  {/* Save */}
                  <button
                    onClick={handleSave}
                    disabled={isSaving}
                    title="Save as journal entry"
                    className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition-all hover:scale-[1.02] disabled:opacity-50"
                    style={{
                      fontFamily: FONT,
                      backgroundColor: 'rgba(201,168,76,0.12)',
                      color: GOLD_DARK,
                      border: `1px solid rgba(201,168,76,0.25)`,
                    }}
                  >
                    {isSaving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                    {t('aiCompanion_save')}
                  </button>

                  {/* Export */}
                  <div className="relative flex-1">
                    <button
                      onClick={handleExportTxt}
                      onContextMenu={(e) => { e.preventDefault(); }}
                      title="Export as text file (right-click for more)"
                      className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition-all hover:scale-[1.02]"
                      style={{
                        fontFamily: FONT,
                        backgroundColor: 'var(--muted)',
                        color: 'var(--foreground)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <Download size={12} />
                      {t('aiCompanion_export')}
                    </button>
                    {savedEntryId && (
                      <div className="absolute top-full left-0 right-0 mt-1 rounded-lg overflow-hidden shadow-lg z-10"
                        style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
                        <button onClick={handleExportTxt}
                          className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-accent transition-colors"
                          style={{ fontFamily: FONT, color: 'var(--foreground)' }}>
                          <FileText size={11} /> {t('aiCompanion_downloadTxt')}
                        </button>
                        <button onClick={() => handleExportPdf('download')}
                          className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-accent transition-colors"
                          style={{ fontFamily: FONT, color: 'var(--foreground)' }}>
                          <Download size={11} /> {t('aiCompanion_downloadPdf')}
                        </button>
                        <button onClick={() => handleExportPdf('email')}
                          className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-accent transition-colors"
                          style={{ fontFamily: FONT, color: 'var(--foreground)' }}>
                          <Mail size={11} /> {t('aiCompanion_emailPdf')}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Burn */}
                  <button
                    onClick={() => burnMode ? setShowBurnConfirm(true) : setShowBurnPicker(true)}
                    title={burnMode ? 'Discard chat' : 'Schedule burn'}
                    className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all hover:scale-[1.02]"
                    style={{
                      fontFamily: FONT,
                      backgroundColor: 'rgba(239,68,68,0.08)',
                      color: '#ef4444',
                      border: '1px solid rgba(239,68,68,0.2)',
                    }}
                  >
                    <Flame size={12} />
                    {t('aiCompanion_burn')}
                  </button>
                </div>
              </div>

              {/* Burn confirmation — immediate discard */}
              <AnimatePresence>
                {showBurnConfirm && (
                  <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    className="mx-3 mb-2 px-3 py-2 rounded-lg"
                    style={{ backgroundColor: 'rgba(239,68,68,0.06)', border: '1px solid rgba(239,68,68,0.2)' }}
                  >
                    {clearConfirmBody}
                    <div className="flex gap-2">
                      <button
                        onClick={handleBurn}
                        className="flex-1 py-1 rounded-md text-xs font-semibold transition-colors"
                        style={{ backgroundColor: '#ef4444', color: '#fff', fontFamily: FONT }}
                      >
                        {t('aiCompanion_yesDiscard')}
                      </button>
                      <button
                        onClick={() => setShowBurnConfirm(false)}
                        className="flex-1 py-1 rounded-md text-xs transition-colors"
                        style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)', fontFamily: FONT }}
                      >
                        {t('common_cancel')}
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Burn date/time picker */}
              <AnimatePresence>
                {showBurnPicker && (
                  <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    className="mx-3 mb-2 px-3 py-3 rounded-lg"
                    style={{ backgroundColor: 'rgba(239,68,68,0.06)', border: '1px solid rgba(239,68,68,0.2)' }}
                  >
                    <p className="text-xs font-semibold mb-2 flex items-center gap-1.5"
                      style={{ color: '#ef4444', fontFamily: FONT }}>
                      <Flame size={11} /> {t('aiCompanion_scheduleBurn')}
                    </p>
                    <p className="text-xs mb-3" style={{ color: 'var(--muted-foreground)', fontFamily: FONT }}>
                      {t('aiCompanion_burnSaveNote')}
                    </p>
                    <div className="flex gap-2 mb-3">
                      <input
                        type="date"
                        value={burnDate}
                        min={new Date().toISOString().split('T')[0]}
                        onChange={(e) => setBurnDate(e.target.value)}
                        className="flex-1 rounded-md px-2 py-1.5 text-xs"
                        style={{
                          fontFamily: FONT,
                          backgroundColor: 'var(--background)',
                          border: '1px solid var(--border)',
                          color: 'var(--foreground)',
                        }}
                      />
                      <input
                        type="time"
                        value={burnTime}
                        onChange={(e) => setBurnTime(e.target.value)}
                        className="flex-1 rounded-md px-2 py-1.5 text-xs"
                        style={{
                          fontFamily: FONT,
                          backgroundColor: 'var(--background)',
                          border: '1px solid var(--border)',
                          color: 'var(--foreground)',
                        }}
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={handleBurnSchedule}
                        disabled={isSaving || !burnDate || !burnTime}
                        className="flex-1 py-1.5 rounded-md text-xs font-semibold transition-colors disabled:opacity-50"
                        style={{ backgroundColor: '#ef4444', color: '#fff', fontFamily: FONT }}
                      >
                        {isSaving ? t('common_saving') : t('aiCompanion_setBurnTime')}
                      </button>
                      <button
                        onClick={() => setShowBurnPicker(false)}
                        className="flex-1 py-1.5 rounded-md text-xs transition-colors"
                        style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)', fontFamily: FONT }}
                      >
                        {t('common_cancel')}
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Burn countdown pill */}
              <AnimatePresence>
                {burnMode && burnCountdown && (
                  <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className="mx-3 mb-2 px-3 py-1.5 rounded-lg flex items-center gap-1.5"
                    style={{ backgroundColor: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)' }}
                  >
                    <Clock size={11} style={{ color: '#ef4444', flexShrink: 0 }} />
                    <span className="text-xs" style={{ color: '#ef4444', fontFamily: FONT }}>
                      {burnCountdown}
                    </span>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ── Messages ── */}
        <div ref={messagesPanelRef} className="flex-1 overflow-y-auto diary-scrollbar px-4 py-4 space-y-4">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-4">
              <img
                src={getLogoSrc(i18n.language, isElite)}
                alt="diAry"
                style={{ height: '64px', width: 'auto', opacity: 0.9, marginBottom: '16px' }}
              />
              <h4
                className="text-lg mb-2 font-semibold"
                style={{ fontFamily: FONT, color: 'var(--foreground)' }}
              >
                {companionName || t('aiCompanion_emptyTitle')}
              </h4>
              <p
                className="text-sm leading-relaxed"
                style={{ color: 'var(--muted-foreground)', fontFamily: FONT }}
              >
                {t('aiCompanion_emptyBody')}
              </p>
              {entryContext && (
                <p
                  className="text-xs mt-4 px-3 py-2 rounded-lg"
                  style={{ background: 'var(--muted)', color: 'var(--muted-foreground)', fontFamily: FONT }}
                >
                  {t('aiCompanion_entryContext')}
                </p>
              )}
            </div>
          ) : (
            messages.map(msg => {
              const media = isQuickChat && msg.mediaIds && msg.mediaIds.length > 0 ? msg.mediaIds : null;
              const hasText = msg.content.trim().length > 0;
              return (
              <div
                key={msg.id}
                data-chat-message={msg.role}
                className={`flex flex-col gap-1.5 ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                {media && (
                  <MediaPlaceholders ids={media} kinds={mediaKinds} alignEnd={msg.role === 'user'} />
                )}
                {(hasText || !media) && (
                <div
                  className="max-w-[85%] px-4 py-3 rounded-2xl text-sm leading-relaxed"
                  style={msg.role === 'user' ? {
                    background: `linear-gradient(135deg, ${GOLD_DARK}, ${GOLD})`,
                    color: '#FFF9F0',
                    borderBottomRightRadius: '4px',
                    fontFamily: FONT,
                  } : {
                    background: 'var(--muted)',
                    color: 'var(--foreground)',
                    borderBottomLeftRadius: '4px',
                    fontFamily: FONT,
                  }}
                >
                  {msg.role === 'assistant' ? (
                    <Streamdown>{msg.content}</Streamdown>
                  ) : (
                    msg.content
                  )}
                </div>
                )}
              </div>
              );
            })
          )}
          {isLoading && (
            <div className="flex justify-start">
              <div className="px-4 py-3 rounded-2xl" style={{ background: 'var(--muted)' }}>
                <div className="flex items-center gap-2">
                  <Loader2 size={14} className="animate-spin" style={{ color: GOLD }} />
                  <span className="text-sm" style={{ color: 'var(--muted-foreground)', fontFamily: FONT }}>{t('aiCompanion_thinking')}</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ── Input ── */}
        <div className="px-4 py-3" style={{ borderTop: '1px solid var(--border)' }}>
          {aiLocked ? (
            <button
              onClick={() => setPaywallFeature('ai_trial_ended')}
              className="w-full py-3 rounded-xl text-sm font-medium flex items-center justify-center gap-2 transition-all hover:scale-[1.01]"
              style={{
                fontFamily: FONT,
                backgroundColor: 'rgba(201,168,76,0.1)',
                color: GOLD_DARK,
                border: '1px solid rgba(201,168,76,0.3)',
              }}
            >
              <Crown size={14} />
              {t('aiCompanion_upgradeBtn')}
            </button>
          ) : (
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('aiCompanion_placeholder')}
                rows={1}
                className="flex-1 px-4 py-2.5 rounded-xl text-sm resize-none focus:outline-none transition-shadow"
                style={{
                  border: '1px solid var(--border)',
                  backgroundColor: 'var(--background)',
                  color: 'var(--foreground)',
                  fontFamily: FONT,
                  maxHeight: '120px',
                }}
                onFocus={(e) => { e.currentTarget.style.boxShadow = `0 0 0 2px rgba(201,168,76,0.2)`; }}
                onBlur={(e) => { e.currentTarget.style.boxShadow = 'none'; }}
                onInput={(e) => {
                  const t = e.currentTarget;
                  t.style.height = 'auto';
                  t.style.height = Math.min(t.scrollHeight, 120) + 'px';
                }}
              />
              <button
                onClick={handleSend}
                disabled={!input.trim() || isLoading}
                className="p-2.5 rounded-xl transition-all disabled:opacity-40"
                style={{ background: `linear-gradient(135deg, ${GOLD_DARK}, ${GOLD})`, color: '#FFF9F0' }}
              >
                <Send size={16} />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Paywall Modal */}
      <PaywallModal
        isOpen={!!paywallFeature}
        onClose={() => setPaywallFeature(null)}
        feature={paywallFeature || 'general'}
      />
    </>
  );
}
