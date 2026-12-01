import http from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createHmac, timingSafeEqual, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { extname, join, normalize } from 'node:path';
import { applicationDefault, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const { VertexAI } = await import('@google-cloud/vertexai');
const env = process.env;
const firebaseConfig = JSON.parse(await readFile(new URL('./firebase-config.json', import.meta.url), 'utf8'));
const firebaseProjectId = env.FIREBASE_PROJECT_ID || firebaseConfig.projectId;
const firebaseWebApiKey = env.FIREBASE_WEB_API_KEY || firebaseConfig.apiKey;
const firebaseCredentialsConfigured = Boolean(env.FIREBASE_SERVICE_ACCOUNT_JSON || env.GOOGLE_APPLICATION_CREDENTIALS || env.K_SERVICE || env.FUNCTION_TARGET || existsSync(join(env.HOME || '', '.config/gcloud/application_default_credentials.json')));
let db = null;
if(firebaseProjectId&&firebaseCredentialsConfigured){
 try{
  const credential=env.FIREBASE_SERVICE_ACCOUNT_JSON?cert(JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON)):applicationDefault();
  const firebaseApp=getApps().find(app=>app.name==='relay')||initializeApp({credential,projectId:firebaseProjectId},'relay');
  db=getFirestore(firebaseApp);
 }catch(error){console.error('Firebase Admin initialization failed',error.message)}
}
const FIRESTORE_SCHEMA_VERSION=2;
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
const FIRST_ADMIN_EMAIL='sherif@zahrangroup.com';

function encrypt(value){ if(!key||key.length!==32) throw new Error('TOKEN_ENCRYPTION_KEY must be a base64 encoded 32-byte key'); const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv); const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]); return [iv.toString('base64'),cipher.getAuthTag().toString('base64'),body.toString('base64')].join('.'); }
function decrypt(value){ if(!key||key.length!==32) throw new Error('Invalid token encryption configuration'); const [iv,tag,body]=value.split('.'); const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64')); decipher.setAuthTag(Buffer.from(tag,'base64')); return Buffer.concat([decipher.update(Buffer.from(body,'base64')),decipher.final()]).toString(); }
const safeEq=(a,b)=>{const aa=Buffer.from(a||''),bb=Buffer.from(b||'');return aa.length===bb.length&&timingSafeEqual(aa,bb)};
async function body(req){const chunks=[];for await(const c of req)chunks.push(c);return Buffer.concat(chunks)}
async function json(req){return JSON.parse((await body(req)).toString()||'{}')}
function reply(res,status,data,headers={}){res.writeHead(status,{'content-type':'application/json; charset=utf-8',...headers});res.end(JSON.stringify(data))}
function publicOrigin(req){
 const host=String(req.headers['x-forwarded-host']||req.headers.host||'').split(',')[0].trim();
 if(!host||/[\s/@]/.test(host))throw Object.assign(new Error('Could not determine the public app address'),{status:503});
 const forwarded=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim();
 const protocol=forwarded==='http'||forwarded==='https'?forwarded:(host.startsWith('localhost:')?'http':'https');
 return `${protocol}://${host}`;
}
function validShop(shop){return /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/.test(shop||'')}
function validShopifyHmac(params,secret){const h=params.get('hmac');if(!h||!secret)return false;const entries=[...params.entries()].filter(([k])=>k!=='hmac'&&k!=='signature').sort(([a],[b])=>a.localeCompare(b));const message=entries.map(([k,v])=>`${k}=${v}`).join('&');return safeEq(createHmac('sha256',secret).update(message).digest('hex'),h)}
function validShopifyWebhook(raw,signature,secret){if(!secret||!signature)return false;return safeEq(createHmac('sha256',secret).update(raw).digest('base64'),signature)}
async function getShopifyConfig(){if(!db)return {apiKey:env.SHOPIFY_API_KEY||'',apiSecret:env.SHOPIFY_API_SECRET||''};const snap=await db.collection('settings').doc('integrations').get(),data=snap.data()||{};return {apiKey:data.shopifyApiKeyEnc?decrypt(data.shopifyApiKeyEnc):env.SHOPIFY_API_KEY||'',apiSecret:data.shopifyApiSecretEnc?decrypt(data.shopifyApiSecretEnc):env.SHOPIFY_API_SECRET||''}}
async function getMetaConfig(){if(db){const snap=await db.collection('settings').doc('integrations').get();if(snap.exists){const data=snap.data();return {appId:data.metaAppId,appSecretEnc:data.metaAppSecretEnc,appSecret:data.metaAppSecretEnc?decrypt(data.metaAppSecretEnc):'',webhookVerifyToken:data.metaWebhookVerifyEnc?decrypt(data.metaWebhookVerifyEnc):''}}}return {appId:'',appSecret:'',webhookVerifyToken:''}}
function validMeta(raw,signature,secret){if(!secret||!signature?.startsWith('sha256='))return false;return safeEq(createHmac('sha256',secret).update(raw).digest('hex'),signature.slice(7))}

function shopDoc(shop){return db.collection('shops').doc(shop)}
async function saveState(state,data){await db.collection('install_states').doc(state).set({...data,expiresAt:new Date(Date.now()+600000)})}
async function consumeState(state,provider){if(!/^[a-f0-9]{48}$/.test(state||''))return null;const ref=db.collection('install_states').doc(state);return db.runTransaction(async tx=>{const snap=await tx.get(ref);if(!snap.exists)return null;const data=snap.data();if(data.provider!==provider||!data.expiresAt||data.expiresAt.toMillis()<Date.now())return null;tx.delete(ref);return data})}
async function shopifyInstall(req,url,res){const shop=url.searchParams.get('shop');if(!validShop(shop))return reply(res,400,{error:'Provide a valid *.myshopify.com shop domain'});const config=await getShopifyConfig(),appUrl=publicOrigin(req);if(!config.apiKey||!config.apiSecret||!key||key.length!==32)return reply(res,503,{error:'Save Shopify app credentials in Channel setup first'});if(!db)return reply(res,503,{error:'The database is not configured yet'});const state=randomBytes(24).toString('hex');await saveState(state,{provider:'shopify',shop});const redirect='https://'+shop+'/admin/oauth/authorize?client_id='+encodeURIComponent(config.apiKey)+'&scope='+encodeURIComponent(scopes.join(','))+'&redirect_uri='+encodeURIComponent(appUrl+'/auth/callback')+'&state='+state;res.writeHead(302,{location:redirect,'cache-control':'no-store'});res.end()}
async function shopifyCallback(url,res){const p=url.searchParams,shop=p.get('shop'),state=p.get('state'),code=p.get('code'),config=await getShopifyConfig();if(!validShop(shop)||!code||!validShopifyHmac(p,config.apiSecret))return reply(res,401,{error:'Invalid Shopify callback signature'});const saved=await consumeState(state,'shopify');if(!saved||saved.shop!==shop)return reply(res,401,{error:'Invalid or expired install state'});const tokenRes=await fetch('https://'+shop+'/admin/oauth/access_token',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_id:config.apiKey,client_secret:config.apiSecret,code})});if(!tokenRes.ok)return reply(res,502,{error:'Shopify token exchange failed'});const token=await tokenRes.json();await shopDoc(shop).set({domain:shop,accessTokenEnc:encrypt(token.access_token),scopes:(token.scope||'').split(',').filter(Boolean),installedAt:new Date(),uninstalledAt:null},{merge:true});res.writeHead(302,{location:'/setup.html?connected=shopify'});res.end()}
async function shopifyWebhook(req,res,raw){const shop=req.headers['x-shopify-shop-domain']||'',config=await getShopifyConfig();if(!validShopifyWebhook(raw,req.headers['x-shopify-hmac-sha256'],config.apiSecret))return reply(res,401,{error:'Invalid Shopify webhook signature'});const topic=req.headers['x-shopify-topic']||'',id=req.headers['x-shopify-webhook-id']||randomBytes(12).toString('hex');const ref=db.collection('webhook_events').doc(createHmac('sha256',env.FIREBASE_PROJECT_ID||'relay').update(shop+':'+id).digest('hex'));const inserted=await db.runTransaction(async tx=>{const snap=await tx.get(ref);if(snap.exists)return false;tx.create(ref,{provider:'shopify',shop,topic,eventId:id,createdAt:new Date()});return true});if(!inserted)return reply(res,200,{ok:true,duplicate:true});if(topic==='app/uninstalled')await shopDoc(shop).set({uninstalledAt:new Date(),accessTokenEnc:''},{merge:true});reply(res,200,{ok:true})}

async function metaConnect(req,url,res){const shop=url.searchParams.get('shop');if(!validShop(shop))return reply(res,400,{error:'Enter the connected Shopify store domain first'});if(!db)return reply(res,503,{error:'Firebase is not configured'});const installed=await shopDoc(shop).get();if(!installed.exists||!installed.data().accessTokenEnc||installed.data().uninstalledAt)return reply(res,400,{error:'Connect this Shopify store first'});const meta=await getMetaConfig();if(!meta.appId||!meta.appSecret||!key||key.length!==32)return reply(res,503,{error:'Save Meta credentials and configure the database and encryption key first'});const state=randomBytes(24).toString('hex');await saveState(state,{provider:'meta',shop});const redirectUri=publicOrigin(req)+'/auth/meta/callback';const params=new URLSearchParams({client_id:meta.appId,redirect_uri:redirectUri,state,scope:metaScopes.join(','),response_type:'code'});res.writeHead(302,{location:'https://www.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/dialog/oauth?'+params,'cache-control':'no-store'});res.end()}
async function metaCallback(req,url,res){const state=url.searchParams.get('state'),code=url.searchParams.get('code'),meta=await getMetaConfig();if(url.searchParams.get('error'))return reply(res,400,{error:'Meta authorization was cancelled or denied'});if(!state||!code)return reply(res,400,{error:'Missing Meta authorization code'});const saved=await consumeState(state,'meta');if(!saved||!validShop(saved.shop))return reply(res,401,{error:'Invalid or expired Meta authorization state'});const redirectUri=publicOrigin(req)+'/auth/meta/callback';const tokenUrl=new URL('https://graph.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/oauth/access_token');Object.entries({client_id:meta.appId,client_secret:meta.appSecret,redirect_uri:redirectUri,code}).forEach(([k,v])=>tokenUrl.searchParams.set(k,v));const tr=await fetch(tokenUrl),shortToken=await tr.json();if(!tr.ok||!shortToken.access_token)return reply(res,502,{error:shortToken.error?.message||'Meta token exchange failed'});const longUrl=new URL('https://graph.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/oauth/access_token');Object.entries({grant_type:'fb_exchange_token',client_id:meta.appId,client_secret:meta.appSecret,fb_exchange_token:shortToken.access_token}).forEach(([k,v])=>longUrl.searchParams.set(k,v));const lr=await fetch(longUrl),longToken=await lr.json();if(!lr.ok||!longToken.access_token)return reply(res,502,{error:longToken.error?.message||'Meta long-lived token exchange failed'});const userToken=longToken.access_token;const pagesUrl=new URL('https://graph.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/me/accounts');pagesUrl.searchParams.set('fields','id,name,access_token,instagram_business_account{id,username}');pagesUrl.searchParams.set('access_token',userToken);const pr=await fetch(pagesUrl),pageData=await pr.json();if(!pr.ok)return reply(res,502,{error:pageData.error?.message||'Could not list Meta Pages'});const pages=(pageData.data||[]).map(p=>({id:p.id,name:p.name,accessTokenEnc:encrypt(p.access_token),instagram:p.instagram_business_account?{id:p.instagram_business_account.id,username:p.instagram_business_account.username||''}:null}));const businessesUrl=new URL('https://graph.facebook.com/'+(env.META_API_VERSION||'v27.0')+'/me/businesses');businessesUrl.searchParams.set('fields','id,name,owned_whatsapp_business_accounts{id,name,phone_numbers{id,display_phone_number}}');businessesUrl.searchParams.set('access_token',userToken);const br=await fetch(businessesUrl),businessData=await br.json();const wabas=br.ok?(businessData.data||[]).flatMap(b=>(b.owned_whatsapp_business_accounts?.data||[]).flatMap(w=>(w.phone_numbers?.data||[]).map(ph=>({id:ph.id,displayPhoneNumber:ph.display_phone_number||'',wabaId:w.id,wabaName:w.name||b.name||''})))):[];await shopDoc(saved.shop).collection('connections').doc('meta').set({pages,userTokenEnc:encrypt(userToken),connectedAt:new Date(),wabas}, {merge:true});res.writeHead(302,{location:'/setup.html?connected=meta','cache-control':'no-store'});res.end()}
async function metaWebhook(req,res,url,raw){const meta=await getMetaConfig();if(req.method==='GET'){const mode=url.searchParams.get('hub.mode'),token=url.searchParams.get('hub.verify_token'),challenge=url.searchParams.get('hub.challenge');if(mode==='subscribe'&&meta.webhookVerifyToken&&safeEq(token,meta.webhookVerifyToken)){res.writeHead(200,{'content-type':'text/plain'});return res.end(challenge||'')}return reply(res,403,{error:'Webhook verification failed'})}if(!validMeta(raw,req.headers['x-hub-signature-256'],meta.appSecret))return reply(res,401,{error:'Invalid Meta webhook signature'});const event=JSON.parse(raw.toString()||'{}');await processMetaWebhook(event);reply(res,200,{ok:true})}

async function saveMetaCredentials(req,res){const agent=await requireAdmin(req);if(!db||!key||key.length!==32)return reply(res,503,{error:'The database and encryption key must be configured first'});const data=await json(req),verifyToken=String(data.webhookVerifyToken||'').trim();if(!/^\d{5,20}$/.test(data.appId||'')||typeof data.appSecret!=='string'||data.appSecret.length<12||verifyToken.length<20||verifyToken.length>200)return reply(res,400,{error:'Enter a valid Meta App ID, App Secret, and webhook token (20–200 characters)'});await db.collection('settings').doc('integrations').set({metaAppId:data.appId,metaAppSecretEnc:encrypt(data.appSecret),metaWebhookVerifyEnc:encrypt(verifyToken),updatedAt:new Date(),updatedBy:agent.email},{merge:true});return reply(res,200,{ok:true})}
async function saveShopifyCredentials(req,res){const agent=await requireAdmin(req);if(!db||!key||key.length!==32)return reply(res,503,{error:'The database and encryption key must be configured first'});const data=await json(req),apiKey=String(data.apiKey||'').trim(),apiSecret=String(data.apiSecret||'').trim(),ref=db.collection('settings').doc('integrations'),snap=await ref.get(),existing=snap.data()||{};if(!/^\w{10,100}$/.test(apiKey)||apiSecret&& (apiSecret.length<16||apiSecret.length>300)||!apiSecret&&!existing.shopifyApiSecretEnc)return reply(res,400,{error:'Enter a valid Shopify API key and API secret'});await ref.set({shopifyApiKeyEnc:encrypt(apiKey),...(apiSecret?{shopifyApiSecretEnc:encrypt(apiSecret)}:{}),updatedAt:new Date(),updatedBy:agent.email},{merge:true});return reply(res,200,{ok:true,configured:true})}

async function saveEmailSettings(req,res){
 const agent=await requireAdmin(req);
 if(!db||!key||key.length!==32)return reply(res,503,{error:'Firebase and the encryption key must be configured first'});
 const data=await json(req),fromEmail=String(data.fromEmail||'').trim().toLowerCase(),fromName=String(data.fromName||'').trim(),replyTo=String(data.replyTo||'').trim().toLowerCase(),apiKey=String(data.apiKey||'').trim();
 const validEmail=value=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
 if(!validEmail(fromEmail)||fromName.length>100||replyTo&&!validEmail(replyTo))return reply(res,400,{error:'Enter a valid sender email, optional sender name, and optional reply-to address'});
 if(apiKey&&apiKey.length<12)return reply(res,400,{error:'Enter a valid Resend API key'});
 const ref=db.collection('settings').doc('integrations'),snap=await ref.get(),existing=snap.data()||{};
 if(!apiKey&&!existing.emailApiKeyEnc)return reply(res,400,{error:'Enter a Resend API key to configure email delivery'});
 await ref.set({emailProvider:'resend',emailApiKeyEnc:apiKey?encrypt(apiKey):existing.emailApiKeyEnc,emailFrom:fromEmail,emailFromName:fromName,emailReplyTo:replyTo,updatedAt:new Date(),updatedBy:agent.email},{merge:true});
 return reply(res,200,{ok:true,configured:true});
}

async function sendComposedEmail(req,res,url){
 const agent=await verifyAgent(req),shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});
 const data=await json(req),email=String(data.to||'').trim().toLowerCase(),subject=String(data.subject||'').trim(),text=String(data.text||'').trim(),validEmail=value=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),list=value=>Array.isArray(value)?value.map(x=>String(x).trim().toLowerCase()).filter(Boolean):[];
 const cc=list(data.cc),bcc=list(data.bcc);if(!validEmail(email)||!subject||subject.length>200||!text||text.length>20000||[...cc,...bcc].some(x=>!validEmail(x)))return reply(res,400,{error:'Enter a valid recipient, subject, message, and optional valid CC/BCC addresses'});
 const snap=await db.collection('settings').doc('integrations').get(),settings=snap.data()||{};if(settings.emailProvider!=='resend'||!settings.emailApiKeyEnc)return reply(res,409,{error:'Set up email delivery in Channel setup before sending'});
 let apiKey;try{apiKey=decrypt(settings.emailApiKeyEnc)}catch{return reply(res,503,{error:'Email API key encryption is not available'})}
 const fromName=String(settings.emailFromName||'').trim(),from=fromName?`${fromName.replace(/[<>\r\n]/g,'')} <${settings.emailFrom}>`:settings.emailFrom,payload={from,to:[email],subject,text};if(cc.length)payload.cc=cc;if(bcc.length)payload.bcc=bcc;if(settings.emailReplyTo)payload.reply_to=settings.emailReplyTo;
 const sent=await fetch('https://api.resend.com/emails',{method:'POST',headers:{authorization:`Bearer ${apiKey}`,'content-type':'application/json'},body:JSON.stringify(payload)}),result=await sent.json().catch(()=>({}));if(!sent.ok)return reply(res,502,{error:result.message||'Resend did not accept the email'});
 const now=new Date();await shopDoc(shop).collection('email_outbox').doc(stableDocId(result.id||`${email}:${now.toISOString()}`)).set({provider:'resend',providerMessageId:result.id||'',from:settings.emailFrom,to:email,cc,bcc,subject,text,sentBy:agent.email,sentAt:now},{merge:true});return reply(res,200,{ok:true,id:result.id||''});
}

async function sendWhatsAppTemplate(req,res,url){
 const agent=await verifyAgent(req),shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});
 const data=await json(req),to=String(data.to||'').replace(/[+\s()-]/g,''),phoneId=String(data.phoneId||''),name=String(data.templateName||''),language=String(data.language||''),params=Array.isArray(data.bodyParams)?data.bodyParams.map(x=>String(x).trim()):[];
 if(!/^\d{7,15}$/.test(to)||!phoneId||!name||!language||params.some(x=>!x||x.length>1024))return reply(res,400,{error:'Enter a valid phone number and approved WhatsApp template details'});
 const ref=shopDoc(shop).collection('connections').doc('meta'),snap=await ref.get();if(!snap.exists)return reply(res,409,{error:'Connect WhatsApp in Channel setup first'});const meta=snap.data(),waba=(meta.wabas||[]).find(x=>x.id===phoneId);if(!waba)return reply(res,403,{error:'The selected WhatsApp number is not connected to this store'});
 const token=decrypt(meta.userTokenEnc),base=`https://graph.facebook.com/${env.META_API_VERSION||'v27.0'}/${waba.wabaId}/message_templates`,templatesResponse=await fetch(`${base}?fields=id,name,status,category,language,components&limit=100`,{headers:{authorization:`Bearer ${token}`}}),templateResult=await templatesResponse.json();if(!templatesResponse.ok)return reply(res,502,{error:templateResult.error?.message||'Could not verify the WhatsApp template'});
 const template=(templateResult.data||[]).find(x=>x.name===name&&x.language===language&&x.status==='APPROVED');if(!template||!['UTILITY','MARKETING'].includes(String(template.category||'').toUpperCase()))return reply(res,422,{error:'Choose an approved Utility or Marketing template'});
 const components=template.components||[],body=components.find(x=>String(x.type).toUpperCase()==='BODY'),unsupported=components.some(x=>!['BODY'].includes(String(x.type).toUpperCase()));if(!body||unsupported)return reply(res,422,{error:'This composer currently supports approved templates with a text body only'});
 const expected=[...String(body.text||'').matchAll(/\{\{\d+\}\}/g)].length;if(expected!==params.length)return reply(res,400,{error:`This template needs ${expected} body value${expected===1?'':'s'}`});
 const payload={messaging_product:'whatsapp',to,type:'template',template:{name,language:{code:language},...(params.length?{components:[{type:'body',parameters:params.map(text=>({type:'text',text}))}]}:{})}};
 const response=await fetch(`https://graph.facebook.com/${env.META_API_VERSION||'v27.0'}/${phoneId}/messages`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(payload)}),result=await response.json();if(!response.ok)return reply(res,502,{error:result.error?.message||'Meta did not accept the WhatsApp message'});
 const id=result.messages?.[0]?.id||randomBytes(12).toString('hex'),now=new Date();await shopDoc(shop).collection('whatsapp_outbox').doc(stableDocId(id)).set({provider:'whatsapp',providerMessageId:id,phoneId,to,templateName:name,language,category:template.category,bodyParams:params,sentBy:agent.email,sentAt:now},{merge:true});return reply(res,200,{ok:true,id});
}

async function setupStatus(){
 const database={configured:Boolean(firebaseProjectId&&firebaseCredentialsConfigured),connected:false,schemaReady:false};
 let shopifyConnected=false,metaConnected=false,instagramConnected=false,whatsappConnected=false,emailSettingsConfigured=false,emailSettings={};
 if(db){
  try{
   const integrationSnap=await db.collection('settings').doc('integrations').get();emailSettings=integrationSnap.data()||{};emailSettingsConfigured=Boolean(emailSettings.emailApiKeyEnc);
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
 const shopifyConfig=await getShopifyConfig().catch(()=>({apiKey:'',apiSecret:''}));
 const shopifyConfigured=Boolean(shopifyConfig.apiKey&&shopifyConfig.apiSecret&&encryptionKeyReady);
 const metaConfig=await getMetaConfig();const metaConfigured=Boolean(metaConfig.appId&&metaConfig.appSecret&&encryptionKeyReady&&db);
 const access=await getWorkspaceAccess().catch(()=>({agentEmails:new Set(),adminEmails:new Set(),shops:[]}));
 return {
  database,
  shopify:{configured:shopifyConfigured,apiKey:shopifyConfig.apiKey||'',connected:shopifyConnected,ready:shopifyConfigured&&database.connected&&database.schemaReady},
  meta:{configured:metaConfigured,appId:metaConfig.appId||'',webhookConfigured:Boolean(metaConfig.webhookVerifyToken),connected:metaConnected},
  whatsapp:{configured:metaConfigured,connected:whatsappConnected},
  instagram:{configured:metaConfigured,connected:instagramConnected},
  email:{available:false,settingsConfigured:emailSettingsConfigured,fromEmail:emailSettings.emailFrom||'',fromName:emailSettings.emailFromName||'',replyTo:emailSettings.emailReplyTo||''},
  storefront:{available:false},
  vertex:{configured:Boolean(env.GOOGLE_CLOUD_PROJECT)},
  agents:{configured:Boolean(firebaseWebApiKey&&(access.agentEmails.size||access.adminEmails.size)),allowlistCount:new Set([...access.agentEmails,...access.adminEmails]).size,storeCount:access.shops.length},
  capabilities:{inboundMessagesPersisted:Boolean(db)}
 }
}

function agentEmails(){return new Set((env.RELAY_AGENT_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean))}
function allowedShops(){return (env.RELAY_ALLOWED_SHOPS||'').split(',').map(x=>x.trim().toLowerCase()).filter(validShop)}
function adminEmails(){return new Set((env.RELAY_ADMIN_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean))}
async function getWorkspaceAccess(){
 const fallback={agentEmails:agentEmails(),adminEmails:adminEmails(),shops:allowedShops(),firstAdminUid:''};
 if(!db)return fallback;
 const snap=await db.collection('settings').doc('access').get();if(!snap.exists)return fallback;
 const data=snap.data()||{};
 return {agentEmails:new Set((data.agentEmails||[]).map(x=>String(x).toLowerCase())),adminEmails:new Set((data.adminEmails||[]).map(x=>String(x).toLowerCase())),shops:(data.shops||[]).map(x=>String(x).toLowerCase()).filter(validShop),firstAdminUid:data.firstAdminUid||''};
}
function bearer(req){const m=(req.headers.authorization||'').match(/^Bearer\s+(.+)$/i);return m?.[1]||''}
async function claimFirstAdmin(user){
 if(!db||String(user.email||'').toLowerCase()!==FIRST_ADMIN_EMAIL||user.email_verified!==true)return false;
 const pendingRef=db.collection('settings').doc('first_admin_pending'),accessRef=db.collection('settings').doc('access');
 return db.runTransaction(async tx=>{
  const [pending,access]=await Promise.all([tx.get(pendingRef),tx.get(accessRef)]),prior=access.exists?access.data():{};
  if(prior.firstAdminUid===user.uid)return true;
  if((prior.adminEmails||[]).length||adminEmails().size)return false;
  if(!pending.exists)return false;
  const draft=pending.data();if(draft.uid!==user.uid||draft.email!==FIRST_ADMIN_EMAIL||!validShop(draft.shop))return false;
  tx.set(accessRef,{agentEmails:[FIRST_ADMIN_EMAIL],adminEmails:[FIRST_ADMIN_EMAIL],shops:[draft.shop],firstAdminUid:user.uid,updatedAt:new Date()});tx.delete(pendingRef);return true;
 });
}
async function verifyAgent(req){
 if(!db||!firebaseWebApiKey)throw Object.assign(new Error('Agent sign-in is not configured for this workspace'),{status:503});
 const token=bearer(req);if(!token)throw Object.assign(new Error('Sign in to continue'),{status:401});
 let user;try{user=await getAuth(getApps().find(app=>app.name==='relay')).verifyIdToken(token)}catch{throw Object.assign(new Error('Your sign-in expired. Please sign in again.'),{status:401})}
 const email=(user.email||'').toLowerCase();if(email===FIRST_ADMIN_EMAIL&&user.email_verified)await claimFirstAdmin(user);
 const access=await getWorkspaceAccess();if(!email||(!access.agentEmails.has(email)&&!access.adminEmails.has(email)))throw Object.assign(new Error('This account is not on the workspace agent list'),{status:403});
 const role=access.adminEmails.has(email)?'admin':'agent';if(role!=='admin'&&!access.shops.length)throw Object.assign(new Error('No store is enabled for this workspace'),{status:403});
 return {uid:user.uid,email,role,shops:access.shops};
}
async function requireAdmin(req){const agent=await verifyAgent(req);if(agent.role!=='admin')throw Object.assign(new Error('Workspace administrator access is required'),{status:403});return agent}
async function shopifyGraphQL(shop,accessToken,query,variables={}){const response=await fetch(`https://${shop}/admin/api/2026-10/graphql.json`,{method:'POST',headers:{'content-type':'application/json','x-shopify-access-token':accessToken},body:JSON.stringify({query,variables})});const result=await response.json();if(!response.ok||result.errors?.length)throw new Error(result.errors?.map(e=>e.message).join('; ')||'Shopify request failed');return result.data}
function normalizedContact(value){return String(value||'').trim().toLowerCase()}
async function syncShopify(req,res,url){const agent=await requireAdmin(req),shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});const ref=shopDoc(shop),snap=await ref.get(),store=snap.data();if(!snap.exists||!store?.accessTokenEnc||store.uninstalledAt)return reply(res,409,{error:'Connect this Shopify store before syncing'});let token;try{token=decrypt(store.accessTokenEnc)}catch{return reply(res,503,{error:'Shopify token encryption is not configured correctly'})}const customerQuery=`query RelayCustomers($after:String){customers(first:50,after:$after,sortKey:UPDATED_AT,reverse:true){edges{cursor node{id firstName lastName defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber} updatedAt numberOfOrders}}pageInfo{hasNextPage endCursor}}}`;const orderQuery=`query RelayOrders($after:String){orders(first:50,after:$after,sortKey:UPDATED_AT,reverse:true){edges{cursor node{id name createdAt updatedAt email phone displayFinancialStatus displayFulfillmentStatus totalPriceSet{shopMoney{amount currencyCode}} customer{id firstName lastName email} lineItems(first:10){nodes{title quantity}}}}pageInfo{hasNextPage endCursor}}}`;let customers=0,orders=0,after=null,more=true;try{while(more&&customers<500){const data=await shopifyGraphQL(shop,token,customerQuery,{after});const page=data.customers;for(const edge of page.edges){const c=edge.node,email=normalizedContact(c.defaultEmailAddress?.emailAddress),phone=String(c.defaultPhoneNumber?.phoneNumber||'').replace(/\D/g,'');await ref.collection('customers').doc(stableDocId(c.id)).set({shopifyId:c.id,name:[c.firstName,c.lastName].filter(Boolean).join(' '),email,phone,updatedAt:c.updatedAt,numberOfOrders:c.numberOfOrders,syncedAt:new Date()},{merge:true});customers++}more=page.pageInfo.hasNextPage;after=page.pageInfo.endCursor}after=null;more=true;while(more&&orders<500){const data=await shopifyGraphQL(shop,token,orderQuery,{after});const page=data.orders;for(const edge of page.edges){const o=edge.node;await ref.collection('orders').doc(stableDocId(o.id)).set({shopifyId:o.id,name:o.name,customerId:o.customer?.id||'',email:normalizedContact(o.email||o.customer?.email),phone:String(o.phone||'').replace(/\D/g,''),createdAt:o.createdAt,updatedAt:o.updatedAt,financialStatus:o.displayFinancialStatus,fulfillmentStatus:o.displayFulfillmentStatus,total:o.totalPriceSet?.shopMoney||null,items:o.lineItems?.nodes||[],syncedAt:new Date()},{merge:true});orders++}more=page.pageInfo.hasNextPage;after=page.pageInfo.endCursor}await ref.set({lastSyncAt:new Date()},{merge:true});return reply(res,200,{ok:true,customers,orders,limited:customers===500||orders===500})}catch(error){console.error('Shopify sync failed',error.message);return reply(res,502,{error:'Shopify sync failed. Check app scopes and store connection.'})}}
async function whatsappTemplates(req,res,url,create=false){
 const agent=create?await requireAdmin(req):await verifyAgent(req),shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});
 const snap=await shopDoc(shop).collection('connections').doc('meta').get();if(!snap.exists)return reply(res,409,{error:'Connect WhatsApp in channel setup first'});const meta=snap.data(),wabas=meta.wabas||[];if(!wabas.length)return reply(res,409,{error:'No WhatsApp Business Account is connected'});const data=create?await json(req):null,waba=wabas.find(x=>x.id===(data?.wabaId||url.searchParams.get('wabaId')))||wabas[0];if(!waba)return reply(res,400,{error:'Choose a connected WhatsApp Business Account'});const token=decrypt(meta.userTokenEnc),base=`https://graph.facebook.com/${env.META_API_VERSION||'v27.0'}/${waba.id}/message_templates`;
 if(!create){const response=await fetch(`${base}?fields=id,name,status,category,language,components&limit=100`,{headers:{authorization:`Bearer ${token}`}}),result=await response.json();if(!response.ok)return reply(res,502,{error:result.error?.message||'Could not load WhatsApp templates'});return reply(res,200,{wabas,templates:result.data||[]})}
 const name=String(data.name||'').trim().toLowerCase(),language=String(data.language||'en_US'),category=String(data.category||'UTILITY').toUpperCase(),text=String(data.bodyText||'').trim();if(!/^[a-z0-9_]{1,60}$/.test(name)||!/^[a-z]{2}(?:_[A-Z]{2})?$/.test(language)||!['UTILITY','MARKETING','AUTHENTICATION'].includes(category)||!text||text.length>1024)return reply(res,400,{error:'Enter a valid name, language, category, and body (up to 1,024 characters)'});
 const variables=[...text.matchAll(/\{\{(\d+)\}\}/g)].map(match=>Number(match[1]));if(variables.some((n,i)=>n!==i+1))return reply(res,400,{error:'Template variables must be numbered in order, starting at {{1}}'});const component={type:'BODY',text};if(variables.length)component.example={body_text:[variables.map((_,i)=>`Example ${i+1}`)]};const response=await fetch(base,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({name,language,category,components:[component]})}),result=await response.json();if(!response.ok)return reply(res,502,{error:result.error?.message||'Meta rejected the template request'});await shopDoc(shop).collection('whatsapp_template_requests').doc(result.id).set({id:result.id,name,language,category,bodyText:text,status:result.status||'PENDING',wabaId:waba.id,requestedBy:agent.email,requestedAt:new Date()},{merge:true});reply(res,202,{ok:true,id:result.id,status:result.status||'PENDING',name})
}
const WORKSPACE_DATA_KEYS=new Set(['campaigns','automation','preferences','notifications']);
async function workspaceData(req,res,url,write=false){
 const agent=await verifyAgent(req),shop=(url.searchParams.get('shop')||'').toLowerCase();
 if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});
 const collection=shopDoc(shop).collection('workspace_data'),sharedRef=collection.doc('shared'),userRef=collection.doc(agent.uid);
 if(!write){const [sharedSnap,userSnap]=await Promise.all([sharedRef.get(),userRef.get()]),shared=sharedSnap.exists?sharedSnap.data():{},user=userSnap.exists?userSnap.data():{},data={campaigns:shared.campaigns,automation:shared.automation,preferences:user.preferences,notifications:user.notifications};return reply(res,200,Object.fromEntries([...WORKSPACE_DATA_KEYS].filter(key=>data[key]!==undefined).map(key=>[key,data[key]])))}
 const data=await json(req),key=data.key,value=data.value;
 if(!WORKSPACE_DATA_KEYS.has(key)||value===undefined)return reply(res,400,{error:'Unsupported workspace data key'});
 if(!value||typeof value!=='object'||Buffer.byteLength(JSON.stringify(value))>50000)return reply(res,400,{error:'Workspace data must be a JSON object or array under 50 KB'});
 if((key==='campaigns'||key==='automation')&&(!Array.isArray(value)||value.length>200))return reply(res,400,{error:'Draft collections must be arrays with at most 200 items'});
 if((key==='preferences'||key==='notifications')&&(Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype))return reply(res,400,{error:'Preferences must be a JSON object'});
 const ref=key==='campaigns'||key==='automation'?sharedRef:userRef;
 await ref.set({[key]:value,updatedAt:new Date(),updatedBy:agent.email},{merge:true});
 return reply(res,200,{ok:true,key});
}
async function inboxReports(req,res,url){const agent=await verifyAgent(req),shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});const days=Math.max(1,Math.min(90,Number(url.searchParams.get('days'))||30)),since=Date.now()-days*86400000,snap=await shopDoc(shop).collection('conversations').orderBy('lastMessageAt','desc').limit(100).get(),items=snap.docs.map(d=>({id:d.id,...d.data()})),byChannel={},firstResponses=[];let totalMessages=0;for(const c of items){const channel=c.provider||c.channel||'other';byChannel[channel]=(byChannel[channel]||0)+1;const messages=await shopDoc(shop).collection('conversations').doc(c.id).collection('messages').orderBy('createdAt','desc').limit(50).get();const rows=messages.docs.map(d=>d.data()).reverse();totalMessages+=rows.filter(m=>m.createdAt?.toMillis?.()>=since).length;let inbound=null;for(const m of rows){const time=m.createdAt?.toMillis?.()||0;if(time<since)continue;if(m.direction==='in')inbound=time;if(m.direction==='out'&&inbound){firstResponses.push((time-inbound)/60000);inbound=null}}}return reply(res,200,{days,conversationCount:items.length,open:items.filter(c=>c.status!=='resolved').length,resolved:items.filter(c=>c.status==='resolved').length,unread:items.reduce((n,c)=>n+(Number(c.unreadCount)||0),0),messages:totalMessages,averageFirstResponseMinutes:firstResponses.length?Math.round(firstResponses.reduce((a,b)=>a+b,0)/firstResponses.length):null,byChannel});}
async function authLogin(req,res){
 if(!firebaseWebApiKey)return reply(res,503,{error:'Agent sign-in is not configured'});
 const {email,password}=await json(req);if(typeof email!=='string'||typeof password!=='string'||password.length<1)return reply(res,400,{error:'Enter your email and password'});
 const response=await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebaseWebApiKey}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});const data=await response.json();if(!response.ok)return reply(res,401,{error:data.error?.message==='INVALID_LOGIN_CREDENTIALS'?'Email or password is incorrect':'Could not sign in. Check the Firebase Auth setup.'});if(String(email).trim().toLowerCase()===FIRST_ADMIN_EMAIL&&!data.emailVerified)return reply(res,403,{error:'Verify your Sherif email address using the Firebase verification email, then sign in again.'});
 return reply(res,200,{idToken:data.idToken,refreshToken:data.refreshToken,expiresIn:Number(data.expiresIn),email:data.email});
}
async function firstAdminAvailable(){
 if(!db||!firebaseWebApiKey||adminEmails().size)return false;
 const [access,pending]=await Promise.all([db.collection('settings').doc('access').get(),db.collection('settings').doc('first_admin_pending').get()]);
 return !(access.exists&&(access.data().adminEmails||[]).length)&&!pending.exists;
}
async function createFirstAdmin(req,res){
 if(!await firstAdminAvailable())return reply(res,409,{error:'First administrator setup is already claimed or in progress'});
 const data=await json(req),email=String(data.email||'').trim().toLowerCase(),password=String(data.password||''),shop=String(data.shop||'').trim().toLowerCase();
 if(email!==FIRST_ADMIN_EMAIL)return reply(res,400,{error:`The first administrator email must be ${FIRST_ADMIN_EMAIL}`});
 if(password.length<6||password.length>128)return reply(res,400,{error:'Choose a password between 6 and 128 characters'});
 if(!validShop(shop))return reply(res,400,{error:'Enter a valid Shopify store domain ending in .myshopify.com'});
 const attemptId=randomBytes(16).toString('hex'),pendingRef=db.collection('settings').doc('first_admin_pending'),accessRef=db.collection('settings').doc('access');
 const reserved=await db.runTransaction(async tx=>{const [pending,access]=await Promise.all([tx.get(pendingRef),tx.get(accessRef)]);if(pending.exists||adminEmails().size||(access.exists&&(access.data().adminEmails||[]).length))return false;tx.create(pendingRef,{attemptId,email,shop,status:'provisioning',createdAt:new Date()});return true});
 if(!reserved)return reply(res,409,{error:'First administrator setup is already claimed or in progress'});
 let createdUid='';try{
  const response=await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${firebaseWebApiKey}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})}),created=await response.json();
  if(!response.ok)throw Object.assign(new Error(created.error?.message==='EMAIL_EXISTS'?'An account with this email already exists. Sign in after verifying it, or contact the workspace administrator.':'Could not create the Firebase account. Check Firebase Authentication settings.'),{status:created.error?.message==='EMAIL_EXISTS'?409:502});
  createdUid=created.localId;
  await db.runTransaction(async tx=>{const snap=await tx.get(pendingRef);if(!snap.exists||snap.data().attemptId!==attemptId)throw new Error('First administrator setup reservation expired');tx.set(pendingRef,{attemptId,uid:createdUid,email,shop,status:'verification_pending',createdAt:new Date()})});
  const verify=await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${firebaseWebApiKey}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestType:'VERIFY_EMAIL',idToken:created.idToken})});
  if(!verify.ok)throw Object.assign(new Error('The account was created, but Firebase could not send the verification email. Use Firebase Authentication to resend it.'),{status:502});
  await pendingRef.set({attemptId,uid:createdUid,email,shop,status:'verification_sent',createdAt:new Date()});
  return reply(res,202,{ok:true,verificationSent:true,message:`Verification email sent to ${email}. Verify the address, then sign in here to finish administrator setup.`});
 }catch(error){
  if(!createdUid)await db.runTransaction(async tx=>{const snap=await tx.get(pendingRef);if(snap.exists&&snap.data().attemptId===attemptId)tx.delete(pendingRef)}).catch(()=>{});
  return reply(res,error.status||502,{error:error.message||'Could not create the first administrator'});
 }
}
async function authSession(req,res){const user=await verifyAgent(req);reply(res,200,{user:{uid:user.uid,email:user.email,role:user.role},shops:user.shops})}
async function authRefresh(req,res){if(!firebaseWebApiKey)return reply(res,503,{error:'Agent sign-in is not configured'});const {refreshToken}=await json(req);if(typeof refreshToken!=='string'||!refreshToken)return reply(res,400,{error:'Refresh token is required'});const response=await fetch(`https://securetoken.googleapis.com/v1/token?key=${firebaseWebApiKey}`,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:refreshToken})});const data=await response.json();if(!response.ok)return reply(res,401,{error:'Your session expired. Sign in again.'});reply(res,200,{idToken:data.id_token,refreshToken:data.refresh_token,expiresIn:Number(data.expires_in)})}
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
async function updateConversation(req,res,url,convId){const agent=await verifyAgent(req),access=await getWorkspaceAccess(),shop=(url.searchParams.get('shop')||'').toLowerCase();if(!agent.shops.includes(shop))return reply(res,403,{error:'This store is not enabled for your workspace'});const data=await json(req),patch={updatedAt:new Date()};if(typeof data.status==='string'&&['open','resolved'].includes(data.status))patch.status=data.status;if(typeof data.assignee==='string'&&(data.assignee===''||access.agentEmails.has(data.assignee.toLowerCase())||access.adminEmails.has(data.assignee.toLowerCase())))patch.assignee=data.assignee||null;if(Number.isInteger(data.unreadCount)&&data.unreadCount>=0)patch.unreadCount=data.unreadCount;if(!patch.status&&patch.assignee===undefined&&patch.unreadCount===undefined)return reply(res,400,{error:'No supported conversation changes were provided'});const ref=shopDoc(shop).collection('conversations').doc(convId);await ref.set(patch,{merge:true});reply(res,200,{ok:true,...patch})}
function stableDocId(value){return createHmac('sha256',env.SHOPIFY_API_SECRET||key?.toString('base64')||env.FIREBASE_PROJECT_ID||'relay').update(value).digest('hex')}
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

async function route(req,res){const url=new URL(req.url,env.APP_URL||`http://localhost:${port}`);if(req.method==='GET'&&url.pathname==='/health')return reply(res,200,{ok:true,service:'relay'});if(req.method==='GET'&&url.pathname==='/auth/install')return shopifyInstall(req,url,res);if(req.method==='GET'&&url.pathname==='/auth/callback')return shopifyCallback(url,res);if(req.method==='GET'&&url.pathname==='/auth/meta')return metaConnect(req,url,res);if(req.method==='GET'&&url.pathname==='/auth/meta/callback')return metaCallback(req,url,res);if(req.method==='GET'&&url.pathname==='/webhooks/meta')return metaWebhook(req,res,url,Buffer.alloc(0));if(req.method==='POST'&&url.pathname==='/webhooks/meta')return metaWebhook(req,res,url,await body(req));if(req.method==='POST'&&url.pathname.startsWith('/webhooks/shopify/'))return shopifyWebhook(req,res,await body(req));if(req.method==='GET'&&url.pathname==='/api/auth/bootstrap')return reply(res,200,{configured:Boolean(db&&firebaseWebApiKey),available:await firstAdminAvailable(),pending:db?((await db.collection('settings').doc('first_admin_pending').get()).exists):false,email:FIRST_ADMIN_EMAIL});if(req.method==='POST'&&url.pathname==='/api/auth/bootstrap')return createFirstAdmin(req,res);if(req.method==='GET'&&url.pathname==='/api/auth/config')return reply(res,200,{enabled:Boolean(db&&firebaseWebApiKey),projectId:firebaseProjectId});if(req.method==='POST'&&url.pathname==='/api/auth/login')return authLogin(req,res);if(req.method==='GET'&&url.pathname==='/api/auth/session')return authSession(req,res);if(req.method==='POST'&&url.pathname==='/api/auth/refresh')return authRefresh(req,res);if(req.method==='POST'&&url.pathname==='/api/shopify/sync')return syncShopify(req,res,url);if(req.method==='POST'&&url.pathname==='/api/email/send')return sendComposedEmail(req,res,url);if(req.method==='POST'&&url.pathname==='/api/whatsapp/send')return sendWhatsAppTemplate(req,res,url);if(req.method==='GET'&&url.pathname==='/api/whatsapp/templates')return whatsappTemplates(req,res,url);if(req.method==='POST'&&url.pathname==='/api/whatsapp/templates')return whatsappTemplates(req,res,url,true);if(req.method==='GET'&&url.pathname==='/api/conversations')return inboxList(req,res,url);if(req.method==='GET'&&url.pathname==='/api/reports')return inboxReports(req,res,url);if((req.method==='GET'||req.method==='PUT')&&url.pathname==='/api/workspace/data')return workspaceData(req,res,url,req.method==='PUT');if(req.method==='GET'&&/^\/api\/conversations\/[^/]+\/messages$/.test(url.pathname))return conversationMessages(req,res,url,decodeURIComponent(url.pathname.split('/')[3]));if(req.method==='POST'&&/^\/api\/conversations\/[^/]+\/messages$/.test(url.pathname))return sendInboxMessage(req,res,url,decodeURIComponent(url.pathname.split('/')[3]));if(req.method==='PATCH'&&/^\/api\/conversations\/[^/]+$/.test(url.pathname))return updateConversation(req,res,url,decodeURIComponent(url.pathname.split('/')[3]));if(req.method==='POST'&&url.pathname==='/api/ai/draft'){await verifyAgent(req);const data=await json(req);if(!data.message)return reply(res,400,{error:'message is required'});try{return reply(res,200,{draft:await draftReply(data)})}catch(e){console.error('Vertex draft failed',e.message);return reply(res,503,{error:'AI draft is unavailable. Check Vertex AI project and credentials.'})}}if(req.method==='POST'&&url.pathname==='/api/send')return reply(res,503,{error:'Message sending is disabled until workspace sign-in and access checks are implemented.'});if(req.method==='GET'&&url.pathname==='/api/status')return reply(res,200,await setupStatus());if(req.method==='POST'&&url.pathname==='/api/setup/meta')return saveMetaCredentials(req,res);if(req.method==='POST'&&url.pathname==='/api/setup/shopify')return saveShopifyCredentials(req,res);if(req.method==='POST'&&url.pathname==='/api/setup/email')return saveEmailSettings(req,res);if(req.method==='GET'){const file=url.pathname==='/'?'index.html':normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');if(file.includes('..'))return reply(res,400,{error:'Invalid path'});try{const buf=await readFile(join(root,file));const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'};res.writeHead(200,{'content-type':`${types[extname(file)]||'application/octet-stream'}; charset=utf-8`});return res.end(buf)}catch{return reply(res,404,{error:'Not found'})}}reply(res,404,{error:'Not found'})}

export default async function handler(req,res){
 try { await route(req,res); }
 catch(err) { console.error(err); if(!res.headersSent) reply(res,err.status||500,{error:err.status?err.message:'Internal server error'}); else res.end(); }
}
