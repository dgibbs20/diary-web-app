/**
 * The quick chat transcript the app keeps as the entry's content, built the
 * same way on the web so either side can rewrite it.
 *
 * Matches the app (diary Flutter, feature/media-phase-3):
 * - lib/presentation/journal/ui/ai_chat_screen.dart `_transcriptOf`:
 *   each message is "<speaker>: <body>", messages joined by a blank line;
 *   body = [markers, content] without empty parts, joined by a space;
 *   speaker = aiChatSpeakerYou for 'user', else aiChatSpeakerAI.
 * - lib/presentation/journal/media/chat_thread_media_widgets.dart
 *   `chatMediaTranscriptMarkers`: one marker per media id, joined by a space;
 *   a photo (or anything not known to be a video) is aiChatExportPhoto, a
 *   video is aiChatExportVideo(duration) or aiChatExportVideoNoDuration.
 * - lib/presentation/journal/media/media_widgets.dart `formatMediaDuration`:
 *   seconds rounded, "m:ss".
 * The strings are the app's own translations (web keys aiCompanion_transcript*
 * and aiCompanion_export*), so a transcript reads the same from either side.
 */

export interface TranscriptMessage {
  role: 'user' | 'assistant';
  content: string;
  mediaIds?: string[];
}

export interface TranscriptMediaInfo {
  kind: 'image' | 'video';
  durationSeconds?: number | null;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

export function formatMediaDuration(seconds: number): string {
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function transcriptMarkers(
  t: Translate,
  ids: string[] | undefined,
  media: Record<string, TranscriptMediaInfo>,
): string {
  if (!ids || ids.length === 0) return '';
  return ids.map(id => {
    const info = media[id];
    if (!info || info.kind !== 'video') return t('aiCompanion_exportPhoto');
    const s = info.durationSeconds;
    return s == null
      ? t('aiCompanion_exportVideoNoDuration')
      : t('aiCompanion_exportVideo', { duration: formatMediaDuration(s) });
  }).join(' ');
}

export function buildQuickChatTranscript(
  t: Translate,
  messages: TranscriptMessage[],
  media: Record<string, TranscriptMediaInfo>,
): string {
  return messages.map(m => {
    const speaker = m.role === 'user' ? t('aiCompanion_transcriptYou') : t('aiCompanion_transcriptAi');
    const markers = transcriptMarkers(t, m.mediaIds, media);
    const body = [markers, m.content].filter(part => part.length > 0).join(' ');
    return `${speaker}: ${body}`;
  }).join('\n\n');
}
