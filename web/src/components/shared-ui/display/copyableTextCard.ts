import type { RichNode } from '../../../../../shared/rich-schema';
import { parseRichExpr } from '../RichExprEvaluator';

const only = (node: RichNode, keys: readonly string[]) =>
  Object.keys(node).every(key => ['id', 'type', 'ariaLabel', ...keys].includes(key));
const hasLabel = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

/** A conventional single-text disclosure can look like one document surface.
 *  Never reinterpret a button or evaluate a dynamic clipboard expression here.
 */
export function copyableTextCardLength(node: RichNode): number | undefined {
  if (node.type !== 'card' || !only(node, ['title', 'variant', 'headerAction', 'children']) ||
      (node.variant !== undefined && node.variant !== 'default') || !hasLabel(node.title) ||
      node.children.length !== 1) return;
  const action = node.headerAction;
  const disclosure = node.children[0];
  if (action?.type !== 'button' ||
      !only(action, ['label', 'onClick', 'variant', 'icon']) ||
      (action.variant !== undefined && action.variant !== 'secondary') || !hasLabel(action.label) ||
      action.onClick.length !== 1 || action.onClick[0].type !== 'copy_text' ||
      disclosure.type !== 'collapsible' ||
      !only(disclosure, ['title', 'defaultOpen', 'children']) ||
      disclosure.defaultOpen || !hasLabel(disclosure.title) || disclosure.children.length !== 1) return;
  const body = disclosure.children[0];
  if (body.type !== 'text' || !only(body, ['content']) || !hasLabel(body.content)) return;
  const length = Array.from(body.content).length;
  if (length < 60 && !body.content.includes('\n')) return;
  try {
    const copy = parseRichExpr(action.onClick[0].textExpr);
    if (copy.kind === 'literal' && copy.value === body.content) return length;
  } catch {
    // Invalid and unsupported shapes keep the ordinary validated renderer.
  }
}
