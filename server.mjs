import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHmac, timingSafeEqual, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { extname, join, normalize } from 'node:path';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const { VertexAI } = await import('@google-cloud/vertexai');
const env = process.env;
const firebaseProjectId = env.FIREBASE_PROJECT_ID || '';
const firebaseCredentialsConfigured = Boolean(env.FIREBASE_SERVICE_ACCOUNT_JSON);
let db = null;
if(firebaseProjectId&&firebaseCredentialsConfigured){
 try{
  const serviceAccount=JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const firebaseApp=getApps().find(app=>app.name==='relay')||initializeApp({credential:cert(serviceAccount),projectId:firebaseProjectId},'relay');
  db=getFirestore(firebaseApp);
 }catch(error){console.error('Firebase Admin initialization failed',error.message)}
}
const FIRESTORE_SCHEMA_VERSION=1;
async function initializeFirestore(){
 if(!db)return;
 const ref=db.collection('settings').doc('system');
 await db.runTransaction(async tx=>{
  const snap=await tx.get(ref);
  if(!snap.exists)tx.create(ref,{schemaVersion:FIRESTORE_SCHEMA_VERSION,createdAt:new Date()});
  else if((snap.data().schemaVersion||0)<FIRESTORE_SCHEMA_VERSION)tx.set(ref,{schemaVersion:FIRESTORE_SCHEMA_VERSION,migratedAt:new Date()},{merge:true});
 });
}
await initializeFirestore().catch(error=>console.error('Firestore initialization failed',error.message));
const port = Number(env.PORT || 3000);
const root = new URL('.', import.meta.url).pathname;
const scopes = (env.SHOPIFY_SCOPES || 'read_customers,read_orders,read_products').split(',').map(x=>x.trim()).filter(Boolean);
const metaScopes = ['pages_show_list','pages_manage_metadata','pages_manage_engagement','pages_messaging','pages_read_engagement','instagram_basic','instagram_manage_comments','instagram_manage_messages','business_management','whatsapp_business_management','whatsapp_business_messaging'];
const key = env.TOKEN_ENCRYPTION_KEY ? Buffer.from(env.TOKEN_ENCRYPTION_KEY,'base64') : null;

function encrypt(value){ if(!key||key.length!==32) throw new Error('TOKEN_ENCRYPTION_KEY must be a base64 encoded 32-byte key'); const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv); const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]); return [iv.toString('base64'),cipher.getAuthTag().toString('base64'),body.toString('base64')].join('.'); }
function decrypt(value){ if(!key||key.length!==32) throw new Error('Invalid token encryption configuration'); const [iv,tag,body]=value.split('.'); const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64')); decipher.setAuthTag(Buffer.from(tag,'base64')); return Buffer.concat([decipher.update(Buffer.from(body,'base64')),decipher.final()]).toString(); }
const safeEq=(a,b)=>{const aa=Buffer.from(a||''),bb=Buffer.from(b||'');return aa.length===bb.length&&timingSafeEqual(aa,bb)};
async function body(req){const chunks=[];for await(const c of req)chunks.push(c);return Buffer.concat(chunks)}
async function json(req){return JSON.parse((await body(req)).toString()||'{}')}
function reply(res,status,data,headers={}){res.writeHead(status,{'content-type':'application/json; charset=utf-8',...headers});res.end(JSON.stringify(data))}
function validShop(shop){return /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/.test(shop||'')}
function validShopifyHmac(params){const h=params.get('hmac');if(!h||!env.SHOPIFY_API_SECRET)return false;const entries=[...params.entries()].filter(([k])=>k!=='hmac'&&k!=='signature').sort(([a],[b])=>a.localeCompare(b));const message=entries.map(([k,v])=>`${k}=${v}`).join('&');return safeEq(createHmac('sha256',env.SHOPIFY_API_SECRET).update(message).digest('hex'),h)}
function validShopifyWebhook(raw,signature){if(!env.SHOPIFY_API_SECRET||!signature)return false;return safeEq(createHmac('sha256',env.SHOPIFY_API_SECRET).update(raw).digest('base64'),signature)}
async function getMetaConfig(){if(db){const snap=await db.collection('settings').doc('integrations').get();if(snap.exists){const data=snap.data();return {appId:data.metaAppId,appSecretEnc:data.metaAppSecretEnc,appSecret:data.metaAppSecretEnc?decrypt(data.metaAppSecretEnc):''}}}return {appId:env.META_APP_ID||'',appSecret:env.META_APP_SECRET||''}}
function validMeta(raw,signature,secret){if(!secret||!signature?.startsWith('sha256='))return false;return safeEq(createHmac('sha256',secret).update(raw).digest('hex'),signature.slice(7))}

function shopDoc(shop){return db.collection('shops').doc(shop)}
async function saveState(state,data){await db.collection('install_states').doc(state).set({...data,expiresAt:new Date(Date.now()+600000)})}
async function consumeState(state,provider){if(!/^[a-f0-9]{48}$/.test(state||''))return null;const ref=db.collection('install_states').doc(state);return db.runTransaction(async tx=>{const snap=await tx.get(ref);if(!snap.exists)return null;const data=snap.data();if(data.provider!==provider||!data.expiresAt||data.expiresAt.toMillis()<Date.now())return null;tx.delete(ref);return data})}
async function shopifyInstall(url,res){const shop=url.searchParams.get('shop');if(!validShop(shop))return reply(res,400,{error:'Provide a valid *.myshopify.com shop domain'});if(!env.SHOPIFY_API_KEY||!env.SHOPIFY_API_SECRET||!key||key.length!==32)return reply(res,503,{error:'Configure Shopify credentials and a valid encryption key first'});if(!env.APP_URL||!db)return reply(res,503,{error:'Configure APP_URL and Firebase before connecting Shopify'});const state=randomBytes(24).toString('hex');await saveState(state,{provider:'shopify',shop});const redirect='https://'+shop+'/admin/oauth/authorize?client_id='+encodeURIComponent(env.SHOPIFY_API_KEY)+'&scope='+encodeURIComponent(scopes.join(','))+'&redirect_uri='+encodeURIComponent(env.APP_URL+'/auth/callback')+'&state='+state;res.writeHead(302,{location:redirect,'cache-control':'no-store'});res.end()}
async function shopifyCallback(url,res){const p=url.searchParams,shop=p.get('shop'),state=p.get('state'),code=p.get('code');if(!validShop(shop)||!code||!validShopifyHmac(p))return reply(res,401,{error:'Invalid Shopify callback signature'});const saved=await consumeState(state,'shopify');if(!saved||saved.shop!==shop)return reply(res,401,{error:'Invalid or expired install state'});const tokenRes=await fetch('https://'+shop+'/admin/oauth/access_token',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_id:env.SHOPIFY_API_KEY,client_secret:env.SHOPIFY_API_SECRET,code})});if(!tokenRes.ok)return reply(res,502,{error:'Shopify token exchange failed'});const token=await tokenRes.json();await shopDoc(shop).set({domain:shop,accessTokenEnc:encrypt(token.access_token),scopes:(token.scope||'').split(',').filter(Boolean),installedAt:new Date(),uninstalledAt:null},{merge:true});res.writeHead(302,{location:'/setup.html?connected=shopify'});res.end()}
async function shopifyWebhook(req,res,raw){if(!validShopifyWebhook(raw,req.headers['x-shopify-hmac-sha256']))return reply(res,401,{error:'Invalid Shopify webhook signature'});const topic=req.headers['x-shopify-topic']||'',shop=req.headers['x-shopify-shop-domain']||'',id=req.headers['x-shopify-webhook-id']||randomBytes(12).toString('hex');const ref=db.collection('webhook_events').doc(createHmac('sha256',env.SHOPIFY_API_SECRET).update(shop+':'+id).digest('hex'));const inserted=await db.runTransaction(async tx=>{const snap=await tx.get(ref);if(snap.exists)return false;tx.create(ref,{provider:'shopify',shop,topic,eventId:id,createdAt:new Date()});return true});if(!inserted)return reply(res,200,{ok:true,duplicate:true});if(topic==='app/uninstalled')await shopDoc(shop).set({uninstalledAt:new Date(),accessTokenEnc:''},{merge:true});reply(res,200,{ok:true})}

async function metaConnect(url,res){const shop=url.searchParams.get('shop');if(!validShop(shop))return reply(res,400,{error:'Enter the connected Shopify store domain first'});if(!db)return reply(res,503,{error:'Firebase is not configured'});const installed=await shopDoc(shop).get();if(!installed.exists||!installed.data().accessTokenEnc||installed.data().uninstalledAt)return reply(res,400,{error:'Connect this Shopify store first'});const meta=await getMetaConfig();if(!meta.appId||!meta.appSecret||!env.APP_URL||!db||!key||key.length!==32)return reply(res,503,{error:'Save Meta credentials and configure APP_URL, Firebase, and TOKEN_ENCRYPTION_KEY first'});const state=randomBytes(24).toString('hex');await saveState(state,{provider:'meta',shop});const redirectUri=env.APP_URL+'/auth/meta/callback';const params=new URLSearchParams({client_id:meta.appId,redirect_uri:redirectUri,state,scope:metaScopes.join(','),response_type:'code'});res.writeHead(302,{location:'https://www.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/dialog/oauth?'+params,'cache-control':'no-store'});res.end()}
async function metaCallback(url,res){const state=url.searchParams.get('state'),code=url.searchParams.get('code'),meta=await getMetaConfig();if(url.searchParams.get('error'))return reply(res,400,{error:'Meta authorization was cancelled or denied'});if(!state||!code)return reply(res,400,{error:'Missing Meta authorization code'});const saved=await consumeState(state,'meta');if(!saved||!validShop(saved.shop))return reply(res,401,{error:'Invalid or expired Meta authorization state'});const redirectUri=env.APP_URL+'/auth/meta/callback';const tokenUrl=new URL('https://graph.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/oauth/access_token');Object.entries({client_id:meta.appId,client_secret:meta.appSecret,redirect_uri:redirectUri,code}).forEach(([k,v])=>tokenUrl.searchParams.set(k,v));const tr=await fetch(tokenUrl),shortToken=await tr.json();if(!tr.ok||!shortToken.access_token)return reply(res,502,{error:shortToken.error?.message||'Meta token exchange failed'});const longUrl=new URL('https://graph.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/oauth/access_token');Object.entries({grant_type:'fb_exchange_token',client_id:meta.appId,client_secret:meta.appSecret,fb_exchange_token:shortToken.access_token}).forEach(([k,v])=>longUrl.searchParams.set(k,v));const lr=await fetch(longUrl),longToken=await lr.json();if(!lr.ok||!longToken.access_token)return reply(res,502,{error:longToken.error?.message||'Meta long-lived token exchange failed'});const userToken=longToken.access_token;const pagesUrl=new URL('https://graph.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/me/accounts');pagesUrl.searchParams.set('fields','id,name,access_token,instagram_business_account{id,username}');pagesUrl.searchParams.set('access_token',userToken);const pr=await fetch(pagesUrl),pageData=await pr.json();if(!pr.ok)return reply(res,502,{error:pageData.error?.message||'Could not list Meta Pages'});const pages=(pageData.data||[]).map(p=>({id:p.id,name:p.name,accessTokenEnc:encrypt(p.access_token),instagram:p.instagram_business_account?{id:p.instagram_business_account.id,username:p.instagram_business_account.username||''}:null}));const businessesUrl=new URL('https://graph.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/me/businesses');businessesUrl.searchParams.set('fields','id,name,owned_whatsapp_business_accounts{id,name,phone_numbers{id,display_phone_number}}');businessesUrl.searchParams.set('access_token',userToken);const br=await fetch(businessesUrl),businessData=await br.json();const wabas=br.ok?(businessData.data||[]).flatMap(b=>(b.owned_whatsapp_business_accounts?.data||[]).flatMap(w=>(w.phone_numbers?.data||[]).map(ph=>({id:ph.id,displayPhoneNumber:ph.display_phone_number||'',wabaId:w.id,wabaName:w.name||b.name||''})))):[];await shopDoc(saved.shop).collection('connections').doc('meta').set({pages,userTokenEnc:encrypt(userToken),connectedAt:new Date(),wabas}, {merge:true});res.writeHead(302,{location:'/setup.html?connected=meta','cache-control':'no-store'});res.end()}
async function metaWebhook(req,res,url,raw){const meta=await getMetaConfig();if(req.method==='GET'){const mode=url.searchParams.get('hub.mode'),token=url.searchParams.get('hub.verify_token'),challenge=url.searchParams.get('hub.challenge');if(mode==='subscribe'&&env.META_VERIFY_TOKEN&&safeEq(token,env.META_VERIFY_TOKEN)){res.writeHead(200,{'content-type':'text/plain'});return res.end(challenge||'')}return reply(res,403,{error:'Webhook verification failed'})}if(!validMeta(raw,req.headers['x-hub-signature-256'],meta.appSecret))return reply(res,401,{error:'Invalid Meta webhook signature'});const event=JSON.parse(raw.toString()||'{}');await processMetaWebhook(event);reply(res,200,{ok:true})}

async function saveMetaCredentials(req,res){if(!db||!key||key.length!==32)return reply(res,503,{error:'Firebase and the encryption key must be configured first'});if(!env.SETUP_ADMIN_TOKEN||!safeEq(req.headers['x-setup-token'],env.SETUP_ADMIN_TOKEN))return reply(res,403,{error:'Invalid setup admin token'});const data=await json(req);if(!/^\d{5,20}$/.test(data.appId||'')||typeof data.appSecret!=='string'||data.appSecret.length<12)return reply(res,400,{error:'Enter a valid Meta App ID and App Secret'});await db.collection('settings').doc('integrations').set({metaAppId:data.appId,metaAppSecretEnc:encrypt(data.appSecret),updatedAt:new Date()},{merge:true});return reply(res,200,{ok:true})}

async function setupStatus(){
 const database={configured:Boolean(firebaseProjectId&&firebaseCredentialsConfigured),connected:false,schemaReady:false};
 let shopifyConnected=false,metaConnected=false,instagramConnected=false,whatsappConnected=false;
 if(db){
  try{
   const shops=await db.collection('shops').limit(50).get();
   database.connected=true;database.schemaReady=true;
   for(const doc of shops.docs){
    const data=doc.data();if(data.accessTokenEnc&&!data.uninstalledAt)shopifyConnected=true;
    const meta=await doc.ref.collection('connections').doc('meta').get();
    if(meta.exists){const cfg=meta.data();if(cfg.pages?.length)metaConnected=true;if(cfg.pages?.some(p=>p.instagram))instagramConnected=true;if(cfg.wabas?.length){metaConnected=true;whatsappConnected=true}}
   }
  }catch{}
 }
 const encryptionKeyReady=Boolean(key&&key.length===32);
 const shopifyConfigured=Boolean(env.SHOPIFY_API_KEY&&env.SHOPIFY_API_SECRET&&encryptionKeyReady);
 const metaConfig=await getMetaConfig();const metaConfigured=Boolean(metaConfig.appId&&metaConfig.appSecret&&env.APP_URL&&encryptionKeyReady&&db);
 return {
  database,
  shopify:{configured:shopifyConfigured,connected:shopifyConnected,ready:shopifyConfigured&&database.connected&&database.schemaReady&&Boolean(env.APP_URL),appUrlConfigured:Boolean(env.APP_URL)},
  meta:{configured:metaConfigured,connected:metaConnected},
  whatsapp:{configured:metaConfigured,connected:whatsappConnected},
  instagram:{configured:metaConfigured,connected:instagramConnected},
  email:{available:false},
  storefront:{available:false},
  vertex:{configured:Boolean(env.GOOGLE_CLOUD_PROJECT)},
  agents:{configured:Boolean(env.FIREBASE_WEB_API_KEY&&env.RELAY_AGENT_EMAILS),allowlistCount:(env.RELAY_AGENT_EMAILS||'').split(',').filter(Boolean).length},
  capabilities:{inboundMessagesPersisted:Boolean(db)}
 }
}

function agentEmails(){return new Set((env.RELAY_AGENT_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean))}
function allowedShops(){return (env.RELAY_ALLOWED_SHOPS||'').split(',').map(x=>x.trim().toLowerCase()).filter(validShop)}
function bearer(req){const m=(req.headers.authorization||'').match(/^Bearer\s+(.+)$/i);return m?.[1]||''}
async function verifyAgent(req){
 if(!db||!env.FIREBASE_WEB_API_KEY||!agentEmails().size||!allowedShops().length)throw Object.assign(new Error('Agent sign-in is not configured for this workspace'),{status:503});
 const token=bearer(req);if(!token)throw Object.assign(new Error('Sign in to continue'),{status:401});
 let user;try{user=await getAuth(getApps().find(app=>app.name==='relay')).verifyIdToken(token)}catch{throw Object.assign(new Error('Your sign-in expired. Please sign in again.'),{status:401})}
 const email=(user.email||'').toLowerCase();if(!email||!agentEmails().has(email))throw Object.assign(new Error('This account is not on the workspace agent list'),{status:403});
 return {uid:user.uid,email,shops:allowedShops()};
}
async function authLogin(req,res){
 if(!env.FIREBASE_WEB_API_KEY)return reply(res,503,{error:'Agent sign-in is not configured'});
 const {email,password}=await json(req);if(typeof email!=='string'||typeof password!=='string'||password.length<1)return reply(res,400,{error:'Enter your email and password'});
 const response=await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${env.FIREBASE_WEB_API_KEY}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});const data=await response.json();if(!response.ok)return reply(res,401,{error:data.error?.message==='INVALID_LOGIN_CREDENTIALS'?'Email or password is incorrect':'Could not sign in. Check the Firebase Auth setup.'});
 return reply(res,200,{idToken:data.idToken,refreshToken:data.refreshToken,expiresIn:Number(data.expiresIn),email:data.email});
}
async function authSession(req,res){const user=await verifyAgent(req);reply(res,200,{user:{uid:user.uid,email:user.email},shops:user.shops})}
async function authRefresh(req,res){if(!env.FIREBASE_WEB_API_KEY)return reply(res,503,{error:'Agent sign-in is not configured'});const {refreshToken}=await json(req);if(typeof refreshToken!=='string'||!refreshToken)return reply(res,400,{error:'Refresh token is required'});const response=await fetch(`https://securetoken.googleapis.com/v1/token?key=${env.FIREBASE_WEB_API_KEY}`,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:refreshToken})});const data=await response.json();if(!response.ok)return reply(res,401,{error:'Your session expired. Sign in again.'});reply(res,200,{idToken:data.id_token,refreshToken:data.refresh_token,expiresIn:Number(data.expires_in)})}
async function inboxList(req,res,url){
 const agent=await verifyAgent(req);const shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});
 const snap=await shopDoc(shop).collection('conversations').orderBy('lastMessageAt','desc').limit(100).get();const items=snap.docs.map(doc=>({id:doc.id,...doc.data()}));
 reply(res,200,{shop,conversations:items});
}
async function conversationMessages(req,res,url,convId){const agent=await verifyAgent(req),shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});const ref=shopDoc(shop).collection('conversations').doc(convId),exists=await ref.get();if(!exists.exists)return reply(res,404,{error:'Conversation not found'});const snap=await ref.collection('messages').orderBy('createdAt','desc').limit(50).get();reply(res,200,{messages:snap.docs.reverse().map(m=>({id:m.id,...m.data()}))})}
async function sendInboxMessage(req,res,url,convId){
 const agent=await verifyAgent(req),shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});
 const {text,note}=await json(req);if(typeof text!=='string'||!text.trim()||text.length>4000)return reply(res,400,{error:'Enter a message up to 4,000 characters'});
 const ref=shopDoc(shop).collection('conversations').doc(convId),snap=await ref.get();if(!snap.exists)return reply(res,404,{error:'Conversation not found'});const c=snap.data(),now=new Date();
 if(note){const id=randomBytes(16).toString('hex');await ref.collection('messages').doc(id).set({direction:'note',body:text.trim(),author:agent.email,createdAt:now});await ref.set({lastMessageAt:now,lastMessageText:`Note: ${text.trim()}`,updatedAt:now},{merge:true});return reply(res,200,{ok:true,message:{id,direction:'note',body:text.trim(),createdAt:now}})}
 const isComment=['facebook_comment','instagram_comment'].includes(c.provider);const lastInbound=c.lastCustomerMessageAt?.toDate?.();if(!isComment&&(!lastInbound||Date.now()-lastInbound.getTime()>24*60*60*1000))return reply(res,422,{error:'The free-form reply window has expired. Use an approved channel template.'});
 const connection=await shopDoc(shop).collection('connections').doc('meta').get();if(!connection.exists)return reply(res,503,{error:'Meta channel is not connected'});const meta=connection.data(),parts=String(c.externalId||'').split(':'),accountId=parts[0],recipientId=parts.slice(1).join(':');let endpoint,payload,token;
 if(c.provider==='whatsapp'){const wa=(meta.wabas||[]).find(x=>x.id===accountId);if(!wa)return reply(res,503,{error:'WhatsApp number is no longer connected'});endpoint=`https://graph.facebook.com/${env.META_API_VERSION||'v27.0'}/${wa.id}/messages`;payload={messaging_product:'whatsapp',to:recipientId,type:'text',text:{body:text.trim()}};token=decrypt(meta.userTokenEnc)}
 else if(c.provider==='messenger'||c.provider==='instagram'){const page=(meta.pages||[]).find(x=>c.provider==='messenger'?x.id===accountId:x.instagram?.id===accountId);if(!page)return reply(res,503,{error:'Meta Page is no longer connected'});endpoint=`https://graph.facebook.com/${env.META_API_VERSION||'v27.0'}/${page.id}/messages`;payload={recipient:{id:recipientId},messaging_type:'RESPONSE',message:{text:text.trim()}};token=decrypt(page.accessTokenEnc)}
 else if(isComment){const page=(meta.pages||[]).find(x=>x.id===c.accountId||x.instagram?.id===c.accountId);if(!page||!c.commentId)return reply(res,503,{error:'Meta comment account is no longer connected'});token=decrypt(page.accessTokenEnc);endpoint=`https://graph.facebook.com/${env.META_API_VERSION||'v27.0'}/${encodeURIComponent(c.commentId)}/${c.provider==='instagram_comment'?'replies':'comments'}`;payload={message:text.trim()}}
 else return reply(res,422,{error:'Replies for this channel are not supported yet'});
 const sent=await fetch(endpoint,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(payload)}),result=await sent.json();if(!sent.ok)return reply(res,502,{error:result.error?.message||'The channel did not accept the reply'});
 const providerId=result.messages?.[0]?.id||result.message_id||result.id||randomBytes(12).toString('hex'),messageRef=ref.collection('messages').doc(stableDocId(`${c.provider}:${providerId}`));await messageRef.set({providerMessageId:providerId,direction:'out',body:text.trim(),deliveryStatus:'sent',createdAt:now});await ref.set({lastMessageAt:now,lastMessageText:text.trim(),updatedAt:now},{merge:true});reply(res,200,{ok:true,message:{id:providerId,direction:'out',body:text.trim(),createdAt:now}});
}
async function updateConversation(req,res,url,convId){const agent=await verifyAgent(req),shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});const data=await json(req),patch={updatedAt:new Date()};if(typeof data.status==='string'&&['open','resolved'].includes(data.status))patch.status=data.status;if(typeof data.assignee==='string'&&(data.assignee===''||agentEmails().has(data.assignee.toLowerCase())))patch.assignee=data.assignee||null;if(Number.isInteger(data.unreadCount)&&data.unreadCount>=0)patch.unreadCount=data.unreadCount;if(!patch.status&&patch.assignee===undefined&&patch.unreadCount===undefined)return reply(res,400,{error:'No supported conversation changes were provided'});const ref=shopDoc(shop).collection('conversations').doc(convId);await ref.set(patch,{merge:true});reply(res,200,{ok:true,...patch})}
function stableDocId(value){return createHmac('sha256',env.SHOPIFY_API_SECRET||env.FIREBASE_PROJECT_ID||'relay').update(value).digest('hex')}
async function saveInbound({shop,provider,externalId,messageId,text,timestamp,customer={},payload={},conversationFields={}}){
 if(!db||!validShop(shop)||!externalId||!messageId)return false;
 const shopRef=shopDoc(shop),convId=stableDocId(`${provider}:${externalId}`),convRef=shopRef.collection('conversations').doc(convId),messageRef=convRef.collection('messages').doc(stableDocId(`${provider}:${messageId}`));
 await db.runTransaction(async tx=>{
  const old=await tx.get(messageRef);if(old.exists)return;
  const conv=await tx.get(convRef),previous=conv.exists?conv.data():{};
  const createdAt=new Date(Number(timestamp||Date.now()));
  tx.set(messageRef,{providerMessageId:messageId,direction:'in',body:String(text||''),payload,createdAt});
  tx.set(convRef,{provider,externalId,channel:provider,customer:{...previous.customer,...customer},status:previous.status||'open',assignee:previous.assignee||null,tags:previous.tags||[],unreadCount:(previous.unreadCount||0)+1,lastCustomerMessageAt:createdAt,lastMessageAt:createdAt,lastMessageText:String(text||''),...conversationFields,updatedAt:new Date()},{merge:true});
 });
 return true;
}
async function shopsForMetaAccount(accountId,provider){
 if(!db||!accountId)return [];
 const shops=await db.collection('shops').get(),matches=[];
 for(const s of shops.docs){const m=await s.ref.collection('connections').doc('meta').get();if(!m.exists)continue;const data=m.data();
  const pageMatch=(data.pages||[]).some(p=>['messenger','facebook_comment'].includes(provider)?p.id===accountId:provider.startsWith('instagram')&&p.instagram?.id===accountId);
  const waMatch=provider==='whatsapp'&&(data.wabas||[]).some(w=>w.id===accountId);
  if(pageMatch||waMatch)matches.push(s.id);
 }
 return matches;
}
async function processMetaWebhook(event){
 for(const entry of event.entry||[]){
  const object=event.object||'';
  for(const item of entry.messaging||[]){
   if(!item.message||item.message.is_echo||item.message.is_deleted)continue;
   const provider=object==='instagram'?'instagram':'messenger',shops=await shopsForMetaAccount(entry.id,provider),text=item.message.text||item.message.attachments?.map(a=>a.type||'attachment').join(', ')||'';
   for(const shop of shops)await saveInbound({shop,provider,externalId:`${entry.id}:${item.sender?.id||'unknown'}`,messageId:item.message.mid||`${item.timestamp}:${item.sender?.id}`,text,timestamp:item.timestamp,customer:{externalId:item.sender?.id||'',name:item.sender?.name||'',channelId:item.sender?.id||''},payload:item.message});
  }
  for(const change of entry.changes||[]){const value=change.value||{};
   if(object==='instagram'&&change.field==='comments'&&value.id&&value.text){const shops=await shopsForMetaAccount(entry.id,'instagram');if(value.from?.id&&value.from.id!==value.self_ig_scoped_id){for(const shop of shops)await saveInbound({shop,provider:'instagram_comment',externalId:value.id,messageId:value.id,text:value.text,timestamp:value.created_time?Date.parse(value.created_time):Date.now(),customer:{externalId:value.from?.id||'',name:value.from?.username||'Instagram user'},payload:value,conversationFields:{commentId:value.id,accountId:entry.id,mediaId:value.media?.id||'',parentCommentId:value.parent_id||''}})}}
   if(object==='page'&&change.field==='feed'&&value.item==='comment'&&value.verb==='add'&&value.comment_id&&value.message&&value.from?.id!==entry.id){const shops=await shopsForMetaAccount(entry.id,'messenger');for(const shop of shops)await saveInbound({shop,provider:'facebook_comment',externalId:value.comment_id,messageId:value.comment_id,text:value.message,timestamp:value.created_time?Date.parse(value.created_time):Date.now(),customer:{externalId:value.from?.id||'',name:value.from?.name||'Facebook user'},payload:value,conversationFields:{commentId:value.comment_id,accountId:entry.id,mediaId:value.post_id||'',parentCommentId:value.parent_id||''}})}
   if(change.field==='messages'){const phoneId=value.metadata?.phone_number_id,shops=await shopsForMetaAccount(phoneId,'whatsapp');for(const msg of value.messages||[]){const contact=(value.contacts||[]).find(c=>c.wa_id===msg.from),text=msg.text?.body||msg.image?.caption||msg.document?.caption||`[${msg.type||'message'}]`;for(const shop of shops)await saveInbound({shop,provider:'whatsapp',externalId:`${phoneId}:${msg.from}`,messageId:msg.id,text,timestamp:Number(msg.timestamp)*1000,customer:{externalId:msg.from,name:contact?.profile?.name||'',phone:msg.from},payload:msg})}}
  }
  }
}

async function draftReply({message,channel,customer,orders=[]}){
 if(!env.GOOGLE_CLOUD_PROJECT)throw new Error('Vertex AI is not configured');
 const vertex=new VertexAI({project:env.GOOGLE_CLOUD_PROJECT,location:env.GOOGLE_CLOUD_LOCATION||'us-central1'});
 const model=vertex.getGenerativeModel({model:env.VERTEX_MODEL||'gemini-2.5-flash',systemInstruction:{role:'system',parts:[{text:'You draft concise, warm customer support replies for an ecommerce store. Use only supplied facts. Do not claim an order was changed, refunded, or shipped. If information is missing, ask a useful follow-up. Return only the draft reply.'}]}});
 const context=`Channel: ${channel||'unknown'}\nCustomer: ${customer||'unknown'}\nOrder context: ${JSON.stringify(orders).slice(0,3000)}\nCustomer message: ${message}`;
 const result=await model.generateContent({contents:[{role:'user',parts:[{text:context}]}],generationConfig:{temperature:0.3,maxOutputTokens:220}});
 return result.response.candidates?.[0]?.content?.parts?.map(x=>x.text||'').join('').trim()||'';
}

async function route(req,res){const url=new URL(req.url,env.APP_URL||`http://localhost:${port}`);if(req.method==='GET'&&url.pathname==='/health')return reply(res,200,{ok:true,service:'relay'});if(req.method==='GET'&&url.pathname==='/auth/install')return shopifyInstall(url,res);if(req.method==='GET'&&url.pathname==='/auth/callback')return shopifyCallback(url,res);if(req.method==='GET'&&url.pathname==='/auth/meta')return metaConnect(url,res);if(req.method==='GET'&&url.pathname==='/auth/meta/callback')return metaCallback(url,res);if(req.method==='GET'&&url.pathname==='/webhooks/meta')return metaWebhook(req,res,url,Buffer.alloc(0));if(req.method==='POST'&&url.pathname==='/webhooks/meta')return metaWebhook(req,res,url,await body(req));if(req.method==='POST'&&url.pathname.startsWith('/webhooks/shopify/'))return shopifyWebhook(req,res,await body(req));if(req.method==='GET'&&url.pathname==='/api/auth/config')return reply(res,200,{enabled:Boolean(db&&env.FIREBASE_WEB_API_KEY&&env.RELAY_AGENT_EMAILS&&env.RELAY_ALLOWED_SHOPS),projectId:firebaseProjectId});if(req.method==='POST'&&url.pathname==='/api/auth/login')return authLogin(req,res);if(req.method==='GET'&&url.pathname==='/api/auth/session')return authSession(req,res);if(req.method==='POST'&&url.pathname==='/api/auth/refresh')return authRefresh(req,res);if(req.method==='GET'&&url.pathname==='/api/conversations')return inboxList(req,res,url);if(req.method==='GET'&&/^\/api\/conversations\/[^/]+\/messages$/.test(url.pathname))return conversationMessages(req,res,url,decodeURIComponent(url.pathname.split('/')[3]));if(req.method==='POST'&&/^\/api\/conversations\/[^/]+\/messages$/.test(url.pathname))return sendInboxMessage(req,res,url,decodeURIComponent(url.pathname.split('/')[3]));if(req.method==='PATCH'&&/^\/api\/conversations\/[^/]+$/.test(url.pathname))return updateConversation(req,res,url,decodeURIComponent(url.pathname.split('/')[3]));if(req.method==='POST'&&url.pathname==='/api/ai/draft'){await verifyAgent(req);const data=await json(req);if(!data.message)return reply(res,400,{error:'message is required'});try{return reply(res,200,{draft:await draftReply(data)})}catch(e){console.error('Vertex draft failed',e.message);return reply(res,503,{error:'AI draft is unavailable. Check Vertex AI project and credentials.'})}}if(req.method==='POST'&&url.pathname==='/api/send')return reply(res,503,{error:'Message sending is disabled until workspace sign-in and access checks are implemented.'});if(req.method==='GET'&&url.pathname==='/api/status')return reply(res,200,await setupStatus());if(req.method==='POST'&&url.pathname==='/api/setup/meta')return saveMetaCredentials(req,res);if(req.method==='GET'){const file=url.pathname==='/'?'index.html':normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');if(file.includes('..'))return reply(res,400,{error:'Invalid path'});try{const buf=await readFile(join(root,file));const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'};res.writeHead(200,{'content-type':`${types[extname(file)]||'application/octet-stream'}; charset=utf-8`});return res.end(buf)}catch{return reply(res,404,{error:'Not found'})}}reply(res,404,{error:'Not found'})}

export default async function handler(req,res){
 try { await route(req,res); }
 catch(err) { console.error(err); if(!res.headersSent) reply(res,500,{error:'Internal server error'}); else res.end(); }
}
