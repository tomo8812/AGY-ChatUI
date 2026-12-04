import React, { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { MergeView, unifiedMergeView, goToNextChunk, goToPreviousChunk, getChunks } from '@codemirror/merge';

export interface MergeNavHandle {
  prev: () => void;
  next: () => void;
}

export const CodeMirrorMergeDiffView: React.FC<{
  original: string;
  modified: string;
  layout: 'unified' | 'split';
  navRef: React.MutableRefObject<MergeNavHandle | null>;
  onChunkInfo: (count: number) => void;
}> = ({ original, modified, layout, navRef, onChunkInfo }) => {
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

    if (layout === 'split') {
      const mv = new MergeView({
        parent,
        a: { doc: original, extensions: readOnlyExts },
        b: { doc: modified, extensions: readOnlyExts },
        gutter: true,
        highlightChanges: true,
      });
      onChunkInfo(mv.chunks.length);
      navRef.current = {
        prev: () => {
          goToPreviousChunk(mv.b);
        },
        next: () => {
          goToNextChunk(mv.b);
        },
      };
      return () => {
        navRef.current = null;
        mv.destroy();
      };
    }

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
    const info = getChunks(view.state);
    onChunkInfo(info?.chunks.length ?? 0);
    navRef.current = {
      prev: () => {
        goToPreviousChunk(view);
      },
      next: () => {
        goToNextChunk(view);
      },
    };
    return () => {
      navRef.current = null;
      view.destroy();
    };
  }, [original, modified, layout, navRef, onChunkInfo]);

  return <div ref={hostRef} className="workspace-cm-merge-host" />;
};
