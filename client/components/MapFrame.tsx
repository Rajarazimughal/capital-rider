import {useEffect,useMemo,useRef,useState} from "react";
import {Crosshair} from "lucide-react";
type Props={title:string;srcDoc?:string;src?:string;className?:string;id?:string;allow?:string;sandbox?:string;loading?:"eager"|"lazy";recenterMessage?:string;expandOnTouch?:boolean;showRecenter?:boolean};
export function MapFrame({title,srcDoc,src,className="",id,allow,sandbox="allow-scripts allow-same-origin",loading="lazy",recenterMessage,expandOnTouch=true,showRecenter=true}:Props){
 const frame=useRef<HTMLIFrameElement>(null),[expanded,setExpanded]=useState(false);
 const bridged=useMemo(()=>srcDoc?.replace("</body>",`<script>(function(){let active=false;function send(v){parent.postMessage({type:"capital-rider-map-touch",active:v},"*")}window.addEventListener("touchstart",function(){if(!active){active=true;send(true)}},{passive:true});function end(){if(active){active=false;send(false)}}window.addEventListener("touchend",end,{passive:true});window.addEventListener("touchcancel",end,{passive:true});})();<\/script></body>`)??"",[srcDoc]);
 useEffect(()=>{const onMessage=(e:MessageEvent)=>{if(e.source!==frame.current?.contentWindow||e.data?.type!=="capital-rider-map-touch")return;if(expandOnTouch)setExpanded(e.data.active===true);};window.addEventListener("message",onMessage);return()=>window.removeEventListener("message",onMessage);},[]);
 function recenter(){const el=frame.current;if(!el)return;if(recenterMessage){el.contentWindow?.postMessage({type:recenterMessage},"*");return;}if(srcDoc!==undefined){el.srcdoc=bridged;}else if(src){el.src=src;}}
 return <div className={expanded?"fixed inset-0 z-[10000] h-[100dvh] w-screen overflow-hidden bg-white":("relative overflow-hidden "+className)}>
  <iframe ref={frame} id={id} title={title} src={src} srcDoc={srcDoc!==undefined?bridged:undefined} allow={allow} sandbox={sandbox} loading={loading} className="h-full w-full border-0"/>
  {showRecenter&&<button type="button" aria-label="Recenter map" title="Recenter map" onClick={recenter} className="absolute bottom-3 right-3 z-[10001] flex size-11 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-900 shadow-lg"><Crosshair className="size-5"/></button>}
 </div>;
}
