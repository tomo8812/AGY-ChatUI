/** Read-only raw file text, independent of chat Markdown code cards.
 * The file viewer owns search, download, edit and target selection. */
export function SourceTextPreview({ text, monospace = true }: { text: string; monospace?: boolean }) {
  return <pre className={monospace ? 'workspace-source-text monospace' : 'workspace-source-text'}>{text}</pre>;
}
