import './dev-policy';
import {renderAnswerRuns} from './batch/answerRuns';
import {Text as DesktopText} from '@agy/v1-view/Text';
import {inline} from '@agy/openui-inline';
import {str} from '@agy/openui-strings';
import {isElement} from '@agy/openui-slots';
import {useRunAction} from '@agy/openui-field/controls';
import {addDeliveredViews} from './batch';
import {Icon as DrawingIcon} from './batch/drawing/views';
import { boundedInput, boundedTextArea } from './boundedFields';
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

const textDef=upstream.components.Text;
const centeredText=defineComponent({name:'Text',props:textDef.props,description:textDef.description,component:({props:e,renderNode})=>{
  const hasBlock = Array.isArray(e.text) && e.text.flat().some((x: unknown) => isElement(x) && !isInlineFlowElement(x));
  return <FlowText {...e} kind="text" block={hasBlock}>{renderFlowChildren(e.text, renderNode, true)}</FlowText>;
}});

const v87Title = defineComponent({
  name: 'Title',
  props: upstream.components.Title.props,
  description: upstream.components.Title.description,
  component: ({ props: e }) => <FlowText {...e} kind="title">{inline(str(e.text))}</FlowText>,
});

const v87Caption = defineComponent({
  name: 'Caption',
  props: upstream.components.Caption.props,
  description: upstream.components.Caption.description,
  component: ({ props: e }) => <FlowText {...e} kind="caption">{inline(str(e.text))}</FlowText>,
});

const v87Label = defineComponent({
  name: 'Label',
  props: upstream.components.Label.props,
  description: upstream.components.Label.description,
  component: ({ props: e }) => <FlowText {...e} kind="label">{str(e.text)}</FlowText>,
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
  props: upstream.components.Card.props,
  description: upstream.components.Card.description,
  component: ({ props, renderNode }) => (
    <AnswerCard {...props}>{renderNode(props.children)}</AnswerCard>
  ),
});

const v87Box = defineComponent({
  name: 'Box',
  props: upstream.components.Box.props,
  description: upstream.components.Box.description,
  component: ({ props, renderNode }) => (
    <AnswerBox {...props}>{renderNode(props.children)}</AnswerBox>
  ),
});

const v87Badge = defineComponent({
  name: 'Badge',
  props: upstream.components.Badge.props,
  description: upstream.components.Badge.description,
  component: ({ props }) => (
    <AnswerBadge {...props} Icon={DrawingIcon} />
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
  props: upstream.components.IconButton.props,
  description: upstream.components.IconButton.description,
  component: ({ props }) => {
    const action = useRunAction();
    const paused = useIsStreaming();
    const label = String(props.label ?? props.icon ?? '操作');
    return (
      <AnswerButton
        Icon={DrawingIcon}
        icon={props.icon}
        uniform
        variant={props.variant}
        aria-label={label}
        title={props.label || undefined}
        disabled={paused}
        onClick={() => action(label, props.action, true)}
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
      v87Divider,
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
