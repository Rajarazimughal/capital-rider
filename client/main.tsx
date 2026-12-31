import React from "react";
import {createRoot} from "react-dom/client";
import App from "./App";
import {getApiBearerToken} from "./auth";
import "../theme.css";
const nativeFetch=window.fetch.bind(window);
window.fetch=async(input:RequestInfo|URL,init?:RequestInit)=>{
 let url:URL;try{url=new URL(input instanceof Request?input.url:String(input),window.location.href);}catch{return nativeFetch(input,init);}
 if(url.origin!==window.location.origin||!url.pathname.startsWith("/app-api/"))return nativeFetch(input,init);
 const token=await getApiBearerToken();const headers=new Headers(input instanceof Request?input.headers:undefined);new Headers(init?.headers).forEach((v,k)=>headers.set(k,v));if(token)headers.set("Authorization","Bearer "+token);
 return nativeFetch(input,{...init,headers});
};
const rootElement=document.getElementById("root");if(!rootElement)throw new Error("Root element #root was not found.");
createRoot(rootElement).render(<React.StrictMode><App/></React.StrictMode>);