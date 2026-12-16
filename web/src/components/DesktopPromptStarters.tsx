import { FileIcon, GaugeIcon, SparklesIcon } from './Icons';

function PinIcon({ size = 16 }: { size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 0 1 14 0Z"/><circle cx="12" cy="10" r="2.25"/></svg>;
}
const starters = [
  { label: '比較表を作る', icon: FileIcon, prompt: '次の候補を表で比較してください。違いが分かる列を選び、判断材料が不足している箇所は明示してください。候補：' },
  { label: 'グラフで見る', icon: GaugeIcon, prompt: '次のデータを、回答内で操作できるグラフにしてください。数値と単位が読み取れるようにしてください。データ：' },
  { label: '地図で見る', icon: PinIcon, prompt: '次の場所を、回答内の操作できる地図で比較してください。地点名と位置を示し、概略地図では道路を案内しないでください。地点：' },
  { label: '手順を整理する', icon: SparklesIcon, prompt: '次の作業を、順番と分岐が分かるフローチャートに整理してください。作業：' },
] as const;

export function DesktopPromptStarters({ onChoose }: { onChoose: (text: string) => void }) {
  return <div className="desktop-prompt-starters" role="group" aria-label="入力例">
    {starters.map(({ label, icon: Icon, prompt }) =>
      <button key={label} type="button" onClick={() => onChoose(prompt)} title={prompt}>
        <Icon size={16} aria-hidden="true" />
        <span>{label}</span>
      </button>,
    )}
  </div>;
}
