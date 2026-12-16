import { copyTextToClipboard } from './clipboard';

/** This link opens an already-owned chat; it never grants access or creates a share. */
export function copyPrivateChatLink(chatId: string, stillAllowed?: () => boolean) {
  const url = new URL(window.location.origin);
  url.pathname = window.location.pathname;
  url.searchParams.set('chatId', chatId);
  return copyTextToClipboard(url.href, stillAllowed);
}
