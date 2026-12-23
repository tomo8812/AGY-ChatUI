import {useContext,useId,useState} from 'react';
import {Photo as UpstreamPhoto} from '@agy/openui-photo';
import {useIsStreaming} from '@openuidev/react-lang';
import {Button, Link, ListInput} from 'konsta/react';
import {resolvedPhotoURL,OpenUiImageResolver} from './authorizedImage';
import {KonstaImage} from './mobile/konstaMediaViews';
import {useIntelligentUiMobile} from './mobile/IntelligentUiMobile';
import {HostFigure,HostNote} from './mobile/hostParts';
import './mediaViews.css';

export {OpenUiImageResolver} from './authorizedImage';

const radii:Record<string,string>={sm:'.25rem',md:'.5rem',lg:'.75rem',xl:'1rem',full:'9999px'};
type PhotoProps={resource?:unknown;alt?:unknown;ratio?:unknown;fit?:unknown;radius?:unknown};
export function HostImage({resource,alt,ratio,fit,radius}:PhotoProps){
  const resolve=useContext(OpenUiImageResolver);
  const resolved=typeof resource==='string'?resolve?.(resource):undefined;
  const [failed,setFailed]=useState<string>();
  const description=typeof alt==='string'?alt:'';
  const local=resolvedPhotoURL(resolved);
  const mobile=useIntelligentUiMobile();
  // The pinned Web Photo owns media-row sizing, shimmer and its empty state.
  // It accepts absolute HTTP(S), so pass ONLY a host-authorized local content
  // URL. Its URL contract excludes blobs; preserve the existing blob binding.
  if(mobile)return <KonstaImage props={{src:resource,alt,aspectRatio:ratio,fit,radius}}/>;
  if(!local?.startsWith('blob:'))return <UpstreamPhoto src={local?new URL(local,location.origin).href:undefined}
    alt={description} aspectRatio={ratio} radius={radius} fit={fit}/>;
  const show=local && resolved!==failed;
  return <div className="agy-openui-photo" style={{aspectRatio:typeof ratio==='number'&&ratio>=.2&&ratio<=5?ratio:1.5,
    borderRadius:typeof radius==='number'&&Number.isFinite(radius)?Math.max(0,radius):radii[String(radius)]??radii.lg}}>
    {show?<img src={resolved} alt={description} loading="lazy" referrerPolicy="no-referrer" onError={()=>setFailed(resolved)} style={{objectFit:fit==='contain'?'contain':'cover'}}/>:
    <span role="img" aria-label={description||'画像'}>{description||'画像'}<small>この会話で表示できる画像がありません。</small></span>}</div>;
}

export function SearchPhoto({query,...props}:PhotoProps&{query:unknown}){
  const resolve=useContext(OpenUiImageResolver);
  const mobile=useIntelligentUiMobile();
  const pickerId=useId();
  const term=typeof query==='string'?query.trim():'';
  const images=resolve?.search?.(term)??[];
  const [chosen,setChosen]=useState('');
  const selected=images.find(x=>x.resource===chosen)??images[0];
  const picker=selected&&<select id={mobile?pickerId:undefined} value={selected.resource} onChange={e=>setChosen(e.target.value)}>
    {images.map(i=><option key={i.resource} value={i.resource}>{i.name}</option>)}</select>;
  return <HostFigure name="SearchImage" className="agy-openui-photo-search" title={'画像: '+term}>
    {selected?<><HostImage {...props} resource={selected.resource} alt={selected.name}/>
      {images.length>1&&(mobile
        ? <ListInput component="div" outline className="agy-openui-ios-photo-input" label={<label htmlFor={pickerId}>この会話の画像</label>} input={picker}/>
        : <label>この会話の画像 {picker}</label>)}</>:
      <HostNote>この会話に一致する画像はありません。</HostNote>}</HostFigure>;
}

/** Accept the actual upstream video ID and known YouTube URL shapes; only the
 * validated ID crosses the origin boundary, never model-supplied query data. */
function videoId(value:unknown){
  if(typeof value!=='string')return;
  const raw=value.trim(),id=/^[A-Za-z0-9_-]{11}$/;
  if(id.test(raw))return raw;
  try{
    const u=new URL(raw);if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.port)return;
    const host=u.hostname,parts=u.pathname.split('/');let token:string|null|undefined;
    if(host==='youtu.be'&&parts.length===2)token=parts[1];
    if(['youtube.com','www.youtube.com','m.youtube.com','www.youtube-nocookie.com','youtube-nocookie.com'].includes(host)){
      if(u.pathname==='/watch')token=u.searchParams.get('v');
      else if(parts.length===3&&['embed','shorts'].includes(parts[1]!))token=parts[2];
    }
    return token&&id.test(token)?token:undefined;
  }catch{return;}
}
export function VideoView({video,title}:{video:unknown;title:unknown}){
  const id=videoId(video), pending=useIsStreaming();
  const mobile=useIntelligentUiMobile();
  const [loaded,setLoaded]=useState<string>();const name=typeof title==='string'&&title.trim()?title:'YouTube';
  const open=()=>setLoaded(id),close=()=>setLoaded(undefined);
  const watch=id?'https://www.youtube.com/watch?v='+id:undefined;
  return <HostFigure name="YouTube" className="agy-openui-video" title={name}>
    {!id?<HostNote>有効な YouTube の動画 ID または URL がありません。</HostNote>:<>
    {loaded===id&&!pending?<><iframe title={name} src={'https://www.youtube-nocookie.com/embed/'+id}
      sandbox="allow-scripts allow-same-origin allow-presentation" allow="encrypted-media; picture-in-picture; fullscreen"
      referrerPolicy="strict-origin-when-cross-origin" allowFullScreen/>{mobile ?
        <Button type="button" rounded outline inline className="agy-openui-ios-button" data-variant="outline" onClick={close}>プレーヤーを閉じる</Button> :
        <button type="button" onClick={close}>プレーヤーを閉じる</button>}</>:
      mobile ? <Button type="button" rounded inline className="agy-openui-ios-button" data-variant="solid" disabled={pending} onClick={open}>YouTube に接続してプレーヤーを表示</Button> :
        <button type="button" disabled={pending} onClick={open}>YouTube に接続してプレーヤーを表示</button>}
    {!pending&&(mobile?<Link className="agy-openui-ios-link" href={watch}>YouTube で開く</Link>:<a href={watch}>YouTube で開く</a>)}</>}
  </HostFigure>;
}
