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
  const metaConnect=document.querySelector('#metaConnect');
  metaConnect.disabled=!status.meta?.configured;
  if(status.meta?.connected)metaConnect.textContent='Reconnect Meta';
  const query=new URLSearchParams(location.search);
  if(query.get('connected')==='meta')document.querySelector('#metaHelp').textContent='Meta authorization completed. Discovered assets are saved encrypted in Firestore.';
  setStatus('vertex',status.vertex?.configured?'available':'missing',status.vertex?.configured?'Configured':'Optional');
  const connect=document.querySelector('#shopifyConnect');
  connect.disabled=!shopReady||shopConnected;
  if(shopConnected){connect.textContent='Store connected'}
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
