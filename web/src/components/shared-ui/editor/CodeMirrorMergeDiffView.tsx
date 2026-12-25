import React, { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { unifiedMergeView } from '@codemirror/merge';

export const CodeMirrorMergeDiffView: React.FC<{
  original: string;
  modified: string;
}> = ({ original, modified }) => {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;
    parent.replaceChildren();
    const readOnlyExts = [
      lineNumbers(),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
    ];

    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: modified,
        extensions: [
          ...readOnlyExts,
          unifiedMergeView({
            original,
            mergeControls: false,
            highlightChanges: true,
            gutter: true,
          }),
        ],
      }),
    });
    return () => view.destroy();
  }, [original, modified]);

  return <div ref={hostRef} className="workspace-cm-merge-host" />;
};
