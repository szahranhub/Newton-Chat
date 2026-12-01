const envSettingsUrl='https://vercel.com/newton-f1fe/newton-chat/settings/environment-variables';
const statusLabels={ready:'Ready to connect',connected:'Connected',missing:'Needs setup',available:'Available',unavailable:'Not available yet',error:'Check configuration'};
function setStatus(name,state,label){const badge=document.querySelector(`[data-status="${name}"]`);if(!badge)return;badge.textContent=label||statusLabels[state]||state;badge.dataset.state=state}
function enabledCount(status){return [status.shopify?.connected,status.meta?.connected,status.whatsapp?.connected].filter(Boolean).length}
async function loadSetup(){
 try{
  const response=await fetch('/api/status',{headers:{accept:'application/json'}});
  if(!response.ok)throw new Error('The setup status could not be loaded.');
  const status=await response.json();
  const dbReady=Boolean(status.database?.connected&&status.database?.schemaReady);
  const shopConfigured=Boolean(status.shopify?.configured);
  const shopConnected=Boolean(status.shopify?.connected);
  const shopReady=Boolean(status.shopify?.ready);
  setStatus('database',dbReady?'connected':status.database?.configured?'error':'missing',dbReady?'Connected':!status.database?.configured?'Needs setup':'Unreachable');
  setStatus('shopify',shopConnected?'connected':shopReady?'ready':'missing',shopConnected?'Connected':shopReady?'Ready to connect':shopConfigured?(!dbReady?'Needs database':!status.shopify?.appUrlConfigured?'Set APP_URL':'Needs setup'):'Needs setup');
  setStatus('meta',status.meta?.connected?'connected':status.meta?.configured?'ready':'missing',status.meta?.connected?'Meta account connected':status.meta?.configured?'Ready to connect':'Needs setup');
  setStatus('whatsapp',status.whatsapp?.connected?'connected':status.whatsapp?.configured?'ready':'missing',status.whatsapp?.connected?'Number discovered':status.whatsapp?.configured?'Ready to connect':'Needs setup');
  setStatus('email',status.email?.settingsConfigured?'connected':'missing',status.email?.settingsConfigured?'Settings saved':'Setup email');
  if(document.activeElement?.form?.id!=='emailSettingsForm'){document.querySelector('#emailFrom').value=status.email?.fromEmail||'';document.querySelector('#emailFromName').value=status.email?.fromName||'';document.querySelector('#emailReplyTo').value=status.email?.replyTo||'';}
  const metaConnect=document.querySelector('#metaConnect');
  metaConnect.disabled=!status.meta?.configured;
  if(status.meta?.connected)metaConnect.textContent='Reconnect Meta';
  const query=new URLSearchParams(location.search);
  if(query.get('connected')==='meta')document.querySelector('#metaHelp').textContent='Meta authorization completed. Discovered assets are saved encrypted in Firestore.';
  setStatus('vertex',status.vertex?.configured?'available':'missing',status.vertex?.configured?'Configured':'Optional');
  const connect=document.querySelector('#shopifyConnect');
  connect.disabled=!shopReady||shopConnected;
  if(shopConnected){connect.textContent='Store connected'}
  const sync=document.querySelector('#shopifySync');if(sync)sync.hidden=!shopConnected;
  else if(!shopReady){connect.textContent='Finish setup first'}
  const help=document.querySelector('#shopifyHelp');
  if(shopConnected)help.textContent='A Shopify store is connected to this workspace.';
  else if(shopConfigured&&status.database?.configured&&!status.database?.connected)help.textContent='Firebase is configured but unreachable. Check the project ID and service account credentials.';
  else if(shopConfigured&&status.database?.connected&&!status.database?.schemaReady)help.textContent='Firebase is reachable; finish the Shopify app and store configuration.';
  else if(shopConfigured&&dbReady&&!status.shopify?.appUrlConfigured)help.textContent='Set APP_URL to https://newton-chat.vercel.app in Vercel before connecting a store.';
  else if(shopReady)help.textContent='Enter the myshopify.com domain to start Shopify authorization.';
  else help.innerHTML=`Add Shopify credentials, a reachable database, and a valid encryption key in <a href="${envSettingsUrl}" target="_blank" rel="noopener">Vercel settings</a>.`;
  const title=document.querySelector('#readinessTitle');
  const text=document.querySelector('#readinessText');
  const count=enabledCount(status);
  document.querySelector('#channelCount').textContent=`${count} of 3 configured`;
  if(count===3){title.textContent='Channel connections found';text.textContent='Shopify, Meta Pages, and WhatsApp assets are linked. Configure webhooks before using inbound messaging.'}
  else{title.textContent=`${count} of 3 channel connections found`;text.textContent='Connect a Shopify store, then authorize Meta to discover its messaging accounts.'}
 }catch(error){
  document.querySelector('#readinessTitle').textContent='Could not read setup status';
  document.querySelector('#readinessText').textContent=error.message;
  document.querySelectorAll('[data-status]').forEach(b=>{b.textContent='Status unavailable';b.dataset.state='error'});
 }
}
document.querySelector('#shopifyForm').addEventListener('submit',event=>{
 event.preventDefault();
 const value=document.querySelector('#shopDomain').value.trim().toLowerCase().replace(/^https?:\/\//,'').replace(/\/$/,'');
 const domain=value.includes('.')?value:`${value}.myshopify.com`;
 if(!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)){document.querySelector('#shopifyHelp').textContent='Enter a valid store domain such as your-store.myshopify.com.';return}
 location.assign(`/auth/install?shop=${encodeURIComponent(domain)}`);
});
loadSetup();
document.querySelector('#metaForm').addEventListener('submit',event=>{
 event.preventDefault();
 const value=document.querySelector('#metaShopDomain').value.trim().toLowerCase().replace(/^https?:\/\//,'').replace(/\/$/,'');
 const domain=value.includes('.')?value:`${value}.myshopify.com`;
 if(!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)){document.querySelector('#metaHelp').textContent='Enter a valid store domain such as your-store.myshopify.com.';return}
 location.assign(`/auth/meta?shop=${encodeURIComponent(domain)}`);
});
document.querySelector('#emailSettingsForm').addEventListener('submit',async event=>{
 event.preventDefault();
 const help=document.querySelector('#emailSettingsHelp'),token=sessionStorage.getItem('relay_id_token');
 if(!token){help.textContent='Sign in to Newton Chat as a workspace administrator, then return here to save email settings.';return}
 help.textContent='Saving encrypted email settings…';
 try{
  const response=await fetch('/api/setup/email',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({fromEmail:document.querySelector('#emailFrom').value.trim(),fromName:document.querySelector('#emailFromName').value.trim(),replyTo:document.querySelector('#emailReplyTo').value.trim(),apiKey:document.querySelector('#emailApiKey').value.trim()})});
  const result=await response.json();if(!response.ok)throw new Error(result.error||'Could not save email settings.');
  document.querySelector('#emailApiKey').value='';help.textContent='Email settings saved encrypted. Incoming mail and inbox replies are not enabled yet.';loadSetup();
 }catch(error){help.textContent=error.message}
});

document.querySelector('#metaCredentialsForm').addEventListener('submit',async event=>{
 event.preventDefault();
 const help=document.querySelector('#metaCredentialsHelp');
 help.textContent='Saving encrypted credentials…';
 try{
  const response=await fetch('/api/setup/meta',{method:'POST',headers:{'content-type':'application/json','x-setup-token':document.querySelector('#setupToken').value},body:JSON.stringify({appId:document.querySelector('#metaAppId').value.trim(),appSecret:document.querySelector('#metaAppSecret').value})});
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'Could not save Meta credentials.');
  document.querySelector('#metaAppSecret').value='';document.querySelector('#setupToken').value='';
  help.textContent='Meta credentials saved encrypted. You can now connect a store account.';
  loadSetup();
 }catch(error){help.textContent=error.message}
});

const connectionGuides={
 shopify:{title:'Connect Shopify',intro:'Link your store, then import customers and recent orders into Firestore.',steps:[`In <a href="https://admin.shopify.com" target="_blank" rel="noopener">Shopify Admin</a>, open Settings → Apps and sales channels → Develop apps. Create or open a custom app and configure Admin API scopes: read_customers, read_orders, and read_products.`,`Install the app and copy its API key and API secret. Add SHOPIFY_API_KEY and SHOPIFY_API_SECRET to the <a href="https://vercel.com/newton-f1fe/newton-chat/settings/environment-variables" target="_blank" rel="noopener">Vercel project environment variables</a>.`,`In the Shopify app URL settings, add this callback: https://newton-chat.vercel.app/auth/callback. In <a href="https://vercel.com/newton-f1fe/newton-chat/settings/environment-variables" target="_blank" rel="noopener">Vercel</a>, set APP_URL=https://newton-chat.vercel.app.`,`Set TOKEN_ENCRYPTION_KEY to a base64-encoded 32-byte key, plus FIREBASE_PROJECT_ID and FIREBASE_SERVICE_ACCOUNT_JSON. Redeploy after changing environment variables.`,`Enter your store’s *.myshopify.com domain here and choose Connect store. Review Shopify’s requested scopes and approve the installation.`,`After it shows Connected, sign in to Newton Chat as a workspace administrator, enter the same store domain, and select Sync customers and orders. Each sync imports up to 500 customers and 500 recent orders.`],note:'Customer and order sync writes to Firestore under shops/{shop}/customers and shops/{shop}/orders. It does not send messages.'},
 whatsapp:{title:'Connect WhatsApp',intro:'WhatsApp is discovered through Meta authorization. You need a Meta app, a WhatsApp Business Account, and an eligible phone number.',steps:[`Create or open your business app at <a href="https://developers.facebook.com/apps/" target="_blank" rel="noopener">Meta for Developers</a> and add the WhatsApp product. Finish the WhatsApp Business Account setup and make sure the business and phone number are eligible for Cloud API.`,`Configure the Meta app credentials in the Instagram & Messenger card on this page. You will need the Meta App ID, App Secret, and SETUP_ADMIN_TOKEN from the Vercel environment settings.`,`Add https://newton-chat.vercel.app/auth/meta/callback as the Meta OAuth redirect URI. Set APP_URL and the Meta app credentials in Vercel, then redeploy.`,`Enter your connected *.myshopify.com domain in the Meta card and choose Connect Meta. Sign in to Meta and approve access to the WhatsApp Business Account.`,`In Meta Webhooks, subscribe the app to WhatsApp messages and point the callback to https://newton-chat.vercel.app/webhooks/meta. Use the verification token configured for the app and verify the callback.`,`Confirm the WhatsApp card says Number discovered. Send a test message to the connected number and check the Inbox.`],note:'Meta controls business verification, app review, permissions, and template approval. Outbound WhatsApp messages use approved templates when required.'},
 meta:{title:'Connect Instagram and Messenger',intro:'Authorize a Meta app to discover Facebook Pages and their linked professional Instagram accounts.',steps:[`At <a href="https://developers.facebook.com/apps/" target="_blank" rel="noopener">Meta for Developers</a>, create or open a business app. Add Facebook Login and the products needed for Messenger and Instagram messaging.`,`In the app’s Basic settings, copy App ID and App Secret. Add them as META_APP_ID and META_APP_SECRET in Vercel. Set SETUP_ADMIN_TOKEN to a long private value and set APP_URL=https://newton-chat.vercel.app.`,`Add this OAuth callback URL to the Meta app: https://newton-chat.vercel.app/auth/meta/callback. Redeploy after updating Vercel variables.`,`Enter the App ID, App Secret, and setup admin token in this card and select Save Meta credentials. The app secret is encrypted before it is stored.`,`Enter the store domain and select Connect Meta. Sign in as a person who can manage the Facebook Page and approve the requested permissions.`,`Subscribe the Meta app to Page feed, Instagram comments, and WhatsApp messages at https://newton-chat.vercel.app/webhooks/meta. Confirm webhook verification and send a test DM or comment.`],note:'Instagram messaging requires a professional account linked to a Facebook Page. Meta app review may be required before customers outside app roles can use the integration.'},
 agents:{title:'Set up workspace sign-in',intro:'Firebase Authentication handles sign-in. The email allowlists decide which accounts can access the workspace and which can administer it.',steps:[`Open <a href="https://console.firebase.google.com/" target="_blank" rel="noopener">Firebase Console</a> → Authentication → Sign-in method and enable Email/Password.`,`Create an account for each agent in Firebase Authentication, or invite them through your established account process.`,`Copy the Firebase Web API key from Project settings → General. Add it to Vercel as FIREBASE_WEB_API_KEY.`,`Set RELAY_AGENT_EMAILS to the comma-separated agent email addresses and RELAY_ADMIN_EMAILS to administrator email addresses. Admin emails must also be in the agent list.`,`Set RELAY_ALLOWED_SHOPS to comma-separated Shopify domains, without https://. These values restrict which stores each signed-in agent can access.`,`Redeploy Vercel. Open the sign-in page and log in with an allowlisted Firebase account.`],note:'Adding a user here does not change Firebase Authentication or the server allowlist. Manage real access in Firebase and Vercel.'},
 database:{title:'Connect Firestore',intro:'Newton Chat uses the Firebase Admin SDK on the server. Browser access to Firestore is denied by the included security rules.',steps:[`Open <a href="https://console.firebase.google.com/" target="_blank" rel="noopener">Firebase Console</a> and create or choose the project that will hold Newton Chat data.`,`Create a Firestore database in Native mode. The current setup expects the nam5 multi-region.`,`In Project settings → Service accounts, create a private service account key. Keep the downloaded JSON private.`,`In <a href="https://vercel.com/newton-f1fe/newton-chat/settings/environment-variables" target="_blank" rel="noopener">Vercel</a>, set FIREBASE_PROJECT_ID to the project ID and FIREBASE_SERVICE_ACCOUNT_JSON to the full service-account JSON. Do not put either credential in browser code.`,`Deploy the app. The server writes a schema-version marker and creates collections as records are saved. Check this card again; it should show Connected.`,`Enable Firebase Authentication and configure the agent allowlists in the Agent sign-in guide.`],note:'Do not paste service-account JSON into chat or the setup page. Keep Firestore API access server-side.'},
 vertex:{title:'Set up AI reply drafts',intro:'AI drafts are optional. Agents review every suggestion before sending.',steps:[`In Google Cloud Console, choose the project you will use for Vertex AI and enable the Vertex AI API.`,`Set GOOGLE_CLOUD_PROJECT in <a href="https://vercel.com/newton-f1fe/newton-chat/settings/environment-variables" target="_blank" rel="noopener">Vercel</a> to that project ID.`,`Give the Vercel server runtime a Google Cloud identity with permission to use Vertex AI, or configure supported application-default credentials for the deployment.`,`Confirm the project and credentials can access the configured Gemini model in the server region.`,`Redeploy and check that this card shows Configured. In a signed-in inbox conversation, select the sparkle button to draft a reply.`],note:'The draft endpoint does not send the suggested message. The agent must review and send it.'},
 email:{title:'Set up email delivery',intro:'Add a verified sender and Resend API key. Settings are saved encrypted in Firestore.',steps:[`Create or open your account at <a href="https://resend.com/domains" target="_blank" rel="noopener">Resend</a> and verify the domain you want to send from.`,`Create an API key with permission to send email. Copy it once; the app will encrypt it when you save.`,`Sign in to Newton Chat with an administrator account and open Settings → Channel setup.`,`Enter a sender email on the verified domain, optionally set a sender name and reply-to address, paste the Resend API key, and choose Save email settings.`,`The API key is not shown after saving. Leave that field blank when changing the sender details; paste a new key only when replacing it.`],note:'This stores outbound email configuration only. Inbound email ingestion and email replies from the inbox still need a mail transport implementation.'},
 'store-chat':{title:'Store chat connection',intro:'The storefront chat widget is not implemented yet.',steps:[`There is no storefront widget script or installation snippet in this version.`,`Do not add a third-party snippet expecting it to connect to this inbox; the message transport is not available yet.`],note:'This connection will become available when the widget and its server endpoint are added.'}
};
function showConnectionGuide(key){const guide=connectionGuides[key];if(!guide)return;const dialog=document.createElement('dialog');dialog.className='guide-dialog';dialog.setAttribute('aria-labelledby','guideTitle');dialog.innerHTML=`<div class="guide-content"><div class="guide-head"><div><h2 id="guideTitle">${guide.title}</h2><p>${guide.intro}</p></div><button class="guide-close" type="button" aria-label="Close guide">×</button></div><ol class="guide-steps">${guide.steps.map(step=>`<li>${step}</li>`).join('')}</ol><p class="guide-note">${guide.note}</p></div>`;document.body.append(dialog);dialog.querySelector('.guide-close').onclick=()=>dialog.close();dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close()});dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal()}
document.querySelectorAll('[data-guide]').forEach(button=>button.addEventListener('click',()=>showConnectionGuide(button.dataset.guide)));

const shopifySyncButton=document.querySelector('#shopifySync');
shopifySyncButton?.addEventListener('click',async()=>{
 const value=document.querySelector('#shopDomain').value.trim().toLowerCase().replace(/^https?:\/\//,'').replace(/\/$/,'');
 const domain=value.includes('.')?value:`${value}.myshopify.com`;
 if(!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)){document.querySelector('#shopifyHelp').textContent='Enter the connected myshopify.com domain above before syncing.';return}
 const token=sessionStorage.getItem('relay_id_token');if(!token){document.querySelector('#shopifyHelp').innerHTML='Sign in to Newton Chat as a workspace administrator, then return here to sync.';return}
 shopifySyncButton.disabled=true;shopifySyncButton.textContent='Syncing…';
 try{const response=await fetch(`/api/shopify/sync?shop=${encodeURIComponent(domain)}`,{method:'POST',headers:{authorization:`Bearer ${token}`}});const result=await response.json();if(!response.ok)throw new Error(result.error||'Shopify sync failed');document.querySelector('#shopifyHelp').textContent=`Synced ${result.customers} customers and ${result.orders} orders to Firestore${result.limited?' (500 record limit reached).':'.'}`}
 catch(error){document.querySelector('#shopifyHelp').textContent=error.message}
 finally{shopifySyncButton.disabled=false;shopifySyncButton.textContent='Sync customers and orders'}
});
