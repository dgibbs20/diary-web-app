// Quick chat history for /api/ai/companion from the web (backend
// src/services/chat_media.py). The web never has the photo/video files (they
// stay on the phone), so a turn's media goes as its ids plus a not_on_device
// note each; never attachments. A video's note says kind: 'video', and the
// server then adds what is said in it (the transcript on the video's media
// record). Without a kind the server checks the records itself.
import type { CompanionHistoryTurn } from './api';

export type MediaKind = 'image' | 'video';

export interface HistoryMessage {
  role: string;
  content: string;
  mediaIds?: string[];
}

export function buildCompanionHistory(
  messages: HistoryMessage[],
  isQuickChat: boolean,
  kinds: Record<string, MediaKind>,
): CompanionHistoryTurn[] {
  return messages.map(m => {
    const ids = isQuickChat && m.role === 'user' ? m.mediaIds : undefined;
    if (!ids || ids.length === 0) return { role: m.role, content: m.content };
    return {
      role: m.role,
      content: m.content,
      media_ids: ids,
      media_notes: ids.map(id => ({
        id,
        reason: 'not_on_device' as const,
        ...(kinds[id] ? { kind: kinds[id] } : {}),
      })),
    };
  });
}

/** Whether some quick chat media in [messages] isn't known as photo or video yet. */
export function hasUnknownMediaKind(
  messages: HistoryMessage[],
  isQuickChat: boolean,
  kinds: Record<string, MediaKind>,
): boolean {
  return isQuickChat && messages.some(m => m.role === 'user' && (m.mediaIds ?? []).some(id => !kinds[id]));
}

/** [p]'s value, or [fallback] if it takes longer than [ms] or fails. */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(fallback), ms);
    p.then(
      v => { clearTimeout(timer); resolve(v); },
      () => { clearTimeout(timer); resolve(fallback); },
    );
  });
}
