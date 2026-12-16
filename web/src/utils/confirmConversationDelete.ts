export function confirmConversationDelete(title: string): boolean {
  return window.confirm('「' + title + '」を削除しますか？');
}
