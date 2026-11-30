import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHmac, timingSafeEqual, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { extname, join, normalize } from 'node:path';
import pg from 'pg';

const { Pool } = pg;
const { VertexAI } = await import('@google-cloud/vertexai');
const env = process.env;
const pool = new Pool({ connectionString: env.DATABASE_URL, ssl: env.PGSSL === 'disable' ? false : { rejectUnauthorized: false }, connectionTimeoutMillis: 3000 });
const port = Number(env.PORT || 3000);
const root = new URL('.', import.meta.url).pathname;
const scopes = (env.SHOPIFY_SCOPES || 'read_customers,read_orders,read_products').split(',').map(x=>x.trim()).filter(Boolean);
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
function validMeta(raw,signature){if(!env.META_APP_SECRET||!signature?.startsWith('sha256='))return false;return safeEq(createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex'),signature.slice(7))}

async function shopifyInstall(url,res){const shop=url.searchParams.get('shop');if(!validShop(shop))return reply(res,400,{error:'Provide a valid *.myshopify.com shop domain'});if(!env.SHOPIFY_API_KEY||!env.SHOPIFY_API_SECRET||!key||key.length!==32)return reply(res,503,{error:'Configure Shopify credentials and a valid encryption key first'});if(!env.DATABASE_URL)return reply(res,503,{error:'Configure the database before connecting Shopify'});if(!env.APP_URL)return reply(res,503,{error:'Configure APP_URL before connecting Shopify'});const state=randomBytes(24).toString('hex');await pool.query('DELETE FROM install_states WHERE expires_at < now()');await pool.query('INSERT INTO install_states(state,shop,expires_at) VALUES($1,$2,now()+interval \'10 minutes\')',[state,shop]);const redirect=`https://${shop}/admin/oauth/authorize?client_id=${encodeURIComponent(env.SHOPIFY_API_KEY)}&scope=${encodeURIComponent(scopes.join(','))}&redirect_uri=${encodeURIComponent(env.APP_URL+'/auth/callback')}&state=${state}`;res.writeHead(302,{location:redirect,'cache-control':'no-store'});res.end()}
async function shopifyCallback(url,res){const p=url.searchParams,shop=p.get('shop'),state=p.get('state'),code=p.get('code');if(!validShop(shop)||!code||!validShopifyHmac(p))return reply(res,401,{error:'Invalid Shopify callback signature'});const q=await pool.query('DELETE FROM install_states WHERE state=$1 AND shop=$2 AND expires_at>now() RETURNING state',[state,shop]);if(!q.rowCount)return reply(res,401,{error:'Invalid or expired install state'});const tokenRes=await fetch(`https://${shop}/admin/oauth/access_token`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_id:env.SHOPIFY_API_KEY,client_secret:env.SHOPIFY_API_SECRET,code})});if(!tokenRes.ok)return reply(res,502,{error:'Shopify token exchange failed'});const token=await tokenRes.json();await pool.query(`INSERT INTO shops(domain,access_token_enc,scopes,uninstalled_at) VALUES($1,$2,$3,NULL) ON CONFLICT(domain) DO UPDATE SET access_token_enc=EXCLUDED.access_token_enc,scopes=EXCLUDED.scopes,installed_at=now(),uninstalled_at=NULL`,[shop,encrypt(token.access_token),(token.scope||'').split(',').filter(Boolean)]);res.writeHead(302,{location:'/'});res.end()}
async function shopifyWebhook(req,res,raw){if(!validShopifyWebhook(raw,req.headers['x-shopify-hmac-sha256']))return reply(res,401,{error:'Invalid webhook signature'});const topic=req.headers['x-shopify-topic']||'',shop=req.headers['x-shopify-shop-domain']||'',id=req.headers['x-shopify-webhook-id']||randomBytes(12).toString('hex');const ins=await pool.query('INSERT INTO webhook_events(provider,event_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING event_id',['shopify:'+shop,id]);if(!ins.rowCount)return reply(res,200,{ok:true,duplicate:true});if(topic==='app/uninstalled')await pool.query('UPDATE shops SET uninstalled_at=now(),access_token_enc=\'\' WHERE domain=$1',[shop]);if(topic==='customers/redact'&&env.CUSTOMER_REDACTION_HANDLER_URL){/* Connect the approved erasure workflow before public distribution. */}reply(res,200,{ok:true})}
async function metaWebhook(req,res,url,raw){if(req.method==='GET'){const mode=url.searchParams.get('hub.mode'),token=url.searchParams.get('hub.verify_token'),challenge=url.searchParams.get('hub.challenge');if(mode==='subscribe'&&env.META_VERIFY_TOKEN&&safeEq(token,env.META_VERIFY_TOKEN)){res.writeHead(200,{'content-type':'text/plain'});return res.end(challenge||'')}return reply(res,403,{error:'Webhook verification failed'})}if(!validMeta(raw,req.headers['x-hub-signature-256']))return reply(res,401,{error:'Invalid Meta webhook signature'});const event=JSON.parse(raw.toString()||'{}');console.log('Meta webhook accepted',JSON.stringify({object:event.object,entries:event.entry?.length||0}));reply(res,200,{ok:true})}

async function setupStatus(){
 const database={configured:Boolean(env.DATABASE_URL),connected:false,schemaReady:false};
 let shopifyConnected=false;
 if(database.configured){
  try{await pool.query('SELECT 1');database.connected=true}catch{}
  if(database.connected){try{const result=await pool.query('SELECT EXISTS (SELECT 1 FROM shops WHERE uninstalled_at IS NULL) AS connected');database.schemaReady=true;shopifyConnected=Boolean(result.rows[0]?.connected)}catch{}}
 }
 const encryptionKeyReady=Boolean(key&&key.length===32);
 const shopifyConfigured=Boolean(env.SHOPIFY_API_KEY&&env.SHOPIFY_API_SECRET&&encryptionKeyReady);
 const metaConfigured=Boolean(env.META_APP_SECRET&&env.META_VERIFY_TOKEN);
 return {
  database,
  shopify:{configured:shopifyConfigured,connected:shopifyConnected,ready:shopifyConfigured&&database.connected&&database.schemaReady&&Boolean(env.APP_URL),appUrlConfigured:Boolean(env.APP_URL)},
  meta:{configured:metaConfigured},
  whatsapp:{configured:metaConfigured&&Boolean(env.META_ACCESS_TOKEN&&env.WHATSAPP_PHONE_NUMBER_ID)},
  instagram:{configured:false},
  email:{available:false},
  storefront:{available:false},
  vertex:{configured:Boolean(env.GOOGLE_CLOUD_PROJECT)},
  capabilities:{inboundMessagesPersisted:false}
 }
}

const channels={
 async whatsapp({to,text}){if(!env.META_ACCESS_TOKEN||!env.WHATSAPP_PHONE_NUMBER_ID)throw new Error('WhatsApp channel is not connected');return fetch(`https://graph.facebook.com/${env.META_API_VERSION||'v27.0'}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,{method:'POST',headers:{authorization:`Bearer ${env.META_ACCESS_TOKEN}`,'content-type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',to,type:'text',text:{body:text}})}).then(async r=>{const data=await r.json();if(!r.ok)throw new Error(data.error?.message||'WhatsApp send failed');return data})},
 async messenger({recipientId,text,pageId,accessToken}){if(!accessToken||!pageId)throw new Error('Messenger page is not connected');return fetch(`https://graph.facebook.com/${env.META_API_VERSION||'v27.0'}/${pageId}/messages`,{method:'POST',headers:{authorization:`Bearer ${accessToken}`,'content-type':'application/json'},body:JSON.stringify({recipient:{id:recipientId},messaging_type:'RESPONSE',message:{text}})}).then(async r=>{const data=await r.json();if(!r.ok)throw new Error(data.error?.message||'Messenger send failed');return data})},
 async instagram({recipientId,text,pageId,accessToken}){return channels.messenger({recipientId,text,pageId,accessToken})},
 async email(){throw new Error('Email provider adapter is not configured')},
 async storefront(){throw new Error('Storefront chat transport is not configured')}
};

async function draftReply({message,channel,customer,orders=[]}){
 if(!env.GOOGLE_CLOUD_PROJECT)throw new Error('Vertex AI is not configured');
 const vertex=new VertexAI({project:env.GOOGLE_CLOUD_PROJECT,location:env.GOOGLE_CLOUD_LOCATION||'us-central1'});
 const model=vertex.getGenerativeModel({model:env.VERTEX_MODEL||'gemini-2.5-flash',systemInstruction:{role:'system',parts:[{text:'You draft concise, warm customer support replies for an ecommerce store. Use only supplied facts. Do not claim an order was changed, refunded, or shipped. If information is missing, ask a useful follow-up. Return only the draft reply.'}]}});
 const context=`Channel: ${channel||'unknown'}\nCustomer: ${customer||'unknown'}\nOrder context: ${JSON.stringify(orders).slice(0,3000)}\nCustomer message: ${message}`;
 const result=await model.generateContent({contents:[{role:'user',parts:[{text:context}]}],generationConfig:{temperature:0.3,maxOutputTokens:220}});
 return result.response.candidates?.[0]?.content?.parts?.map(x=>x.text||'').join('').trim()||'';
}

async function route(req,res){const url=new URL(req.url,env.APP_URL||`http://localhost:${port}`);if(req.method==='GET'&&url.pathname==='/health')return reply(res,200,{ok:true,service:'relay'});if(req.method==='GET'&&url.pathname==='/auth/install')return shopifyInstall(url,res);if(req.method==='GET'&&url.pathname==='/auth/callback')return shopifyCallback(url,res);if(req.method==='GET'&&url.pathname==='/webhooks/meta')return metaWebhook(req,res,url,Buffer.alloc(0));if(req.method==='POST'&&url.pathname==='/webhooks/meta')return metaWebhook(req,res,url,await body(req));if(req.method==='POST'&&url.pathname.startsWith('/webhooks/shopify/'))return shopifyWebhook(req,res,await body(req));if(req.method==='POST'&&url.pathname==='/api/ai/draft'){const data=await json(req);if(!data.message)return reply(res,400,{error:'message is required'});try{return reply(res,200,{draft:await draftReply(data)})}catch(e){console.error('Vertex draft failed',e.message);return reply(res,503,{error:'AI draft is unavailable. Check Vertex AI project and credentials.'})}}if(req.method==='POST'&&url.pathname==='/api/send'){const data=await json(req);if(!['whatsapp','messenger','instagram','email','storefront'].includes(data.channel)||!data.text)return reply(res,400,{error:'channel and text are required'});try{return reply(res,200,{ok:true,result:await channels[data.channel](data)})}catch(e){return reply(res,502,{error:e.message})}}if(req.method==='GET'&&url.pathname==='/api/status')return reply(res,200,await setupStatus());if(req.method==='GET'){const file=url.pathname==='/'?'index.html':normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');if(file.includes('..'))return reply(res,400,{error:'Invalid path'});try{const buf=await readFile(join(root,file));const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'};res.writeHead(200,{'content-type':`${types[extname(file)]||'application/octet-stream'}; charset=utf-8`});return res.end(buf)}catch{return reply(res,404,{error:'Not found'})}}reply(res,404,{error:'Not found'})}

export default async function handler(req,res){
 try { await route(req,res); }
 catch(err) { console.error(err); if(!res.headersSent) reply(res,500,{error:'Internal server error'}); else res.end(); }
}
