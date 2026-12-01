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
  if(status.shopify?.apiKey)document.querySelector('#shopifyApiKey').value=status.shopify.apiKey;
  if(status.meta?.appId)document.querySelector('#metaAppId').value=status.meta.appId;
  if(status.email?.fromEmail)document.querySelector('#emailFrom').value=status.email.fromEmail;
  if(status.email?.fromName)document.querySelector('#emailFromName').value=status.email.fromName;
  if(status.email?.replyTo)document.querySelector('#emailReplyTo').value=status.email.replyTo;
  setStatus('database',dbReady?'connected':status.database?.configured?'error':'missing',dbReady?'Connected':!status.database?.configured?'Needs setup':'Unreachable');
  setStatus('shopify',shopConnected?'connected':shopReady?'ready':'missing',shopConnected?'Connected':shopReady?'Ready to connect':shopConfigured?'Needs database':'Add app credentials');
  setStatus('meta',status.meta?.connected?'connected':status.meta?.configured?'ready':'missing',status.meta?.connected?'Meta account connected':status.meta?.configured?'Ready to connect':'Needs setup');
  setStatus('whatsapp',status.whatsapp?.connected?'connected':status.whatsapp?.configured?'ready':'missing',status.whatsapp?.connected?'Number discovered':status.whatsapp?.configured?'Ready to connect':'Needs setup');
  setStatus('email',status.email?.settingsConfigured?'connected':'missing',status.email?.settingsConfigured?'Settings saved':'Setup email');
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
  else if(shopReady)help.textContent='Enter the myshopify.com domain to start Shopify authorization.';
  else if(!status.database?.configured)help.textContent='Ask your workspace administrator to attach the database. After that, Shopify app credentials can be saved here.';
  else help.textContent='Save the Shopify API key and secret above to enable store authorization.';
  const shopifyHelp=document.querySelector('#shopifyCredentialsHelp');
  if(shopifyHelp&&shopConfigured)shopifyHelp.textContent='Shopify app credentials are saved encrypted. Enter a new API key and secret only when replacing them.';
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
document.querySelector('#shopifyCredentialsForm').addEventListener('submit',async event=>{
 event.preventDefault();
 const help=document.querySelector('#shopifyCredentialsHelp'),token=sessionStorage.getItem('relay_id_token');
 if(!token){help.textContent='Sign in as a workspace administrator to save Shopify credentials.';return}
 help.textContent='Saving encrypted Shopify settings…';
 try{
  const response=await fetch('/api/setup/shopify',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({apiKey:document.querySelector('#shopifyApiKey').value.trim(),apiSecret:document.querySelector('#shopifyApiSecret').value.trim()})});
  const result=await response.json();if(!response.ok)throw new Error(result.error||'Could not save Shopify settings.');
  document.querySelector('#shopifyApiSecret').value='';help.textContent='Shopify settings saved encrypted. Add your store domain below to connect.';loadSetup();
 }catch(error){help.textContent=error.message}
});
loadSetup();
document.querySelector('#metaForm').addEventListener('submit',event=>{
 event.preventDefault();
 const value=document.querySelector('#metaShopDomain').value.trim().toLowerCase().replace(/^https?:\/\//,'').replace(/\/$/,'');
 const domain=value.includes('.')?value:`${value}.myshopify.com`;
 if(!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)){document.querySelector('#metaHelp').textContent='Enter a valid store domain such as your-store.myshopify.com.';return}
 location.assign(`/auth/meta?shop=${encodeURIComponent(domain)}`);
});
document.querySelector('#metaCredentialsForm').addEventListener('submit',async event=>{
 event.preventDefault();
 const help=document.querySelector('#metaCredentialsHelp'),token=sessionStorage.getItem('relay_id_token');
 if(!token){help.textContent='Sign in as a workspace administrator to save Meta credentials.';return}
 help.textContent='Saving encrypted credentials…';
 try{
  const response=await fetch('/api/setup/meta',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({appId:document.querySelector('#metaAppId').value.trim(),appSecret:document.querySelector('#metaAppSecret').value,webhookVerifyToken:document.querySelector('#metaWebhookVerifyToken').value.trim()})});
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'Could not save Meta credentials.');
  document.querySelector('#metaAppSecret').value='';
  help.textContent='Meta credentials saved encrypted. You can now connect a store account.';
  loadSetup();
 }catch(error){help.textContent=error.message}
});
document.querySelector('#generateWebhookToken').addEventListener('click',()=>{const bytes=new Uint8Array(32);crypto.getRandomValues(bytes);document.querySelector('#metaWebhookVerifyToken').value=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')});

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

document.querySelectorAll('[data-public-url]').forEach(el=>{el.textContent=location.origin+el.dataset.publicUrl});

const connectionGuides={
 shopify:{title:'Connect Shopify',intro:'Save your Shopify app credentials here, connect the store, and sync its customers and orders.',steps:[`In <a href="https://admin.shopify.com" target="_blank" rel="noopener">Shopify Admin</a>, open Settings → Apps and sales channels → Develop apps. Create or open a custom app and grant read_customers, read_orders, and read_products scopes.`,`Copy the Shopify API key and API secret, then enter them in the Shopify settings card on this page. Newton Chat encrypts them before saving.`,`Add ${location.origin}/auth/callback as the app’s allowed callback URL in Shopify.`,`Enter your *.myshopify.com store domain and choose Connect store. Review the requested access and approve the installation.`,`After the store connects, sign in as an administrator and choose Sync customers and orders. Each sync imports up to 500 customers and 500 recent orders.`],note:'Shopify app credentials are managed in Newton Chat. The database service account and encryption key are bootstrap secrets kept on the server.'},
 whatsapp:{title:'Connect WhatsApp',intro:'Connect Meta once to discover WhatsApp numbers and link them with your Shopify store.',steps:[`Create or open your business app at <a href="https://developers.facebook.com/apps/" target="_blank" rel="noopener">Meta for Developers</a>, add the WhatsApp product, and complete the WhatsApp Business Account setup.`,`Save the Meta App ID and App Secret in the Instagram & Messenger card on this page. These values are encrypted in the workspace database.`,`Add ${location.origin}/auth/meta/callback as a valid OAuth redirect URI in Meta.`,`Enter your connected *.myshopify.com domain in the Meta card, choose Connect Meta, then approve access to your business assets.`,`In Meta Webhooks, subscribe to WhatsApp messages and use ${location.origin}/webhooks/meta as the callback URL.`,`Confirm the card says Number discovered. Send a test message to the connected number and check the Inbox.`],note:'Meta controls business verification, app review, permissions, and template approval.'},
 meta:{title:'Connect Instagram and Messenger',intro:'Save your Meta app credentials here, then authorize Facebook Pages and their linked professional Instagram accounts.',steps:[`At <a href="https://developers.facebook.com/apps/" target="_blank" rel="noopener">Meta for Developers</a>, create or open a business app and add Facebook Login plus the messaging products you need.`,`Copy the App ID and App Secret from the app’s Basic settings and save them in this page’s Meta settings card.`,`Add ${location.origin}/auth/meta/callback as the OAuth redirect URI.`,`Enter the store domain and choose Connect Meta. Sign in as someone who can manage the Facebook Page and approve the requested permissions.`,`Use the webhook verify token you generated in Newton Chat, then subscribe the Meta app to Page feed, Instagram comments, and WhatsApp messages at ${location.origin}/webhooks/meta.`,`Confirm the connected assets appear in the Inbox.`],note:'Instagram messaging requires a professional account linked to a Facebook Page. Meta app review may be required before customers outside app roles can use the integration.'},
 agents:{title:'Set up workspace sign-in',intro:'Firebase Email/Password is enabled for the registered Newton Chat web app.',steps:[`The sign-in page uses the existing Firebase project and its Email/Password Authentication provider.`,`After the server connects to Firestore, choose Create the first admin on the Relay sign-in page, enter the Shopify store domain and password for sherif@zahrangroup.com, then submit.`,`Open the verification email, verify the address, and sign in again to claim the admin role and store access in Firestore.`,`The first-admin form is available only before a workspace administrator exists. Additional agents still need to be created in Firebase Authentication and granted workspace access by an administrator.`],note:'Private Firebase Admin credentials and the token encryption key are server root secrets. Keep them out of browser code and chat.'},
 database:{title:'Connect Firestore',intro:'Newton Chat is registered with the existing newton-chat-320d2 Firebase project and uses its default Firestore database in nam5.',steps:[`The existing Firebase web app and default Firestore database are already selected in this codebase; do not create a duplicate project or web app.`,`Email/Password sign-in is enabled in Firebase Authentication for the registered web app.`,`The server connects to Firestore through Firebase Admin, while browser Firestore rules deny direct access.`,`For local development, use Application Default Credentials. For Vercel, provide a private service-account credential and token-encryption key in the server runtime secret store.`,`After the server connects, create the first administrator from the Relay sign-in page. Channel credentials can then be managed directly in Newton Chat.`],note:'A service-account private key cannot be safely entered into the browser app. Keep it and the encryption key in the server runtime, never in browser code, Firestore, or chat.'},
 vertex:{title:'Set up AI reply drafts',intro:'AI drafts are optional. Agents review every suggestion before sending.',steps:[`Enable the Vertex AI API in Google Cloud Console.`,`Ask the server administrator to connect the Google Cloud runtime identity to the project.`,`Confirm the runtime identity can use the configured Gemini model.`,`Open a signed-in inbox conversation and select the sparkle button to draft a reply.`],note:'The AI draft endpoint does not send messages. The agent must review and send the suggestion.'},
 email:{title:'Set up email delivery',intro:'Add a verified sender and Resend API key. Settings are saved encrypted in Firestore.',steps:[`Create or open your account at <a href="https://resend.com/domains" target="_blank" rel="noopener">Resend</a> and verify the domain you want to send from.`,`Create an API key with permission to send email. Copy it once; Newton Chat encrypts it when you save.`,`Sign in as a workspace administrator and open Channel setup.`,`Enter the verified sender email, optional sender name and reply-to, then paste the API key and choose Save email settings.`,`The API key is not shown after saving. Leave it blank when changing sender details; enter a new key only when replacing it.`],note:'This stores outbound email settings. Incoming email ingestion is not enabled yet.'},
 'store-chat':{title:'Store chat connection',intro:'The storefront chat widget is not implemented yet.',steps:[`There is no storefront widget script or installation snippet in this version.`,`Do not install an unrelated snippet expecting it to connect to this inbox; the message transport is not available yet.`],note:'This connection will become available when the widget and its server endpoint are added.'}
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
