import './dev-policy';
import {renderAnswerRuns} from './batch/answerRuns';
import katex from 'katex';
import {bg, fg} from '@agy/openui-props';
import {Glyph} from '@agy/openui-glyph';
import {inline} from '@agy/openui-inline';
import {str} from '@agy/openui-strings';
import {isElement} from '@agy/openui-slots';
import {useRunAction} from '@agy/openui-field/controls';
import {addDeliveredViews} from './batch';
import {hasDrawingIcon} from './batch/drawing/icons';
import { boundedInput, boundedTextArea } from './boundedFields';
import { v87Timer } from './AnswerTimer';
import { CopyToClipboard, MapMarker, MapView, SearchImage } from './offlineExtensions';
import {HostImage,VideoView} from './mediaViews';
import {SafeHtmlView} from './safeHtmlView';
export {OpenUiImageResolver} from './mediaViews';
import { defineComponent, useIsStreaming } from '@openuidev/react-lang';
import { library as upstream } from '@openuidev/intelligent-ui-library';
import {
  AnswerBadge,
  AnswerBox,
  AnswerButton,
  AnswerCard,
  AnswerCarousel,
  AnswerCelebration,
  AnswerCode,
  AnswerDivider,
  FlipCard,
  FlowInlineContext,
  FlowMath,
  FlowText,
} from '../../v87/answers.jsx';
import { z } from 'zod/v4';

const inlineFlowNames = new Set(['Bold', 'Italic', 'Underline', 'Strikethrough', 'Code']);
function isInlineFlowElement(el: unknown): boolean {
  return isElement(el) && (inlineFlowNames.has(el.typeName) || (el.typeName === 'Math' && el.props?.inline === true));
}
function renderFlowChildren(value: unknown, renderNode: (node: unknown) => any, paragraph = false) {
  const parts = Array.isArray(value) ? value.flat() : [value];
  return renderAnswerRuns(
    parts,
    (el) => isElement(el) && !isInlineFlowElement(el),
    (el, i) => {
      if (!isElement(el)) return inline(str(el), 'run' + i);
      if (isInlineFlowElement(el)) {
        return el.typeName === 'Code'
          ? <FlowInlineContext.Provider key={i} value={true}>{renderNode(el)}</FlowInlineContext.Provider>
          : renderNode(el);
      }
      return renderNode(el);
    },
    paragraph ? parts.some(isElement) : undefined,
  );
}

// The parser binds positional OpenLang arguments from the registered schema,
// not from the React view. Keep these slots in the v87 public order.
const length = z.union([z.number(), z.string()]);
const spacing = z.union([length, z.array(length)]);
const weight = z.enum(['normal', 'medium', 'semibold', 'bold']).optional();
const color = z.string().optional();
const textDef = upstream.components.Text;
const centeredText = defineComponent({
  name: 'Text',
  description: textDef.description,
  props: z.object({
    text: textDef.props.shape.text, size: z.enum(['xs','sm','md','lg','xl']).optional(), color, weight,
    italic: z.boolean().optional(), lineThrough: z.boolean().optional(), tabularNums: z.boolean().optional(),
    maxLines: z.number().optional(), textAlign: z.enum(['start','center','end']).optional(), underline: z.boolean().optional(),
  }),
  component: ({props:e,renderNode}) => {
    const hasBlock = Array.isArray(e.text) && e.text.flat().some((x:unknown) => isElement(x) && !isInlineFlowElement(x));
    return <FlowText {...e} kind="text" legacyColor={fg(e.color)} block={hasBlock}>{renderFlowChildren(e.text, renderNode, true)}</FlowText>;
  },
});

const v87Title = defineComponent({
  name: 'Title',
  props: z.object({text: z.string(), size: z.enum(['sm','md','lg','xl','2xl','3xl']).optional(), color, weight}),
  description: upstream.components.Title.description,
  component: ({ props: e }) => <FlowText {...e} kind="title" legacyColor={fg(e.color)}>{inline(e.text)}</FlowText>,
});
const v87Caption = defineComponent({
  name: 'Caption', props: z.object({text: z.string(), color, weight}), description: upstream.components.Caption.description,
  component: ({ props: e }) => <FlowText {...e} kind="caption" legacyColor={fg(e.color)}>{inline(e.text)}</FlowText>,
});
const v87Label = defineComponent({
  name: 'Label', props: z.object({text: z.string(), size: z.enum(['sm','md','lg']).optional(), color, weight}),
  description: upstream.components.Label.description,
  component: ({ props: e }) => <FlowText {...e} kind="label" legacyColor={fg(e.color)}>{e.text}</FlowText>,
});

const v87Math = defineComponent({
  name: 'Math', props: upstream.components.Math.props, description: upstream.components.Math.description,
  // main.tsx loads the local KaTeX stylesheet with the application.
  component: ({props:e}) => <FlowMath tex={str(e.tex)} inline={e.inline === true} engine={katex} ready />,
});

const v87Divider = defineComponent({
  name: 'Divider',
  props: upstream.components.Divider.props,
  description: upstream.components.Divider.description,
  component: ({ props: e }) => <AnswerDivider thickness={e.thickness} />,
});

const inlineRunComponents = (['Bold', 'Italic', 'Underline', 'Strikethrough'] as const).map((name) =>
  defineComponent({
    name,
    props: z.object({ children: z.any() }),
    description: `Inline ${name} text or nested runs.`,
    component: ({ props: e, renderNode }) => (
      <FlowText kind={name.toLowerCase()}>{renderFlowChildren(e.children, renderNode)}</FlowText>
    ),
  })
);

const authorizedImage = defineComponent({
  name:'Image', props:upstream.components.Image!.props,
  description:'Image from a resource already authorized and resolved by the host.',
  component:({props})=><HostImage resource={props.src} alt={props.alt} ratio={props.aspectRatio} fit={props.fit} radius={props.radius}/>,
});

const safeHtml=defineComponent({name:'HtmlView',props:upstream.components.HtmlView.props,
  description:'Show a local semantic HTML preview; no arbitrary scripts or external assets.',
  component:({props})=><SafeHtmlView html={props.html} title={props.title} height={props.height}/>});
const safeVideo=defineComponent({name:'YouTube',props:upstream.components.YouTube.props,
  description:'Play a known YouTube ID or URL after the viewer chooses to connect.',
  component:({props})=><VideoView video={props.video} title={props.title}/>});

const v87Card = defineComponent({
  name: 'Card',
  props: z.object({
    children: upstream.components.Card.props.shape.children,
    variant: z.enum(['outline','soft','default','filled','subtle','tinted','solid','ghost','surface','elevated']).optional(),
    gap: spacing.optional(), padding: spacing.optional(),
    options: z.object({
      size: z.enum(['sm','md','lg','full']).optional(), width: length.optional(), height: length.optional(),
      background: color, shadow: z.boolean().optional(), theme: z.enum(['light','dark']).optional(),
      justify: z.enum(['start','center','end','between','around','evenly']).optional(), disableAutoSpacing: z.boolean().optional(),
    }).optional(),
  }),
  description: upstream.components.Card.description,
  component: ({ props, renderNode }) => (
    <AnswerCard {...props}>{renderNode(props.children)}</AnswerCard>
  ),
});

const v87Box = defineComponent({
  name: 'Box',
  props: z.object({
    children: upstream.components.Card.props.shape.children.optional(), direction: z.string().optional(),
    gap: spacing.optional(), padding: spacing.optional(), background: color, radius: length.optional(),
    border: z.union([z.boolean(), z.string()]).optional(), width: length.optional(), height: length.optional(),
    flex: z.number().optional(), align: z.string().optional(), justify: z.string().optional(),
    wrap: z.union([z.boolean(), z.string()]).optional(),
    options: z.object({minWidth: length.optional(), maxWidth: length.optional(), minHeight: length.optional(),
      maxHeight: length.optional(), aspectRatio: length.optional(), clip: z.boolean().optional(), scrollable: z.boolean().optional()}).optional(),
  }),
  description: upstream.components.Box.description,
  component: ({ props, renderNode }) => (
    <AnswerBox {...props} legacyColor={bg(props.background)}>{renderNode(props.children)}</AnswerBox>
  ),
});

const v87Badge = defineComponent({
  name: 'Badge',
  props: z.object({
    text: z.union([z.string(), z.number()]), color, icon: z.string().optional(), size: z.enum(['sm','md','lg']).optional(),
    variant: z.enum(['soft','solid','outline']).optional(), pill: z.boolean().optional(), weight,
    padding: spacing.optional(), maxWidth: length.optional(),
  }),
  description: upstream.components.Badge.description,
  component: ({ props }) => (
    <AnswerBadge {...props} Icon={Glyph} validIcon={hasDrawingIcon} parseInline={inline} />
  ),
});

const v87Code = defineComponent({
  name: 'Code',
  props: upstream.components.Code.props,
  description: upstream.components.Code.description,
  component: ({ props }) => (
    <AnswerCode code={props.code} language={props.language} />
  ),
});

const v87Flashcard = defineComponent({
  name: 'Flashcard',
  props: upstream.components.Flashcard.props,
  description: upstream.components.Flashcard.description,
  component: ({ props, renderNode }) => {
    const busy = useIsStreaming();
    return (
      <FlipCard
        {...props}
        busy={busy}
        front={renderNode(props.front)}
        back={renderNode(props.back)}
      />
    );
  },
});

const v87Celebration = defineComponent({
  name: 'Celebration',
  props: upstream.components.Celebration.props,
  description: upstream.components.Celebration.description,
  component: ({ props }) => {
    const paused = useIsStreaming();
    return <AnswerCelebration when={Boolean(props.when)} paused={paused} />;
  },
});

const v87Carousel = defineComponent({
  name: 'Carousel',
  props: upstream.components.Carousel.props,
  description: upstream.components.Carousel.description,
  component: ({ props, renderNode }) => {
    const rawChildren = Array.isArray(props.children) ? props.children.flat() : [];
    const deck = rawChildren.length > 0 && rawChildren.every((x: any) => x == null || x.typeName === 'Flashcard');
    const items = rawChildren.filter((x: any) => x != null).map((child: any) => renderNode(child));
    return <AnswerCarousel items={items} deck={deck} gap={props.gap} itemWidth={props.itemWidth} />;
  },
});

const v87IconButton = defineComponent({
  name: 'IconButton',
  props: upstream.components.IconButton.props.extend({
    size: z.enum(['sm','md','lg']).optional(), disabled: z.boolean().optional(),
  }),
  description: upstream.components.IconButton.description,
  component: ({ props }) => {
    const action = useRunAction();
    const paused = useIsStreaming();
    const label = String(props.label ?? props.icon ?? '操作');
    return (
      <AnswerButton
        Icon={Glyph}
        icon={props.icon}
        uniform
        variant={props.variant}
        size={props.size}
        aria-label={label}
        title={props.label || undefined}
        disabled={paused || props.disabled === true}
        onClick={() => action(label, props.action, false)}
      />
    );
  },
});

/** This is the demo-locked upstream library, NOT an overlapping reimplementation.
 * HTML/script execution, embeds, search/map providers and server tools are not
 * capabilities of a streamed message. Schema/children are updated by extend. */
const hostLibrary=upstream.extend({
  actions:{add:[CopyToClipboard]},
  components:{
    add:[MapMarker,MapView,SearchImage,...inlineRunComponents],
    override:[
      centeredText,
      v87Title,
      v87Caption,
      v87Label,
      v87Math,
      v87Divider,
      v87Timer,
      authorizedImage,
      boundedInput,
      boundedTextArea,
      safeHtml,
      safeVideo,
      v87Card,
      v87Box,
      v87Badge,
      v87Code,
      v87Flashcard,
      v87Celebration,
      v87Carousel,
      v87IconButton,
    ],
  },
});

export const agyOpenUiLibrary=addDeliveredViews(hostLibrary);
