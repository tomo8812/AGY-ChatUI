// Generic demo declarations; the map shares one upstream renderer and one selection store.
import {defineAction,defineComponent} from '@openuidev/react-lang';
import {SearchPhoto} from './mediaViews';
import {z} from 'zod/v4';
export {MapView, MapMarker} from './upstream-map/map';

const radiusSchema = z.union([z.enum(["sm","md","lg","xl","full"]),z.number()]);
export const SearchImage=defineComponent({
  name:"SearchImage",
  props:z.object({query:z.string(),aspectRatio:z.number().optional(),radius:radiusSchema.optional(),fit:z.enum(["cover","contain"]).optional()}),
  description:"Shows the photo subject without sending the query to an external service.",
  component:({props})=><SearchPhoto query={props.query} ratio={props.aspectRatio} fit={props.fit} radius={props.radius}/>,
});

// Declaration only. Copy is never performed by the parser or by this library.
export const CopyToClipboard = defineAction({
  name: "CopyToClipboard",
  description: "Request that the host offer to copy the supplied text.",
  params: z.object({ text: z.string() }),
});
