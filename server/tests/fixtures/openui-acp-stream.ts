// Test-only text emitted as ordinary ACP agent_message_chunk notifications.
const fence = '`'.repeat(3);
export const OPENUI_ACP_STREAM_PROMPT = '[ACCEPTANCE_OPENUI_LANG_STREAM]';
export const OPENUI_ACP_STREAM_GATES = ['.openui-lang-rest', '.openui-lang-finish'] as const;
export const OPENUI_ACP_STREAM_CHUNKS = [
  [
    'OpenUI の前の段落 🧭',
    '',
    '<col><text>途中から見える内容</text>',
    '<button :act',
  ].join('\n'),
  [
    'ion="Action([@ToAssistant(&quot;確認専用の本文&quot;, {scratch:&quot;送らない内部値&quot;})])">確認に進む</button></col>',
    '',
    'OpenUI の後の段落。',
    '',
  ].join('\n'),
] as const;

export const OPENUI_HEAVY_STREAM_PROMPT = '[ACCEPTANCE_OPENUI_LANG_HEAVY_STREAM]';
export const OPENUI_HEAVY_STREAM_GATES = ['.openui-heavy-rest', '.openui-heavy-finish'] as const;
const initialUi = 'root = Col([Text("検証済みの途中表示"), heavy])\n';
const completedUi = 'summary = @Stats(@Range(0,350))\nheavy = Text("平均: " + summary.mean)\n';
export const OPENUI_HEAVY_STREAM_CHUNKS = [
  fence + 'openui-lang\n' + initialUi,
  completedUi + fence + '\n\n後続文まで受信しました。\n',
] as const;
export const OPENUI_HEAVY_STREAM_CODE = initialUi + completedUi;
