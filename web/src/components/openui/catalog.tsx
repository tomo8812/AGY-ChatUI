import './dev-policy';
import {renderAnswerRuns} from './batch/answerRuns';
import {Text as DesktopText} from '@agy/v1-view/Text';
import {inline} from '@agy/openui-inline';
import {str} from '@agy/openui-strings';
import {isElement} from '@agy/openui-slots';
import {addDeliveredViews} from './batch';
import { boundedInput, boundedTextArea } from './boundedFields';
import { CopyToClipboard, MapMarker, MapView, SearchImage } from './offlineExtensions';
import {HostImage,VideoView} from './mediaViews';
import {SafeHtmlView} from './safeHtmlView';
export {OpenUiImageResolver} from './mediaViews';
import { defineComponent } from '@openuidev/react-lang';
import { library as upstream } from '@openuidev/intelligent-ui-library';

const textDef=upstream.components.Text;
const centeredText=defineComponent({name:'Text',props:textDef.props,description:textDef.description,component:r=>{
  const Original=textDef.component, {text,...presentation}=r.props;
  if(!Array.isArray(text)||!text.flat().some(isElement))return <Original {...r}/>;
  return <DesktopText {...presentation} block>{renderAnswerRuns(text.flat(),isElement,(p,i)=>isElement(p)?r.renderNode(p):inline(str(p),'t'+i))}</DesktopText>;
}});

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

/** This is the demo-locked upstream library, NOT an overlapping reimplementation.
 * HTML/script execution, embeds, search/map providers and server tools are not
 * capabilities of a streamed message. Schema/children are updated by extend. */
const hostLibrary=upstream.extend({
  actions:{add:[CopyToClipboard]},
  components:{add:[MapMarker,MapView,SearchImage], override:[centeredText,authorizedImage,boundedInput,boundedTextArea,safeHtml,safeVideo]},
});

export const agyOpenUiLibrary=addDeliveredViews(hostLibrary);
