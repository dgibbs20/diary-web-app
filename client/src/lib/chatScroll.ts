/**
 * Where the AI chat scrolls when its message list changes.
 *
 * - The user sends a message: to the bottom (their message and "thinking…").
 * - An AI reply arrives: the START of that reply goes to the top of the chat
 *   panel, so a long reply is read from its first line, not its last.
 * - A saved chat is opened (messages loaded from the server): no animated
 *   scroll; the panel shows the chat from its beginning.
 * - Anything else (an id swapped after saving, a clear, an edit): nothing.
 */

export type ChatScrollAction = 'none' | 'bottom' | 'replyStart' | 'top';

export interface ScrollableMessage {
  role: 'user' | 'assistant' | string;
}

/** What to do after the list went from `prevCount` messages to `messages`.
 * `loaded` is true when this change is a saved chat being loaded. */
export function chatScrollAction(
  prevCount: number,
  messages: readonly ScrollableMessage[],
  loaded: boolean,
): ChatScrollAction {
  if (loaded) return 'top';
  if (messages.length <= prevCount) return 'none';
  const newest = messages[messages.length - 1];
  return newest.role === 'assistant' ? 'replyStart' : 'bottom';
}

/** The container scrollTop that puts an element's top edge `gap` px below
 * the container's top edge (both rects from getBoundingClientRect). */
export function scrollTopForElementStart(
  containerScrollTop: number,
  containerTop: number,
  elementTop: number,
  gap: number,
): number {
  return Math.max(0, containerScrollTop + (elementTop - containerTop) - gap);
}

/** Resolves once `el` has rendered: web fonts and its images have loaded
 * (never waits longer than `maxMs`), then two frames for layout. */
export async function afterRendered(el: HTMLElement, maxMs = 1500): Promise<void> {
  const waits: Promise<unknown>[] = [];
  if (typeof document !== 'undefined' && document.fonts?.ready) waits.push(document.fonts.ready);
  el.querySelectorAll('img').forEach(img => {
    if (!img.complete) {
      waits.push(new Promise(resolve => {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
      }));
    }
  });
  await Promise.race([
    Promise.all(waits),
    new Promise(resolve => setTimeout(resolve, maxMs)),
  ]);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}
