import { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  defaultProjectAppearance, isProjectAppearance, projectGlyphs, projectTones, type ProjectAppearance,
} from '../../../shared/project-appearance';
import { CloseIcon, FileIcon, FolderIcon, PencilIcon, ShieldIcon, SparklesIcon, TerminalIcon } from './Icons';
import { ModalDialog } from './ModalDialog';
import './project-badge.css';

const glyphs = {
  folder: { label: 'フォルダー', icon: FolderIcon },
  document: { label: '資料', icon: FileIcon },
  writing: { label: '執筆', icon: PencilIcon },
  terminal: { label: '開発', icon: TerminalIcon },
  sparkles: { label: 'アイデア', icon: SparklesIcon },
  shield: { label: '保護', icon: ShieldIcon },
} satisfies Record<ProjectAppearance['glyph'], { label: string; icon: typeof FolderIcon }>;

const toneNames: Record<ProjectAppearance['tone'], string> = {
  neutral: '標準', blue: '青', green: '緑', amber: '黄', violet: '紫', rose: '赤',
};

export function projectAppearanceLabel(appearance: ProjectAppearance | null | undefined) {
  const value = isProjectAppearance(appearance) ? appearance : defaultProjectAppearance;
  return glyphs[value.glyph].label + '・' + toneNames[value.tone];
}

export function ProjectBadge({ appearance, size = 19, className }: {
  appearance?: ProjectAppearance | null; size?: number; className?: string;
}) {
  const value = isProjectAppearance(appearance) ? appearance : defaultProjectAppearance;
  const Icon = glyphs[value.glyph].icon;
  return <span className={['project-badge', className].filter(Boolean).join(' ')}
    data-project-tone={value.tone} data-project-glyph={value.glyph} aria-hidden="true"><Icon size={size}/></span>;
}

export function ProjectBadgePicker({ appearance, onApply, onClose }: {
  appearance: ProjectAppearance | null; onApply: (value: ProjectAppearance | null) => void; onClose: () => void;
}) {
  const [pending, setPending] = useState<ProjectAppearance>(appearance ?? defaultProjectAppearance);
  const standard = pending.glyph === defaultProjectAppearance.glyph && pending.tone === defaultProjectAppearance.tone;

  return createPortal(<ModalDialog label="プロジェクトのアイコンと色" size="project-badge-picker" onClose={onClose}>
    <div className="modal-head">
      <h3>アイコンと色</h3>
      <button className="icon-btn" type="button" aria-label="閉じる" onClick={onClose}><CloseIcon size={20}/></button>
    </div>
    <div className="modal-body">
      <div className="project-badge-preview"><ProjectBadge appearance={pending} size={33}/></div>
      <div className="project-picker-options" role="group" aria-label="アイコン">
        <h4>アイコン</h4>
        <div>{projectGlyphs.map(glyph => <button key={glyph} type="button" className="btn btn-ghost btn-xs"
          aria-pressed={pending.glyph === glyph} onClick={() => setPending(previous => ({ ...previous, glyph }))}>
          <ProjectBadge appearance={{ glyph, tone: pending.tone }} size={20}/><span>{glyphs[glyph].label}</span>
        </button>)}</div>
      </div>
      <div className="project-picker-options" role="group" aria-label="色">
        <h4>色</h4>
        <div>{projectTones.map(tone => <button key={tone} type="button" className="btn btn-ghost btn-xs"
          aria-pressed={pending.tone === tone} onClick={() => setPending(previous => ({ ...previous, tone }))}>
          <span className="project-badge project-tone-chip" data-project-tone={tone} aria-hidden="true"/><span>{toneNames[tone]}</span>
        </button>)}</div>
      </div>
    </div>
    <div className="modal-foot">
      <button className="btn btn-secondary" type="button" disabled={standard} onClick={() => setPending(defaultProjectAppearance)}>標準に戻す</button>
      <button className="btn btn-primary" type="button" onClick={() => onApply(standard ? null : pending)}>適用</button>
    </div>
  </ModalDialog>, document.body);
}
