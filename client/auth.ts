import { createAuthClient } from "@neon/auth";
import { BetterAuthReactAdapter } from "@neon/auth/react/adapters";
const DEV_NEON_AUTH_URL = "https://ep-curly-voice-br4gvwxp.neonauth.c-6.ap-southeast-1.aws.neon.tech/neondb/auth";
export const authClient = createAuthClient(import.meta.env.VITE_NEON_AUTH_URL || DEV_NEON_AUTH_URL, {
  adapter: BetterAuthReactAdapter(),
});
export interface AppUser { id:string; email:string; emailVerified:boolean; name?:string; image?:string; }
export const session = {
  async get():Promise<AppUser|null> {
    try { const result=await authClient.getSession({query:{}}); if(result.error||!result.data?.user)return null; const u=result.data.user; return {id:String(u.id),email:u.email,emailVerified:Boolean(u.emailVerified),name:u.name||undefined,image:u.image||undefined}; } catch { return null; }
  },
  async state(){const user=await session.get();return {user,canSignIn:true};}
};
export async function signOut():Promise<void>{try{await authClient.signOut({});}finally{window.location.href="/login";}}
let cachedToken:string|null=null,cachedUntil=0;
export async function getApiBearerToken():Promise<string|null>{
 if(cachedToken&&Date.now()<cachedUntil)return cachedToken;
 try{const result=await authClient.token({query:{}});const token=result.data?.token;if(result.error||!token)return null;const payload=JSON.parse(atob(token.split(".")[1].replace(/-/g,"+").replace(/_/g,"/")));cachedToken=token;cachedUntil=Math.max(Date.now()+5000,Number(payload.exp||0)*1000-60000);return cachedToken;}catch{cachedToken=null;cachedUntil=0;return null;}
}