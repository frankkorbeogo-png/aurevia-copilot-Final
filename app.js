import { loadInstrumentAnalysis, getAnalysisState, formatProviderDiagnostics } from './analysis.js';
import { MARKET_INSTRUMENTS } from './market-catalog.js';
import { getMarketStatus } from './market-hours.js';
import { calculatePositionRisk } from './risk.js';
import { initJournal, addJournalTrade, renderJournal, loadJournalTrades, deleteJournalTrade, mergeJournalTrades } from './journal.js';
import { initEconomicCalendar } from './news.js';
import { initAuth, confirmInApp, showInAppNotice, createTelegramPairingCode, loadTelegramPreferences, saveTelegramPreferences, unlinkTelegramAccount, sendTelegramTest, loadPublishedAnnouncements, markAnnouncementAsRead, markAllAnnouncementsAsRead, syncTradeGroupToSupabase, syncTradeCloseToSupabase, sendTelegramNotification, getAnalysisAccessToken, loadAccountCurrency, saveAccountCurrency, loadBrokerSettings, saveBrokerSettings, loadRiskManagementSettings, saveRiskManagementSettings, restoreTradeGroupsFromSupabase, deleteClosedTradeGroupFromSupabase, deleteOpenTradeGroupFromSupabase, deletePendingTradeFromSupabase, deleteTradePositionFromSupabase, deleteLinkedJournalEntryFromSupabase, deleteManualJournalFromSupabase, syncManualJournalToSupabase, syncActualFillPriceToSupabase } from './auth.js';
import { createTradeGroup, validatePendingOrderAgainstQuote, saveTradeGroup, loadTradeGroups, loadLinkedJournal, persistTradeGroup, recordPartialClose, calculateClosePnl, groupSummary, mergeRestoredTradeGroups, deleteClosedTradeGroup, deleteOpenTradeGroup, deleteLinkedJournalEntry, deletePendingTradeGroup, deletePendingSeparateTradeChild, deleteSeparateTradeChild, editOpenTradeGroup, editSeparateTradeChild, attachCloudJournalIds, markTradeGroupCloudSyncPending, markTradeCloseCloudSyncPending } from './trade-management.js';
import { validateContractSpec, calculateEstimatedMargin } from './contract-engine.js';
import { inferQuoteCurrency, validateFxSnapshot } from './fx-conversion.js';
import { validateMarketQuote } from './market-quote-validation.js';

const $ = id => document.getElementById(id);
const symbols = Object.fromEntries(Object.entries(MARKET_INSTRUMENTS).map(([id,item])=>[id,{label:item.label,tv:item.tv,provider:item.provider,market:item.market}]));
let selectedSymbol='XAUUSD', selectedTf='15';
let accountCurrency=null;
let tradingViewMountToken=0, tradingViewRetryTimer=null, tradingViewResizeObserver=null;
let tickerTapeLoadToken=0,tickerTapeRetryTimer=null,tickerTapeObserver=null;
let economicCalendarCleanup=null;
let deferredInstallPrompt=null;

const TRADE_SYNC_QUEUE_KEY='aurevia-cloud-sync-retry-v1';
let tradeSyncFlushBusy=false;
function tradeSyncQueueStorageKey(){const userId=String(window.__aureviaUserId||'').trim();return userId?`${TRADE_SYNC_QUEUE_KEY}:${userId}`:TRADE_SYNC_QUEUE_KEY;}
function readTradeSyncQueue(storageKey=tradeSyncQueueStorageKey()){
  try{let raw=localStorage.getItem(storageKey);if(!raw&&storageKey===tradeSyncQueueStorageKey()&&window.__aureviaUserId&&localStorage.getItem('aurevia_local_data_owner_id')===String(window.__aureviaUserId)){raw=localStorage.getItem(TRADE_SYNC_QUEUE_KEY);if(raw){localStorage.setItem(storageKey,raw);localStorage.removeItem(TRADE_SYNC_QUEUE_KEY);}}const value=JSON.parse(raw||'{}');return {groups:Array.isArray(value.groups)?value.groups:[],closes:Array.isArray(value.closes)?value.closes:[]};}
  catch{return {groups:[],closes:[]};}
}
function writeTradeSyncQueue(queue,storageKey=tradeSyncQueueStorageKey()){try{localStorage.setItem(storageKey,JSON.stringify(queue));return true;}catch{return false;}}
function queueTradeGroupSync(groupId,telegramText=null){
  const queue=readTradeSyncQueue(),existing=queue.groups.find(item=>item.groupId===groupId);
  if(existing){if(telegramText)existing.telegramText=telegramText;}else queue.groups.push({groupId,telegramText,queuedAt:new Date().toISOString()});
  markTradeGroupCloudSyncPending(groupId,true);
  if(!writeTradeSyncQueue(queue))throw new Error('Impossible de conserver la demande de synchronisation sur cet appareil.');
}
function queueTradeCloseSync(groupId,childId,closeId,telegramText=null){
  const queue=readTradeSyncQueue();if(!queue.closes.some(item=>item.closeId===closeId))queue.closes.push({groupId,childId,closeId,telegramText,queuedAt:new Date().toISOString()});
  markTradeCloseCloudSyncPending(groupId,childId,closeId,true);
  if(!writeTradeSyncQueue(queue))throw new Error('Impossible de conserver la clôture en attente de synchronisation.');
}
async function flushTradeSyncQueue(){
  if(tradeSyncFlushBusy||!window.__aureviaAuthenticated)return {synced:0,pending:true};
  const ownerId=String(window.__aureviaUserId||'').trim();
  if(!ownerId)return {synced:0,pending:true};
  const queueKey=tradeSyncQueueStorageKey();
  const stillOwner=()=>String(window.__aureviaUserId||'').trim()===ownerId;
  tradeSyncFlushBusy=true;let synced=0;
  try{
    let queue=readTradeSyncQueue(queueKey);
    for(const item of [...queue.groups]){
      if(!stillOwner())break;
      const group=loadTradeGroups().find(row=>row.id===item.groupId);
      if(!group){queue=readTradeSyncQueue(queueKey);queue.groups=queue.groups.filter(row=>row.groupId!==item.groupId);writeTradeSyncQueue(queue,queueKey);continue;}
      try{
        const result=await syncTradeGroupToSupabase(group,ownerId);
        if(!stillOwner())break;
        if(!result?.synced){if(result?.reason==='account_changed')break;continue;}
        if(result.journalMappings)attachCloudJournalIds(group.id,result.journalMappings);
        markTradeGroupCloudSyncPending(group.id,false);
        queue=readTradeSyncQueue(queueKey);queue.groups=queue.groups.filter(row=>row.groupId!==item.groupId);writeTradeSyncQueue(queue,queueKey);synced++;
        if(item.telegramText)sendTelegramNotification({type:'trade_open',text:item.telegramText},ownerId).catch(()=>{});
        showInAppNotice('Position et journal confirmés dans le cloud AUREVIA.',{type:'success'});
      }catch(error){if(!stillOwner())break;console.warn('Synchronisation cloud du trade différée :',error.message);}
    }
    if(!stillOwner()){const pending=readTradeSyncQueue(queueKey);return {synced,pending:pending.groups.length>0||pending.closes.length>0};}
    queue=readTradeSyncQueue(queueKey);
    for(const item of [...queue.closes]){
      if(!stillOwner())break;
      const group=loadTradeGroups().find(row=>row.id===item.groupId),child=group?.children.find(row=>row.id===item.childId),closeEvent=child?.closes?.find(row=>row.id===item.closeId);
      if(!group||!child||!closeEvent){queue=readTradeSyncQueue(queueKey);queue.closes=queue.closes.filter(row=>row.closeId!==item.closeId);writeTradeSyncQueue(queue,queueKey);continue;}
      try{
        const result=await syncTradeCloseToSupabase(group,child,closeEvent,ownerId);
        if(!stillOwner())break;
        if(!result?.synced){if(result?.reason==='account_changed')break;continue;}
        markTradeCloseCloudSyncPending(group.id,child.id,closeEvent.id,false);
        queue=readTradeSyncQueue(queueKey);queue.closes=queue.closes.filter(row=>row.closeId!==item.closeId);writeTradeSyncQueue(queue,queueKey);synced++;
        if(item.telegramText)sendTelegramNotification({type:'trade_close',text:item.telegramText},ownerId).catch(()=>{});
        showInAppNotice('Clôture confirmée dans le cloud AUREVIA.',{type:'success'});
      }catch(error){if(!stillOwner())break;console.warn('Synchronisation cloud de la clôture différée :',error.message);}
    }
    const pending=readTradeSyncQueue(queueKey);return {synced,pending:pending.groups.length>0||pending.closes.length>0};
  }finally{tradeSyncFlushBusy=false;}
}
async function refreshSelectedQuote(){
  const symbolAtRequest=selectedSymbol;const label=$('selectedQuoteSymbol'),price=$('selectedQuotePrice'),status=$('selectedQuoteStatus');
  if(label)label.textContent=symbols[selectedSymbol]?.label||selectedSymbol;
  if(price)price.textContent='—';
  if(status)status.textContent='Chargement du cours vérifié…';
  try{
    const token=await getAnalysisAccessToken();
    if(!token)throw new Error('Connectez-vous pour consulter le cours.');
    const response=await fetch(`/api/market-quote?symbol=${encodeURIComponent(symbols[selectedSymbol].provider)}`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Cours indisponible');
    const checked=validateMarketQuote(data,{maxFetchedAgeMs:45000});if(!checked.ok)throw new Error(checked.error);
    if(symbolAtRequest!==selectedSymbol)return;
    const value=checked.price,digits=symbolAtRequest.endsWith('JPY')?3:(symbols[symbolAtRequest]?.market==='FOREX'?5:2);
    const formatted=value.toLocaleString('fr-FR',{minimumFractionDigits:digits,maximumFractionDigits:digits});
    if(price)price.textContent=formatted;
    const quoteTime=new Date(checked.asOf).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'});
    if(status)status.textContent=`${checked.displayLabel} · Twelve Data · horodatage ${quoteTime}${checked.marketOpen?' · marché ouvert':' · marché fermé / hors séance'} · actualisation automatique chaque minute`;
    document.querySelectorAll(`.ticker[data-symbol="${symbolAtRequest}"] .ticker-select-hint`).forEach(node=>{node.textContent=formatted;node.classList.add('ticker-live-price');});
    document.querySelectorAll(`.home-asset[data-symbol="${symbolAtRequest}"] strong`).forEach(node=>{node.textContent=formatted;node.classList.add('ticker-live-price');});
  }catch(error){if(symbolAtRequest===selectedSymbol&&status)status.textContent=error.message||'Cours non disponible';}
}
function initAppInstallation(){
 const button=$('installAppBtn'),status=$('installAppStatus');if(!button||!status)return;
 const standalone=()=>window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true;
 if(standalone()){button.textContent='Application installée';button.disabled=true;status.textContent='AUREVIA COPILOT est déjà installée sur cet appareil.';}
 window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();deferredInstallPrompt=event;button.disabled=false;status.textContent='Installation disponible sur cet appareil.';});
 window.addEventListener('appinstalled',()=>{deferredInstallPrompt=null;button.textContent='Application installée';button.disabled=true;status.textContent='Installation terminée.';});
 button.addEventListener('click',async()=>{if(deferredInstallPrompt){deferredInstallPrompt.prompt();const choice=await deferredInstallPrompt.userChoice;status.textContent=choice?.outcome==='accepted'?'Installation acceptée.':'Installation non effectuée.';deferredInstallPrompt=null;return;}
   const ua=navigator.userAgent||'';if(/iPhone|iPad|iPod/i.test(ua)){status.textContent='Sur iPhone : dans Safari, touchez Partager puis « Sur l’écran d’accueil ». Confirmez avec Ajouter.';}else if(/Android/i.test(ua)){status.textContent='Dans Chrome, ouvrez le menu ⋮ puis choisissez « Installer l’application » ou « Ajouter à l’écran d’accueil ». ';}else{status.textContent='Dans votre navigateur, ouvrez le menu d’installation ou « Installer AUREVIA COPILOT ». Le site doit être ouvert en HTTPS.';}
 });
}


function syncMarketAvailability(){
  const status=getMarketStatus(selectedSymbol),button=$('analyzeBtn');
  if(button)button.disabled=!status.tradable;
  if(!status.tradable){if($('signalState'))$('signalState').textContent='MARCHÉ FERMÉ';if($('signalExplain'))$('signalExplain').textContent=status.reason;if($('analyzeStatus'))$('analyzeStatus').textContent=`Analyse désactivée · ${status.schedule}`;}
  else if($('signalState')?.textContent==='MARCHÉ FERMÉ'){if($('signalState'))$('signalState').textContent='PRÊT';if($('signalExplain'))$('signalExplain').textContent=`${symbols[selectedSymbol]?.label||selectedSymbol} : marché ouvert. Vous pouvez lancer une analyse.`;if($('analyzeStatus'))$('analyzeStatus').textContent='Marché ouvert · analyse disponible.';}
}
function updateClock(){
  const now=new Date();
  syncMarketAvailability();
  const time=new Intl.DateTimeFormat('fr-FR',{timeZone:'Africa/Ouagadougou',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(now);
  const date=new Intl.DateTimeFormat('fr-FR',{timeZone:'Africa/Ouagadougou',weekday:'short',day:'2-digit',month:'short',year:'numeric'}).format(now);
  $('topClock').textContent=time;$('fullClock').textContent=time;$('fullDate').textContent=date;
  renderSessions(now);
}
function zonedParts(date,timeZone){
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
  return Object.fromEntries(parts.filter(p=>p.type==='hour'||p.type==='minute').map(p=>[p.type,Number(p.value)]));
}
function zoneOffsetMinutes(date,timeZone){
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date);
  const v=Object.fromEntries(parts.map(p=>[p.type,Number(p.value)]));
  return (Date.UTC(v.year,v.month-1,v.day,v.hour,v.minute,v.second)-Math.floor(date.getTime()/1000)*1000)/60000;
}
function renderSessions(now){
  const sessions=[
    {name:'Sydney',zone:'Australia/Sydney',open:8,close:17},
    {name:'Tokyo',zone:'Asia/Tokyo',open:9,close:18},
    {name:'Londres',zone:'Europe/London',open:8,close:17},
    {name:'New York',zone:'America/New_York',open:8,close:17}
  ];
  const html=sessions.map(s=>{const p=zonedParts(now,s.zone),minute=p.hour*60+p.minute,start=s.open*60,end=s.close*60,open=minute>=start&&minute<end,offset=zoneOffsetMinutes(now,s.zone),bfStart=((start-offset)%1440+1440)%1440,bfEnd=((end-offset)%1440+1440)%1440;return `<div class="session ${open?'open':''}"><span class="state">${open?'OUVERTE':'FERMÉE'}</span><b>${s.name}</b><small>${formatMinutes(bfStart)} – ${formatMinutes(bfEnd)} · heure Burkina Faso (UTC)</small></div>`}).join('');
  if($('sessionList'))$('sessionList').innerHTML=html;if($('homeSessionList'))$('homeSessionList').innerHTML=html;
}
function formatMinutes(m){return `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`;}
function mountTradingView(){
  const container=$('tvChart');if(!container)return;
  const token=++tradingViewMountToken;
  if(tradingViewRetryTimer){clearInterval(tradingViewRetryTimer);tradingViewRetryTimer=null;}
  if(tradingViewResizeObserver){tradingViewResizeObserver.disconnect();tradingViewResizeObserver=null;}
  // TradingView ne mesure pas correctement un conteneur initialisé dans une page masquée.
  const visible=container.getClientRects().length>0&&container.clientWidth>0&&container.clientHeight>0;
  if(!visible){container.innerHTML='<div class="chart-placeholder"><b>Graphique prêt à charger</b><small>Ouvrez l’espace Marchés pour initialiser le graphique.</small></div>';return;}
  container.innerHTML='<div class="chart-placeholder"><span class="pulse-ring">◈</span><b>Initialisation du graphique</b><small>Chargement du fournisseur externe…</small></div>';
  const make=()=>{
    if(token!==tradingViewMountToken)return;
    if(!container.getClientRects().length||container.clientWidth===0)return;
    if(!window.TradingView){container.innerHTML='<div class="chart-placeholder"><b>Graphique indisponible</b><small>Le widget TradingView ne répond pas. Vérifiez votre connexion.</small></div>';return;}
    const mount=document.createElement('div');mount.id='tvChartWidgetMount';mount.style.width='100%';mount.style.height='100%';mount.style.minWidth='0';
    container.replaceChildren(mount);
    try{
      new window.TradingView.widget({autosize:true,symbol:symbols[selectedSymbol].tv,interval:selectedTf,timezone:'Etc/UTC',theme:'dark',style:'1',locale:'fr',enable_publishing:false,allow_symbol_change:false,hide_top_toolbar:false,hide_legend:false,save_image:false,container_id:mount.id,backgroundColor:'#0b0910',gridColor:'#24192c',studies:['STD;EMA'],withdateranges:true});
      $('chartStatus').textContent='Widget TradingView initialisé';
      if(typeof ResizeObserver!=='undefined'){
        tradingViewResizeObserver=new ResizeObserver(()=>{
          if(token!==tradingViewMountToken)return;
          const frame=mount.querySelector('iframe');if(frame){frame.style.width='100%';frame.style.height='100%';}
        });
        tradingViewResizeObserver.observe(container);
      }
    }catch(e){container.innerHTML='<div class="chart-placeholder"><b>Graphique indisponible</b><small>Impossible d’initialiser TradingView. Réessayez après avoir vérifié votre connexion.</small></div>';}
  };
  if(window.TradingView)make();
  else{
    let attempts=0;
    tradingViewRetryTimer=setInterval(()=>{
      attempts++;
      if(token!==tradingViewMountToken){clearInterval(tradingViewRetryTimer);tradingViewRetryTimer=null;return;}
      if(window.TradingView||attempts>25){clearInterval(tradingViewRetryTimer);tradingViewRetryTimer=null;make();}
    },200);
  }
}
function cleanupTickerTape(){
  tickerTapeLoadToken++;
  if(tickerTapeRetryTimer){clearTimeout(tickerTapeRetryTimer);tickerTapeRetryTimer=null;}
  if(tickerTapeObserver){tickerTapeObserver.disconnect();tickerTapeObserver=null;}
  const box=$('multiQuotesWidget');if(box?.dataset.loading==='1')box.dataset.loading='0';
}
function mountTickerTape(){
  const box=$('multiQuotesWidget');if(!box||box.dataset.loaded==='1'||box.dataset.loading==='1')return;
  const token=++tickerTapeLoadToken;box.dataset.loading='1';box.replaceChildren();
  const wrapper=document.createElement('div');wrapper.className='tradingview-widget-container';wrapper.style.width='100%';
  const widget=document.createElement('div');widget.className='tradingview-widget-container__widget';
  const status=document.createElement('p');status.className='muted';status.textContent='Connexion au flux de cotations TradingView…';
  const retry=document.createElement('button');retry.className='small-btn';retry.type='button';retry.textContent='Recharger les cotations TradingView';retry.hidden=true;
  const script=document.createElement('script');script.src='https://s3.tradingview.com/external-embedding/embed-widget-ticker-tape.js';script.async=true;
  script.text=JSON.stringify({symbols:[
    {proName:'OANDA:XAUUSD',title:'Or / USD'},{proName:'OANDA:XAGUSD',title:'Argent / USD'},
    {proName:'OANDA:EURUSD',title:'EUR/USD'},{proName:'OANDA:GBPUSD',title:'GBP/USD'},
    {proName:'OANDA:USDJPY',title:'USD/JPY'},{proName:'OANDA:AUDUSD',title:'AUD/USD'},
    {proName:'OANDA:USDCAD',title:'USD/CAD'},{proName:'OANDA:USDCHF',title:'USD/CHF'},
    {proName:'OANDA:NZDUSD',title:'NZD/USD'},{proName:'OANDA:EURGBP',title:'EUR/GBP'},
    {proName:'OANDA:EURJPY',title:'EUR/JPY'},{proName:'OANDA:GBPJPY',title:'GBP/JPY'},
    {proName:'OANDA:EURAUD',title:'EUR/AUD'},{proName:'OANDA:EURCHF',title:'EUR/CHF'},
    {proName:'OANDA:GBPAUD',title:'GBP/AUD'},{proName:'OANDA:AUDJPY',title:'AUD/JPY'},
    {proName:'BITSTAMP:BTCUSD',title:'BTC/USD'},{proName:'BITSTAMP:ETHUSD',title:'ETH/USD'},
    {proName:'COINBASE:SOLUSD',title:'SOL/USD'},{proName:'BITSTAMP:XRPUSD',title:'XRP/USD'},
    {proName:'NASDAQ:AAPL',title:'Apple'},{proName:'NASDAQ:MSFT',title:'Microsoft'},
    {proName:'NASDAQ:NVDA',title:'NVIDIA'},{proName:'NASDAQ:TSLA',title:'Tesla'},
    {proName:'NASDAQ:AMZN',title:'Amazon'},{proName:'CAPITALCOM:DXY',title:'Dollar Index'}
  ],showSymbolLogo:true,isTransparent:true,displayMode:'adaptive',colorTheme:'dark',locale:'fr'});
  const fail=()=>{
    if(token!==tickerTapeLoadToken)return;
    if(tickerTapeRetryTimer){clearTimeout(tickerTapeRetryTimer);tickerTapeRetryTimer=null;}
    if(tickerTapeObserver){tickerTapeObserver.disconnect();tickerTapeObserver=null;}
    box.dataset.loading='0';box.dataset.loaded='0';
    status.textContent='Le flux de cotations TradingView ne répond pas. Vérifiez la connexion puis relancez le chargement.';
    retry.hidden=false;
  };
  script.onerror=fail;
  retry.addEventListener('click',()=>{cleanupTickerTape();mountTickerTape();});
  wrapper.append(widget,script);
  tickerTapeObserver=new MutationObserver(()=>{
    if(token!==tickerTapeLoadToken||!wrapper.querySelector('iframe'))return;
    if(tickerTapeRetryTimer){clearTimeout(tickerTapeRetryTimer);tickerTapeRetryTimer=null;}
    if(tickerTapeObserver){tickerTapeObserver.disconnect();tickerTapeObserver=null;}
    box.dataset.loading='0';box.dataset.loaded='1';
    status.textContent='Cotations TradingView chargées.';
    retry.hidden=true;
  });
  tickerTapeObserver.observe(wrapper,{childList:true,subtree:true});
  box.replaceChildren(wrapper,status,retry);
  tickerTapeRetryTimer=setTimeout(fail,15000);
}
function mountDxyChart(){
  const box=$('dxyChart');if(!box||box.dataset.loaded==='1')return;
  const frame=document.createElement('iframe');
  frame.title='Graphique Dollar Index DXY sur TradingView';
  frame.loading='lazy';frame.referrerPolicy='no-referrer-when-downgrade';
  frame.style.width='100%';frame.style.height='100%';frame.style.minHeight='320px';frame.style.border='0';frame.allow='fullscreen';frame.src='https://www.tradingview.com/widgetembed/?frameElementId=dxy_chart&symbol=TVC%3ADXY&interval=60&hidesidetoolbar=0&symboledit=0&saveimage=0&toolbarbg=0b0910&studies=[]&theme=dark&style=1&timezone=Etc%2FUTC&withdateranges=1&locale=fr';
  box.replaceChildren(frame);box.dataset.loaded='1';
}
function setSelectedSymbol(symbol){
  if(!symbols[symbol])return;
  selectedSymbol=symbol;
  if($('instrumentSelect'))$('instrumentSelect').value=symbol;
  if($('analysisInstrumentSelect'))$('analysisInstrumentSelect').value=symbol;
  document.querySelectorAll('.ticker').forEach(t=>{const active=t.dataset.symbol===symbol;t.classList.toggle('active',active);t.setAttribute('aria-pressed',String(active));});
  refreshSelectedQuote();
  mountTradingView();
  $('signalState').textContent='EN ATTENTE';
  $('signalExplain').textContent=`${symbols[symbol].label} sélectionné. L’analyse complète attend les quatre unités obligatoires H4 (42), H1 (168), M30 (336) et M15 (jusqu’à 500 bougies clôturées), puis l’arbitrage final OpenRouter.`;
  const marketStatus=getMarketStatus(symbol);
  $('analyzeBtn').disabled=!marketStatus.tradable;
  $('analyzeStatus').textContent=marketStatus.tradable?'Paire sélectionnée · analyse en attente de votre demande.':`MARCHÉ FERMÉ · ${marketStatus.schedule}. Analyse désactivée jusqu’à la réouverture.`;
  if(!marketStatus.tradable){$('signalState').textContent='MARCHÉ FERMÉ';$('signalExplain').textContent=marketStatus.reason;}
  $('probabilityValue').textContent='—';
  $('probabilityBar').style.width='0%';
  $('aiTradePlan').hidden=true;
  $('aiScenarios').hidden=true;
}
function setTimeframe(tf){selectedTf=tf;document.querySelectorAll('#timeframes button').forEach(b=>b.classList.toggle('selected',b.dataset.tf===tf));mountTradingView();}
async function loadAnalysis(){
  const marketStatus=getMarketStatus(selectedSymbol);
  if(!marketStatus.tradable){$('signalState').textContent='MARCHÉ FERMÉ';$('signalExplain').textContent=marketStatus.reason;$('analyzeStatus').textContent=`Analyse désactivée · ${marketStatus.schedule}`;if($('analyzeBtn'))$('analyzeBtn').disabled=true;return;}
  const analyzeButton=$('analyzeBtn'),analyzeStatus=$('analyzeStatus');
  if(analyzeButton){analyzeButton.disabled=true;analyzeButton.textContent='Analyse en cours…';}
  if(analyzeStatus)analyzeStatus.textContent=`Chargement séquentiel H4 (42) → H1 (168) → M30 (336) → M15 (jusqu’à 500 bougies clôturées) · arbitrage final OpenRouter · confirmation M5 après mitigation…`;
  $('signalState').textContent='ANALYSE MULTI-UNITÉS';$('signalExplain').textContent='Analyse séquentielle en cours : les quatre unités H4, H1, M30 et M15 sont obligatoires. OpenRouter arbitrera les quatre rapports, avec Cloudflare puis Groq en secours ; M5 intervient séparément après mitigation.';$('probabilityValue').textContent='—';$('probabilityBar').style.width='0%';
  let result;
  try{result=await loadInstrumentAnalysis(selectedSymbol);}finally{if(analyzeButton){analyzeButton.disabled=!getMarketStatus(selectedSymbol).tradable;analyzeButton.textContent='⌁ Analyser le marché';}}
  const state=getAnalysisState();
  if(result?.price){const price=$(`price-${selectedSymbol}`),change=$(`change-${selectedSymbol}`);if(price)price.textContent=Number(result.price).toLocaleString('fr-FR',{minimumFractionDigits:2,maximumFractionDigits:2});if(change)change.textContent=`Twelve Data · clôture M15 · ${result.status}`;}
  $('chartSource').textContent='Pipeline obligatoire : H4 → H1 → M30 → M15 · arbitrage final OpenRouter · entrée M5 après mitigation';
  $('chartStatus').textContent=state.message||'Données externes';
  $('mtfRows').innerHTML=state.rows?.length?state.rows.map(r=>`<tr><td>${r.tf}</td><td>${r.ema200===null?'—':Number(r.ema200).toFixed(2)}</td><td>${r.rsi14===null?'—':Number(r.rsi14).toFixed(1)}</td><td>${escapeText(r.bias)} · ${escapeText(r.breaks)}</td></tr>`).join(''):`<tr><td colspan="4" class="empty-cell">${state.tableMessage||'Données multi-timeframes indisponibles.'}</td></tr>`;
  const availablePlans=['buy','sell'].filter(side=>['IDENTIFIED','WATCH'].includes(state.scenarios?.[side]?.status));
  $('signalState').textContent=(state.decision==='WAIT'&&availablePlans.length)?'PLANS CHIFFRÉS':(state.decision||'WAIT');const macro=state.macroContext;const watchText=state.decision==='WAIT'&&Array.isArray(state.watchDirectives)&&state.watchDirectives.length?'\n\nDIRECTIVES À ATTENDRE :\n'+state.watchDirectives.map((x,i)=>`${i+1}. Condition : ${x.condition}\n   Réaction attendue : ${x.expectedReaction}\n   Confirmation : ${x.confirmation}\n   Invalidation : ${x.invalidation}`).join('\n\n'):'';const detailBlocks=[];
  if(state.marketReading)detailBlocks.push('LECTURE DÉTAILLÉE DU MARCHÉ :\n'+state.marketReading);
  if(state.risks?.length)detailBlocks.push('RISQUES :\n'+state.risks.map(x=>'• '+(typeof x==='string'?x:JSON.stringify(x))).join('\n'));
  if(state.decisionDetails?.missingData?.length)detailBlocks.push('DONNÉES MANQUANTES :\n'+state.decisionDetails.missingData.map(x=>'• '+(typeof x==='string'?x:JSON.stringify(x))).join('\n'));
  const providerDiagnosticsText=formatProviderDiagnostics(state.providerDiagnostics);if(providerDiagnosticsText)detailBlocks.push(providerDiagnosticsText);
  $('signalExplain').textContent=(state.signalReason||'WAIT : données ou confirmations insuffisantes. Aucune probabilité n’est publiée sans calibration historique.')+watchText+(detailBlocks.length?'\n\n'+detailBlocks.join('\n\n'):'')+(selectedSymbol==='XAUUSD'?`\n\nContexte macro : ${macro?.configured?`sources macro chargées · DXY ${macro.dxy?.usableForDirectionalBias?'horodaté et exploitable':'non exploitable ou indisponible'} · FRED ${macro.fred?.availableSeries??0}/${macro.fred?.totalSeries??6} séries disponibles (dernière observation ${macro.fred?.asOf||'inconnue'}).`:(macro?.notice||'Données macro non disponibles ; aucun biais macro n’est supposé.')}`:'');
  if(analyzeStatus)analyzeStatus.textContent=state.message||'Analyse terminée.';
  $('probabilityValue').textContent=Number.isFinite(state.score)?`${state.score} / 100`:'—';$('probabilityBar').style.width=`${Number.isFinite(state.score)?Math.max(0,Math.min(100,state.score)):0}%`;
  renderAITradePlan(state);
  renderAIScenarios(state);
  renderStructureAnalysis(state);
  if(state.analysis)notifyLatestAnalysis(state,selectedSymbol).catch(()=>{});
}
function renderAITradePlan(state){
  const host=$('aiTradePlan');if(!host)return;
  const d=state.decisionDetails||{},candidate=d.scenarios?.[String(state.decision||'').toLowerCase()]||state.scenarios?.[String(state.decision||'').toLowerCase()];
  const valid=['BUY','SELL'].includes(state.decision)&&candidate&&Number.isFinite(Number(candidate.entry))&&Number.isFinite(Number(candidate.stopLoss))&&Array.isArray(candidate.takeProfits)&&candidate.takeProfits.length>0;
  host.hidden=!valid;
  if(!valid)return;
  $('aiOrderType').textContent=candidate.pendingOrderType||'À confirmer';
  $('aiEntry').textContent=String(candidate.entry);
  $('aiTrigger').textContent=candidate.triggerPrice===null||candidate.triggerPrice===undefined?'—':String(candidate.triggerPrice);
  $('aiLimit').textContent=candidate.limitPrice===null||candidate.limitPrice===undefined?'—':String(candidate.limitPrice);
  $('aiStopLoss').textContent=String(candidate.stopLoss);
  $('aiTakeProfits').textContent=candidate.takeProfits.join(' · ');
  $('aiInvalidation').textContent='Invalidation : '+(candidate.invalidation||'Non précisée par AUREVIA.');
}


let pendingValidationScenario=null;
async function openTradeValidation(scenario){
 const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;pendingValidationScenario=scenario;
 $('validationScenarioTitle').textContent=`${scenario.instrument} · ${scenario.direction}`;
 $('validationScenarioStatus').textContent='Proposition M5 validée par les trois IA';
 const orderType=String(scenario.order_type||(scenario.direction==='BUY'?'BUY MARKET':'SELL MARKET')).toUpperCase();const orderDetails=orderType.endsWith('STOP LIMIT')?`<span>Déclenchement <b>${escapeText(scenario.trigger_price??'—')}</b></span><span>Prix limite <b>${escapeText(scenario.limit_price??scenario.entry_confirmation_price??scenario.entry)}</b></span>`:orderType.endsWith(' STOP')?`<span>Déclenchement <b>${escapeText(scenario.trigger_price??scenario.entry_confirmation_price??scenario.entry)}</b></span>`:orderType.endsWith(' LIMIT')?`<span>Prix limite <b>${escapeText(scenario.limit_price??scenario.entry_confirmation_price??scenario.entry)}</b></span>`:'';$('validationScenarioLevels').innerHTML=`<span>Instrument <b>${escapeText(scenario.instrument)}</b></span><span>Direction <b>${escapeText(scenario.direction)}</b></span><span>Type d’ordre <b>${escapeText(orderType)}</b></span><span>Prix proposé par l’IA M5 <b>${escapeText(scenario.entry_confirmation_price??scenario.entry??scenario.last_price)}</b></span>${orderDetails}<span>Stop Loss <b>${escapeText(scenario.stop_loss)}</b></span><span>Take Profits <b>${(scenario.take_profits||[]).map(escapeText).join(' · ')}</b></span>`;
 $('validationLot').value='';$('validationActualFill').value='';
 const isMarketOrder=!String(scenario.order_type||'').includes('LIMIT')&&!String(scenario.order_type||'').includes('STOP');$('validationActualFillField').hidden=!isMarketOrder;$('validationActualFill').required=isMarketOrder;
 $('validationLeverage').value='';$('validationMinLot').value='0.01';$('validationLotStep').value='0.01';$('validationMaxLot').value='';
 $('validationCalcType').value='contract';$('validationContractSize').value='';$('validationPointSize').value='';$('validationPointValue').value='';$('validationTickSize').value='';$('validationTickValue').value='';$('validationFees').value='0';
 try{
  const spec=await loadBrokerSettings(scenario.instrument,ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
  if(spec){$('validationCalcType').value=spec.calculationType||'contract';$('validationLeverage').value=spec.leverage??'';$('validationMinLot').value=spec.minLot??0.01;$('validationLotStep').value=spec.lotStep??0.01;$('validationMaxLot').value=spec.maxLot??'';$('validationContractSize').value=spec.contractSize??'';$('validationPointSize').value=spec.pointSize??'';$('validationPointValue').value=spec.pointValue??'';$('validationTickSize').value=spec.tickSize??'';$('validationTickValue').value=spec.tickValue??'';$('validationFees').value=spec.feesPerLot??0;$('validationTradeStatus').textContent='Paramètres techniques enregistrés chargés automatiquement. Vérifiez le lot puis confirmez.';}
  else $('validationTradeStatus').textContent='Aucun paramètre technique enregistré pour cet instrument. Configurez-les une seule fois dans Paramètres.';
  updateValidationContractFields();
 }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId)$('validationTradeStatus').textContent='Chargement des paramètres techniques impossible : '+error.message;}

 $('validationTradeNav').hidden=false;
 document.querySelector('[data-page="validation-trade"]')?.click();
}
function updateValidationContractFields(){
 const type=$('validationCalcType')?.value||'contract';
 document.querySelectorAll('[data-validation-contract]').forEach(field=>{field.hidden=field.dataset.validationContract!==type;});
}
async function validationContractSpec(ownerId=String(window.__aureviaUserId||'').trim()){
 if(!ownerId||String(window.__aureviaUserId||'').trim()!==ownerId)return null;
 const quoteCurrency=inferQuoteCurrency(pendingValidationScenario?.instrument);
 const calculationType=$('validationCalcType').value;
 if(!accountCurrency)throw new Error('La devise du compte est absente du profil. Configurez-la dans Paramètres.');
 let quoteToAccount=1,fxSnapshot=null;
 if(calculationType==='contract'&&quoteCurrency&&quoteCurrency!==accountCurrency){
  const token=await getAnalysisAccessToken();if(String(window.__aureviaUserId||'').trim()!==ownerId)return null;if(!token)throw new Error('Session expirée. Reconnectez-vous.');
  const response=await fetch(`/api/fx-rate?from=${encodeURIComponent(quoteCurrency)}&to=${encodeURIComponent(accountCurrency)}`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
  const data=await response.json().catch(()=>({}));if(String(window.__aureviaUserId||'').trim()!==ownerId)return null;if(!response.ok)throw new Error(data.error||`Conversion ${quoteCurrency} → ${accountCurrency} indisponible.`);
  fxSnapshot=validateFxSnapshot(data,{from:quoteCurrency,to:accountCurrency});quoteToAccount=fxSnapshot.rate;
 }
 return {
  accountCurrency,leverage:$('validationLeverage').value.trim()?Number($('validationLeverage').value):null,
  calculationType:$('validationCalcType').value,contractSize:$('validationContractSize').value.trim()?Number($('validationContractSize').value):null,
  quoteToAccount,quoteCurrency,fxSnapshot,
  pointSize:$('validationPointSize').value.trim()?Number($('validationPointSize').value):null,pointValue:$('validationPointValue').value.trim()?Number($('validationPointValue').value):null,
  tickSize:$('validationTickSize').value.trim()?Number($('validationTickSize').value):null,tickValue:$('validationTickValue').value.trim()?Number($('validationTickValue').value):null,
  minLot:Number($('validationMinLot').value),lotStep:Number($('validationLotStep').value),maxLot:$('validationMaxLot').value.trim()?Number($('validationMaxLot').value):null,
  feesPerLot:Number($('validationFees').value||0)
 };
}
function updateValidationModeHelp(){
 $('validationModeHelp').textContent=$('validationMode').value==='unique'?'Position unique : le lot saisi est réparti entre les TP sélectionnés, avec une seule fiche journal.':'Trades séparés : le lot saisi est appliqué à chaque TP sélectionné, avec un suivi et une fiche par TP.';
}
async function confirmTradeValidation(){
 const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const button=$('confirmTradeValidation'),status=$('validationTradeStatus');
 try{
  const s=pendingValidationScenario;if(!s?.id)throw new Error('Aucun scénario confirmé n’est sélectionné.');
  const volume=Number($('validationLot').value),mode=$('validationMode').value;
  const isMarketOrder=!String(s.order_type||'').includes('LIMIT')&&!String(s.order_type||'').includes('STOP');
  const actualFillInput=$('validationActualFill').value.trim(),actualEntryPrice=actualFillInput?Number(actualFillInput):null;
  if(isMarketOrder&&actualEntryPrice===null)throw new Error('Saisissez le prix réellement exécuté manuellement avant l’enregistrement. Le prix IA M5 ne remplace pas votre prix réel.');
  if(actualFillInput&&(!Number.isFinite(actualEntryPrice)||actualEntryPrice<=0||(s.direction==='BUY'?(actualEntryPrice<=Number(s.stop_loss)||actualEntryPrice>=Number(s.take_profits?.[0])):(actualEntryPrice>=Number(s.stop_loss)||actualEntryPrice<=Number(s.take_profits?.[0])))))throw new Error('Le prix réel saisi doit rester cohérent avec le Stop Loss et le TP1.');
  if(!Number.isFinite(volume)||volume<=0)throw new Error('Saisissez un volume positif.');
  const rawSpec=await validationContractSpec(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId||!rawSpec)return;rawSpec.actualEntryPrice=actualEntryPrice;const checked=validateContractSpec(rawSpec);
  if(!checked.ok)throw new Error(checked.error);
  checked.spec.actualEntryPrice=actualEntryPrice;
  if(volume<checked.spec.minLot||(checked.spec.maxLot!==null&&volume>checked.spec.maxLot))throw new Error('Le lot saisi dépasse les limites indiquées dans les paramètres techniques.');
  if(Math.abs(volume/checked.spec.lotStep-Math.round(volume/checked.spec.lotStep))>1e-7)throw new Error('Le lot ne respecte pas le pas de volume indiqué.');
  const count=(s.take_profits||[]).length;
  if(mode==='unique'&&Math.floor((volume/count)/checked.spec.lotStep)*checked.spec.lotStep<checked.spec.minLot)throw new Error('Le lot est trop faible pour être réparti entre les TP sélectionnés.');
  const orderType=String(s.order_type||(s.direction==='BUY'?'BUY MARKET':'SELL MARKET')).toUpperCase();const orderDetails=orderType.endsWith('STOP LIMIT')?'\nDéclenchement : '+(s.trigger_price??'—')+'\nPrix limite : '+(s.limit_price??s.entry_confirmation_price??s.entry):orderType.endsWith(' STOP')?'\nDéclenchement : '+(s.trigger_price??s.entry_confirmation_price??s.entry):orderType.endsWith(' LIMIT')?'\nPrix limite : '+(s.limit_price??s.entry_confirmation_price??s.entry):'';const approved=await confirmInApp({title:'Confirmer l’enregistrement du trade',message:s.instrument+' · '+s.direction+'\nType d’ordre : '+orderType+'\nLot total : '+volume+'\nGestion : '+(mode==='unique'?'Position unique':'Trades séparés')+'\nPrix proposé par l’IA M5 : '+(s.entry_confirmation_price??s.entry)+orderDetails+'\nPrix réel saisi : '+(isMarketOrder?(actualEntryPrice??'non renseigné — enregistrement refusé'):'non applicable avant activation')+'\nStop Loss : '+s.stop_loss+'\nObjectifs : '+(s.take_profits||[]).join(' · ')+'\n\nSuivi interne AUREVIA uniquement. AUREVIA n’exécutera aucun ordre.',confirmLabel:'Enregistrer le trade'});
  if(!approved)return;if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
  const brokerSnapshot={accountCurrency:checked.spec.accountCurrency,leverage:checked.spec.leverage};
  button.disabled=true;status.textContent='Vérification de la confirmation et enregistrement sécurisé…';
  const token=await getAnalysisAccessToken();if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(!token)throw new Error('Session expirée. Reconnectez-vous.');
  const response=await fetch('/api/scenario',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({action:'create_position',id:s.id,mode,volume,contract_spec:checked.spec,broker_snapshot:brokerSnapshot,auto_journal:$('validationAutoJournal').checked}),cache:'no-store'});
  const result=await response.json().catch(()=>({}));if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(!response.ok)throw new Error(result.error||'Enregistrement impossible.');
  status.textContent='Trade enregistré. Synchronisation du suivi des positions et du journal…';
  const restored=await restoreTradeGroupsFromSupabase(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
  if(restored.restored){mergeRestoredTradeGroups(restored.groups,restored.journal);renderPositions();renderLinkedJournal();renderJournal();}
  await refreshScenarioWatchList();if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
  status.textContent='Trade enregistré avec succès. Retrouvez-le dans « Suivi des positions ».';
  showInAppNotice('Trade confirmé et enregistré. Le suivi AUREVIA est activé.',{type:'success'});
  pendingValidationScenario=null;
  $('validationTradeNav').hidden=true;
  document.querySelector('[data-page="positions"]')?.click();
 }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId){status.textContent=error.message||'Impossible d’enregistrer ce trade.';showInAppNotice(error.message||'Impossible d’enregistrer ce trade.',{type:'error'});}}
 finally{button.disabled=false;}
}
async function refreshScenarioWatchList(){
 const ownerId=String(window.__aureviaUserId||'').trim();const host=$('scenarioWatchList');if(!host||!window.__aureviaAuthenticated||!ownerId)return;
 host.textContent='Chargement des scénarios surveillés…';
 try{
  const token=await getAnalysisAccessToken();if(!token)throw new Error('Connexion requise.');if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
  const response=await fetch('/api/scenario',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({action:'list'}),cache:'no-store'});
  const data=await response.json().catch(()=>({}));if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(!response.ok)throw new Error(data.error||'Chargement des scénarios impossible.');
  const rows=data.scenarios||[];
  if(!rows.length){host.innerHTML='<div class="empty-cell">Aucun scénario enregistré. Après confrontation de ta zone d’entrée, valide la synthèse pour lancer la surveillance.</div>';return;}
  const statusLabel={monitoring:'Suivi du scénario · attente de la zone',zone_reached:'Zone mitigée · validation M5 en cours',entry_confirmed:'Entrée confirmée',stopped:'Surveillance arrêtée',invalidated:'Scénario invalidé'};
  host.innerHTML=rows.map(s=>{
   const confirmed=s.status==='entry_confirmed'&&!s.trade_group_id&&s.lot_confirmation_expires_at&&Date.parse(s.lot_confirmation_expires_at)>Date.now();
   const already=Boolean(s.trade_group_id);
   const expires=confirmed?` · validation jusqu’à ${new Date(s.lot_confirmation_expires_at).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}`:'';
   return `<article class="scenario-watch-card"><header><strong>${escapeText(s.instrument)} · ${escapeText(s.direction)}</strong><span>${escapeText(statusLabel[s.status]||s.status)}</span></header>
    <div class="scenario-watch-levels"><span>Zone <b>${escapeText(s.entry_low)} – ${escapeText(s.entry_high)}</b></span><span>${s.status==='entry_confirmed'?'Prix proposé par l’IA M5':'Entrée indicative M15'} <b>${escapeText(s.entry_confirmation_price??s.entry)}</b></span><span>Ordre proposé <b>${escapeText(s.order_type||'—')}</b></span><span>Déclenchement <b>${escapeText(s.trigger_price??'—')}</b></span><span>Prix limite <b>${escapeText(s.limit_price??'—')}</b></span><span>Score scénario M15 <b>${Number.isInteger(s.scenario_score)?s.scenario_score+'/100':'—'}</b></span><span>Score IA M5 <b>${Number.isInteger(s.entry_confirmation_score)?s.entry_confirmation_score+'/100':'En attente'}</b></span><span>Justification M5 <b>${escapeText(s.m5_ai_reason||'En attente de la prochaine clôture M5')}</b></span><span>SL <b>${escapeText(s.stop_loss)}</b></span><span>TP <b>${(s.take_profits||[]).map(escapeText).join(' · ')}</b></span><span>Dernier prix <b>${escapeText(s.last_price??'—')}</b></span></div>
    ${already?'<p class="muted">Position déjà créée. Le suivi et le journal sont actifs.</p>':confirmed?`<div class="scenario-direct-entry"><button class="primary-btn" type="button" data-scenario-validate="${escapeText(s.id)}">Ouvrir « Validation et enregistrement du trade » →</button><small>Le lot et le mode de gestion restent à confirmer ; les paramètres techniques enregistrés sont préremplis.${expires}</small></div>`:s.status==='monitoring'||s.status==='zone_reached'?'<p class="muted">L’enregistrement sera proposé après validation effective de l’entrée par M5.</p>':'<p class="muted">Ce scénario n’est plus actif.</p>'}
   </article>`;
  }).join('');
  host.querySelectorAll('[data-scenario-validate]').forEach(button=>button.addEventListener('click',()=>{
   const scenario=rows.find(x=>x.id===button.dataset.scenarioValidate);if(scenario)openTradeValidation(scenario);
  }));
 }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId)host.textContent=error.message||'Impossible de charger les scénarios.';}
}

function renderAIScenarios(state){
  const host=$('aiScenarios'),grid=$('aiScenariosGrid');if(!host||!grid)return;
  const scenarios=state.decisionDetails?.scenarios||state.scenarios||{};
  const entries=[['BUY',scenarios.buy],['SELL',scenarios.sell]].filter(([,x])=>x&&['IDENTIFIED','WATCH'].includes(x.status));
  host.hidden=!entries.length;
  if(!entries.length){grid.innerHTML='';return;}
  const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  grid.innerHTML=entries.map(([side,x])=>`<article class="ai-scenario-card ${side.toLowerCase()}"><header><strong>${side} POTENTIEL</strong><span>${x.confidenceLabel|| (x.entryStatus==='CONFIRMED'?'ENTRÉE CONFIRMÉE':'EN ATTENTE DU DÉCLENCHEUR')}</span></header><p>${esc(x.reason)}</p><dl><div><dt>Zone à surveiller</dt><dd>${esc(x.entryZoneLow)} – ${esc(x.entryZoneHigh)}</dd></div><div><dt>Estimation IA non calibrée</dt><dd>${Number.isFinite(Number(x.probability))?esc(x.probability)+' %':'Non fournie'} · ${esc(['ESTIMATION_IA_NON_CALIBREE','NON_CALIBRÉE'].includes(x.probabilityStatus)?'non calibrée':'à vérifier')}</dd></div><div><dt>Score de confluence du scénario M15</dt><dd>${esc(x.scenarioScore??x.score??'—')} / 100</dd></div><div><dt>Type d’ordre potentiel</dt><dd>${esc(x.pendingOrderType||'À déterminer')}</dd></div><div><dt>Entrée indicative</dt><dd>${esc(x.entry)}</dd></div><div><dt>Déclenchement</dt><dd>${esc(x.triggerPrice??'—')}</dd></div><div><dt>Prix limite</dt><dd>${esc(x.limitPrice??'—')}</dd></div><div><dt>Stop Loss</dt><dd>${esc(x.stopLoss)}</dd></div><div><dt>Objectifs</dt><dd>${(x.takeProfits||[]).map(esc).join(' · ')||'—'}</dd></div></dl><section><b>Conditions d’activation</b><ul>${(x.activationConditions||[]).map(v=>`<li>${esc(v)}</li>`).join('')||'<li>Voir les confirmations de structure.</li>'}</ul></section><p><b>Raisonnement d’AUREVIA :</b> ${esc(x.humanReasoning||x.reason||'—')}</p><p><b>Estimation :</b> ${esc(x.probabilityRationale||'Estimation IA non calibrée, à confirmer sur un historique.')}</p><p><b>Logique de l’ordre :</b> ${esc(x.orderRationale||'Type proposé selon la position de la zone par rapport au dernier cours.')}</p><p><b>Déclencheur :</b> ${esc(x.entryTrigger)}</p><p><b>Invalidation :</b> ${esc(x.invalidation)}</p></article>`).join('');
}

function renderStructureAnalysis(state){
  const cards=$('structureCards'),checks=$('confluenceChecks'),patternsHost=$('patternList');
  if(!cards||!checks||!patternsHost)return;
  if(!state.analysis){cards.innerHTML='<div class="structure-card muted">'+escapeText(state.tableMessage||'Historiques OHLC indisponibles.')+'</div>';checks.innerHTML='<span class="muted">Confluence indisponible.</span>';patternsHost.innerHTML='<span class="muted">Aucune figure analysée.</span>';return;}
  let timeframeCards=['H4','H1','M30','M15'].map(tf=>{const a=state.analysis[tf];if(!a)return `<article class="structure-card muted"><div class="structure-card-head"><b>${tf}</b><span>Contexte indisponible</span></div><p>Cette unité obligatoire n’a pas fourni de données valides. L’analyse séquentielle est suspendue ; aucune décision finale ne doit être utilisée.</p></article>`;const st=a.structure,ind=a.indicators,sw=st.swings||[],high=sw.filter(x=>x.type==='high').at(-1),low=sw.filter(x=>x.type==='low').at(-1);const breaks=(st.breaks||[]).map(x=>x.type).join(' · ')||'Aucune cassure confirmée';const sweeps=(st.sweeps||[]).map(x=>x.type).join(' · ')||'Aucun sweep confirmé';return `<article class="structure-card"><div class="structure-card-head"><b>${tf}</b><span>${escapeText(st.bias||'indéterminé')}</span></div><div class="structure-metrics"><span>EMA20 <b>${ind.ema20===null?'—':Number(ind.ema20).toFixed(2)}</b></span><span>EMA50 <b>${ind.ema50===null?'—':Number(ind.ema50).toFixed(2)}</b></span><span>EMA100 <b>${ind.ema100===null?'—':Number(ind.ema100).toFixed(2)}</b></span><span>EMA200 <b>${ind.ema200===null?'—':Number(ind.ema200).toFixed(2)}</b></span><span>RSI14 <b>${ind.rsi14===null?'—':Number(ind.rsi14).toFixed(1)}</b></span><span>MACD <b>${ind.macd?Number(ind.macd.line).toFixed(3):'—'}</b></span><span>ATR14 <b>${ind.atr14===null?'—':Number(ind.atr14).toFixed(3)}</b></span><span>BB haute / basse <b>${ind.bollinger?Number(ind.bollinger.upper).toFixed(2)+' / '+Number(ind.bollinger.lower).toFixed(2):'—'}</b></span></div><p><small>Structure</small>${escapeText(breaks)}</p><p><small>Liquidité</small>${escapeText(sweeps)}</p><p><small>FVG / OB candidats</small>${(st.fvg||[]).filter(x=>!x.mitigated).length} FVG actifs · ${(st.orderBlocks||[]).filter(x=>!x.mitigated).length} OB non mitigés</p><p><small>Fibonacci 38,2 / 50 / 61,8</small>${a.fibonacci?a.fibonacci.levels.map(x=>Number(x.price).toFixed(2)).join(' · '):'Indisponible'}</p><p><small>Volume Profile fixe · POC / VAL / VAH</small>${a.volumeProfile?[a.volumeProfile.poc,a.volumeProfile.val,a.volumeProfile.vah].map(x=>Number(x).toFixed(2)).join(' · '):'Volume indisponible ou historique insuffisant'}</p><p><small>Derniers niveaux</small>H ${high?Number(high.price).toFixed(2):'—'} · L ${low?Number(low.price).toFixed(2):'—'}</p></article>`;}).join('');
  timeframeCards += `<article class="structure-card muted"><div class="structure-card-head"><b>M5</b><span>Validation après mitigation</span></div><p>Après l’arrivée du prix dans la zone et le suivi du scénario, AUREVIA analyse les bougies M5 clôturées, la structure BOS/CHoCH, les reprises de liquidité, l’impulsion, les EMA et le RSI pour valider ou refuser l’entrée.</p></article>`;
  cards.innerHTML=timeframeCards;
  checks.innerHTML=(state.scoreComponents||[]).map(x=>`<span class="confluence-item ${x.passed?'passed':'pending'}"><b>${x.passed?'✓':'○'}</b>${escapeText(x.label)}</span>`).join('')||'<span class="muted">Confluence indisponible.</span>';
  const found=(state.analysis.M30?.patterns||[]).map(p=>({tf:'M30',...p}));
  patternsHost.innerHTML=found.length?found.map(p=>`<span class="pattern-chip"><b>${escapeText(p.name)}</b><small>${p.tf} · ${escapeText(p.confirmation||'à confirmer')}</small></span>`).join(''):'<span class="muted">Aucune figure détectée sur les dernières bougies.</span>';
}
async function notifyLatestAnalysis(state,symbol){
  const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;
  const candle=state.frames?.M30?.candles?.at(-1)?.time;if(!candle)return;
  const key=`${symbol}:${candle}:${state.decision||'WAIT'}`;
  if(localStorage.getItem('aurevia_last_telegram_analysis')===key)return;
  const details=state.decisionDetails||{};
  const lines=[`AUREVIA COPILOT · ${symbol}`,`Décision : ${state.decision||'WAIT'}`,`Score de confluence : ${Number.isFinite(state.score)?state.score+'/100':'indisponible'}`,`Motif : ${details.reason||state.signalReason||'Confluence insuffisante.'}`];
  if(state.decision==='BUY'||state.decision==='SELL'){
    lines.push(`Type d'ordre : ${details.pendingOrderType||'non proposé'}`);
    if(details.entry!==null&&details.entry!==undefined)lines.push(`Entrée : ${details.entry}`);
    if(details.triggerPrice!==null&&details.triggerPrice!==undefined)lines.push(`Déclenchement : ${details.triggerPrice}`);
    if(details.limitPrice!==null&&details.limitPrice!==undefined)lines.push(`Limite : ${details.limitPrice}`);
    if(details.stopLoss!==null&&details.stopLoss!==undefined)lines.push(`Stop Loss : ${details.stopLoss}`);
    if(Array.isArray(details.takeProfits)&&details.takeProfits.length)lines.push(`Take Profits : ${details.takeProfits.join(' · ')}`);
    if(details.invalidation)lines.push(`Invalidation : ${details.invalidation}`);
  }
  const result=await sendTelegramNotification({type:state.decision==='BUY'||state.decision==='SELL'?'signal':'analysis',text:lines.join('\n')},ownerId);
  if(String(window.__aureviaUserId||'').trim()===ownerId&&(result.sent||result.reason==='disabled_by_user'))localStorage.setItem('aurevia_last_telegram_analysis',key);
}

function updateScenarioEditorMeta(){
 const text=$('scenarioFinalSummary')?.value||'';
 if($('scenarioCharCount'))$('scenarioCharCount').textContent=`${text.length.toLocaleString('fr-FR')} caractère${text.length>1?'s':''}`;
 if($('summaryMetaInstrument'))$('summaryMetaInstrument').textContent=$('myAnalysisInstrument')?.selectedOptions?.[0]?.text||selectedSymbol;
 if($('summaryMetaDirection'))$('summaryMetaDirection').textContent=$('myAnalysisDirection')?.selectedOptions?.[0]?.text||'À définir';
 if($('summaryMetaStatus'))$('summaryMetaStatus').textContent=text.trim()?'À valider':'En attente';
 if($('summaryMetaEdited'))$('summaryMetaEdited').textContent=text.trim()?new Date().toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'}):'—';
}
function saveScenarioDraft(){
 const text=$('scenarioFinalSummary')?.value||'';
 localStorage.setItem('aurevia_scenario_summary_draft',JSON.stringify({text,updatedAt:new Date().toISOString(),instrument:$('myAnalysisInstrument')?.value||selectedSymbol,direction:$('myAnalysisDirection')?.value||'WAIT'}));
 if($('scenarioDraftBadge'))$('scenarioDraftBadge').textContent='BROUILLON MODIFIÉ';updateScenarioEditorMeta();
}
function restoreScenarioDraft(){
 try{const d=JSON.parse(localStorage.getItem('aurevia_scenario_summary_draft')||'null');if(!d?.text){$('scenarioFinalSummary').value='';$('scenarioSaveStatus').textContent='Aucun brouillon local à restaurer.';if($('scenarioDraftBadge'))$('scenarioDraftBadge').textContent='BROUILLON';if($('summaryMetaInstrument'))$('summaryMetaInstrument').textContent='—';if($('summaryMetaDirection'))$('summaryMetaDirection').textContent='À définir';if($('summaryMetaStatus'))$('summaryMetaStatus').textContent='En attente';if($('summaryMetaEdited'))$('summaryMetaEdited').textContent='—';return;}$('scenarioFinalSummary').value=d.text;if(d.instrument&&$('myAnalysisInstrument'))$('myAnalysisInstrument').value=d.instrument;if(d.direction&&$('myAnalysisDirection'))$('myAnalysisDirection').value=d.direction;$('scenarioSaveStatus').textContent='Brouillon local restauré. Vérifiez les niveaux avant enregistrement.';updateScenarioEditorMeta();if($('scenarioDraftBadge'))$('scenarioDraftBadge').textContent='BROUILLON RESTAURÉ';}catch{$('scenarioSaveStatus').textContent='Impossible de restaurer le brouillon local.';}
}
function structureScenarioSummary(){
 const area=$('scenarioFinalSummary'),raw=area?.value.trim();if(!area)return;
 if(!raw)area.value=['CONTEXTE DE MARCHÉ','Tendance supérieure (H4 / H1) :','Structure principale (M15) / contextes (M30, H1, H4) :','','CONFIRMATIONS TECHNIQUES','Liquidité / BOS / CHoCH :','Indicateurs et figures :','','PLAN DU SCÉNARIO','Direction :','Zone d’entrée :','Entrée indicative :','Stop Loss :','TP1 :','TP2 :','TP3 :','','CONDITIONS ET RISQUES','Déclencheur attendu (M5 après mitigation) :','Conditions d’activation :','Invalidation :','Risques / données manquantes :','','CONCLUSION','Décision et éléments restant à confirmer :'].join('\n');
 else if(!/^CONTEXTE DE MARCHÉ/m.test(raw))area.value=`CONTEXTE DE MARCHÉ\n${raw}\n\nCONFIRMATIONS TECHNIQUES\nÀ compléter : structure principale M15 et contextes H4/H1/M30, liquidité, BOS/CHoCH et indicateurs.\n\nPLAN DU SCÉNARIO\nDirection / entrée / zone / SL / TP : vérifier les niveaux issus de l’analyse avant validation.\n\nCONDITIONS ET RISQUES\nDéclencheur M5 après mitigation : à préciser.\nInvalidation : à préciser.\nRisques et données manquantes : à préciser.\n\nCONCLUSION\nScénario conditionnel. Aucune exécution automatique.`;
 saveScenarioDraft();$('scenarioSaveStatus').textContent='Structure professionnelle insérée. Complétez les rubriques sans ajouter de niveaux non vérifiés.';
}
async function saveScenarioFromUi(source='synthesis'){
 const status=$('scenarioSaveStatus'),button=source==='ai'?$('saveAiScenarioDirect'):$('saveFinalScenario');
 const instrument=$('myAnalysisInstrument')?.value||selectedSymbol,state=instrument===selectedSymbol?getAnalysisState():null;
 const decision=state?.decision;const direction=source==='ai'&&['BUY','SELL'].includes(decision)?decision:($('myAnalysisDirection')?.value||'WAIT');
 const candidate=state?.scenarios?.[direction.toLowerCase()];let summary=$('scenarioFinalSummary')?.value?.trim()||'';
 let confrontation=null;try{confrontation=JSON.parse(localStorage.getItem('aurevia_last_confrontation')||'null')}catch{}
 const currentAnalysis=readMyAnalysis();
 const analysisFingerprint=JSON.stringify({entry:candidate?.entry??null,entryZoneLow:candidate?.entryZoneLow??null,entryZoneHigh:candidate?.entryZoneHigh??null,stopLoss:candidate?.stopLoss??null,takeProfits:candidate?.takeProfits||[],pendingOrderType:candidate?.pendingOrderType??null,triggerPrice:candidate?.triggerPrice??null,limitPrice:candidate?.limitPrice??null});
 const confrontationAge=confrontation?.at?Date.now()-Date.parse(confrontation.at):Infinity;
 if(!confrontation?.proof||!['ACCORD','PARTIEL'].includes(confrontation.verdict)||!Number.isFinite(confrontationAge)||confrontationAge<0||confrontationAge>15*60*1000||confrontation.instrument!==instrument||confrontation.direction!==direction||confrontation.analysisFingerprint!==analysisFingerprint||String(currentAnalysis.zoneLow)!==confrontation.zoneLow||String(currentAnalysis.zoneHigh)!==confrontation.zoneHigh){status.textContent='Confrontation absente, trop ancienne ou non concluante. Seuls les verdicts ACCORD et PARTIEL permettent l’enregistrement. Relancez la confrontation après toute modification de l’analyse ou de la zone.';return;}
 if(!['BUY','SELL'].includes(direction)){status.textContent='Choisissez BUY ou SELL avant d’enregistrer un scénario à surveiller.';return;}
 if(!candidate||candidate.status!=='IDENTIFIED'){status.textContent=`Aucun scénario ${direction} identifié par le moteur pour ${instrument}. Impossible d’activer une surveillance sans niveaux techniques validés.`;return;}
 const low=Number(confrontation.zoneLow),high=Number(confrontation.zoneHigh),sl=Number(candidate.stopLoss),tps=(candidate.takeProfits||[]).map(Number).filter(Number.isFinite),aiEntry=Number(candidate.entry),entry=aiEntry>=low&&aiEntry<=high?aiEntry:(low+high)/2;
 if(![entry,low,high,sl].every(v=>Number.isFinite(v)&&v>0)||low>high||!tps.length){status.textContent='Les niveaux du scénario sont incomplets. Complétez l’analyse avant de l’enregistrer.';return;}
 if((direction==='BUY'&&(sl>=low||tps.some(v=>v<=high)))||(direction==='SELL'&&(sl<=high||tps.some(v=>v>=low)))){status.textContent='La zone confrontée n’est pas cohérente avec le SL ou les TP. Corrigez la zone ou relancez l’analyse.';return;}
 if(source==='ai'&&candidate){summary=[`AUREVIA COPILOT · PROPOSITION AUREVIA M15`,`${instrument} · ${direction}`,`Zone d’entrée confrontée : ${low} – ${high}`,`Entrée indicative : ${candidate.entry}`,`Stop Loss : ${candidate.stopLoss}`,`Take Profits : ${(candidate.takeProfits||[]).join(' / ')}`,`Probabilité estimée par AUREVIA : ${candidate.probability??'non fournie'} % (non calibrée)`,`Score de confirmation : ${candidate.score??'—'}/100`,'',`Lecture du marché : ${candidate.reason||''}`,`Raisonnement : ${candidate.humanReasoning||''}`,`Conditions : ${(candidate.activationConditions||[]).join(' ; ')}`,`Déclencheur : ${candidate.entryTrigger||''}`,`Invalidation : ${candidate.invalidation||''}`].join('\n');if($('scenarioFinalSummary'))$('scenarioFinalSummary').value=summary;saveScenarioDraft();}if(!summary||summary.length<8){status.textContent='La synthèse est vide ou trop courte. Rédigez le compte rendu avant validation.';return;}
 const approved=await confirmInApp({title:'Enregistrer ce scénario ?',message:'Activer la surveillance AUREVIA pour '+instrument+' · '+direction+' ?\nZone : '+low+' – '+high+'\nEntrée indicative : '+entry+'\nStop Loss : '+sl+'\nObjectifs : '+tps.join(' · ')+'\n\nLa surveillance sera enregistrée dans votre espace AUREVIA.',confirmLabel:'Enregistrer et surveiller'});
 if(!approved)return;
 button.disabled=true;status.textContent='Validation des niveaux et enregistrement sécurisé…';
 try{const token=await getAnalysisAccessToken();if(!token)throw new Error('Connexion requise pour enregistrer et surveiller un scénario.');
  const response=await fetch('/api/scenario',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({action:'save',instrument,direction,entry_low:low,entry_high:high,entry,stop_loss:sl,take_profits:tps.slice(0,3),summary,source,confrontation_proof:confrontation.proof,order_type:candidate.pendingOrderType||null,trigger_price:candidate.triggerPrice??null,limit_price:candidate.limitPrice??null,scenario_score:candidate.scenarioScore??candidate.score??null,scenario_score_components:candidate.scenarioScoreComponents||candidate.scoreComponents||[],estimated_win_rate:candidate.probability??null,probability_status:candidate.probabilityStatus||'NON_CALIBRÉE',probability_rationale:candidate.probabilityRationale||'',confirmation_score:null,reasoning:candidate.humanReasoning||candidate.reason||''}),cache:'no-store'});
  const result=await response.json().catch(()=>({error:'Réponse serveur illisible.'}));if(!response.ok)throw new Error(result.error||'Enregistrement impossible.');
  status.textContent=`Scénario ${direction} enregistré. Surveillance AUREVIA activée. ${result.telegram?.sent?'Notification Telegram envoyée.':result.telegram?.reason==='not_connected'?'Telegram non connecté.':'Notification Telegram non envoyée.'}`;
  localStorage.removeItem('aurevia_scenario_summary_draft');if($('scenarioDraftBadge'))$('scenarioDraftBadge').textContent='ENREGISTRÉ';await refreshScenarioWatchList();showInAppNotice('Scénario '+direction+' enregistré. Surveillance AUREVIA activée.',{type:'success'});
 }catch(error){status.textContent=error.message||'Erreur lors de l’enregistrement.';showInAppNotice(error.message||'Erreur lors de l’enregistrement du scénario.',{type:'error'});}finally{button.disabled=false;}
}

function readMyAnalysis(){
  return {instrument:$('myAnalysisInstrument').value,timeframe:$('myAnalysisTf').value,direction:$('myAnalysisDirection').value,entry:$('myAnalysisEntry').value.trim(),zoneLow:$('myAnalysisZoneLow')?.value.trim()||'',zoneHigh:$('myAnalysisZoneHigh')?.value.trim()||'',orderType:$('myAnalysisOrderType')?.value||'',sl:$('myAnalysisSL').value.trim(),tp:$('myAnalysisTP').value.trim(),structure:$('myAnalysisStructure').value.trim(),reason:$('myAnalysisReason').value.trim(),invalidation:$('myAnalysisInvalidation').value.trim(),updatedAt:new Date().toISOString()};
}
function renderAnalysisHistory(){
  const host=$('analysisHistoryList');if(!host)return;
  let items=[];try{items=JSON.parse(localStorage.getItem('aurevia_analysis_history')||'[]')}catch{}
  host.innerHTML=items.length?items.slice(0,8).map(x=>`<div class="history-item"><b>${new Date(x.date).toLocaleString('fr-FR')}</b> · ${x.instrument} ${x.timeframe} · <strong>${x.userDirection}</strong> / IA : <strong>${x.aiDirection}</strong><br>${escapeText(x.summary)}</div>`).join(''):'Aucune comparaison enregistrée.';
}
function escapeText(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function saveMyAnalysis({silent=false}={}){
  const data=readMyAnalysis();
  if(!silent&&!await confirmInApp({title:'Enregistrer votre analyse personnelle ?',message:'Conserver votre analyse '+data.instrument+' · '+data.direction+' sur cet appareil ?',confirmLabel:'Enregistrer'}))return false;
  try{localStorage.setItem('aurevia_my_analysis',JSON.stringify(data));$('myAnalysisStatus').textContent='Analyse personnelle enregistrée sur cet appareil.';if(!silent)showInAppNotice('Analyse personnelle enregistrée sur cet appareil.',{type:'success'});return true;}
  catch(error){$('myAnalysisStatus').textContent='Enregistrement impossible : '+error.message;if(!silent)showInAppNotice('Enregistrement de l’analyse impossible : '+error.message,{type:'error'});return false;}
}
async function compareMyAnalysis(){
 const data=readMyAnalysis();await saveMyAnalysis({silent:true});
 const state=data.instrument===selectedSymbol?getAnalysisState():null;
 if(!state?.analysis||!state?.scenarios){$('independentAnalysisTitle').textContent='Analyse IA non disponible';$('independentAnalysisText').textContent='Lancez d’abord une analyse avec jusqu’à 500 bougies M15 clôturées et le moteur IA disponible.';$('confrontationTitle').textContent='Confrontation en attente';$('confrontationText').textContent='Aucune confrontation réalisée : données M15 ou analyse du moteur IA indisponibles.';return;}
 const candidate=state.scenarios[data.direction.toLowerCase()],aiDirection=candidate?.status==='IDENTIFIED'?data.direction:'WAIT';
 const button=$('compareMyAnalysis'),status=$('myAnalysisStatus');if(button)button.disabled=true;
 $('independentAnalysisTitle').textContent=`Analyse initiale AUREVIA · ${state.decision||'WAIT'} · ${state.score??'—'}/100`;
 $('independentAnalysisText').textContent=state.signalReason||'Analyse principale fondée sur M15.';
 $('confrontationTitle').textContent='AUREVIA confronte les deux analyses…';$('confrontationText').textContent='AUREVIA examine tes arguments, recherche les contradictions et prépare une synthèse indépendante.';
 try{
  const token=await getAnalysisAccessToken();if(!token)throw new Error('Connexion requise pour demander la confrontation.');
  const response=await fetch('/api/ai-confrontation',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({instrument:data.instrument,userAnalysis:data,analysisAttestation:state.analysisAttestation,aiAnalysis:{decision:state.decision,summary:state.decisionDetails?.reason||state.signalReason,marketReading:state.marketReading,scenarios:state.scenarios,risks:state.risks||[]}}),cache:'no-store'});
  const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'La confrontation a échoué.');
  const fingerprint=JSON.stringify({entry:candidate?.entry??null,entryZoneLow:candidate?.entryZoneLow??null,entryZoneHigh:candidate?.entryZoneHigh??null,stopLoss:candidate?.stopLoss??null,takeProfits:candidate?.takeProfits||[],pendingOrderType:candidate?.pendingOrderType??null,triggerPrice:candidate?.triggerPrice??null,limitPrice:candidate?.limitPrice??null});
  localStorage.setItem('aurevia_last_confrontation',JSON.stringify({instrument:data.instrument,direction:data.direction,zoneLow:String(data.zoneLow),zoneHigh:String(data.zoneHigh),verdict:result.verdict,analysisFingerprint:fingerprint,proof:result.confrontationProof||null,at:new Date().toISOString()}));
  const labels={ACCORD:'Accord global',DESACCORD:'Désaccord argumenté',PARTIEL:'Accord partiel',REVISION:'AUREVIA révise sa position',INSUFFISANT:'Éléments insuffisants'};
  const blocks=[`CONFRONTATION AUREVIA / TRADER · ${data.instrument} · décision chiffrée M15`,`VERDICT : ${labels[result.verdict]||result.verdict}`];
  if(result.traderContribution)blocks.push(`CE QUE TON ANALYSE APPORTE\n${result.traderContribution}`);
  if(result.agreements?.length)blocks.push(`POINTS D’ACCORD\n${result.agreements.map(x=>'• '+x).join('\n')}`);
  if(result.disagreements?.length)blocks.push(`DÉSACCORDS ET CONTRADICTIONS\n${result.disagreements.map(x=>'• '+x).join('\n')}`);
  if(result.overlooked?.length)blocks.push(`ÉLÉMENTS OUBLIÉS OU À VÉRIFIER\n${result.overlooked.map(x=>'• '+x).join('\n')}`);
  if(result.groqPosition)blocks.push(`POSITION D’AUREVIA APRÈS CONFRONTATION\n${result.groqPosition}`);
  if(result.finalConclusion)blocks.push(`SYNTHÈSE FINALE\n${result.finalConclusion}`);
  if(result.watchConditions?.length)blocks.push(`CONDITIONS À SURVEILLER\n${result.watchConditions.map(x=>'• '+x).join('\n')}`);
  if(candidate?.status==='IDENTIFIED')blocks.push(`NIVEAUX M15 INITIAUX CONSERVÉS\nZone : ${candidate.entryZoneLow} – ${candidate.entryZoneHigh} · Entrée : ${candidate.entry} · SL : ${candidate.stopLoss} · TP : ${(candidate.takeProfits||[]).join(' / ')}\nProbabilité estimée par AUREVIA : ${candidate.probability??'non fournie'} % (non calibrée).`);
  blocks.push('Les niveaux chiffrés initiaux ne sont pas modifiés par la confrontation. Si AUREVIA recommande de nouveaux niveaux, relance une analyse M15 avant de créer une surveillance. Tu peux modifier cette synthèse avant son enregistrement.');
  const summary=blocks.join('\n\n');$('confrontationTitle').textContent=labels[result.verdict]||'Confrontation AUREVIA terminée';$('confrontationText').textContent=summary;$('scenarioFinalSummary').value=summary;saveScenarioDraft();if($('scenarioDraftBadge'))$('scenarioDraftBadge').textContent='SYNTHÈSE AUREVIA · À RELIRE';
  let history=[];try{history=JSON.parse(localStorage.getItem('aurevia_analysis_history')||'[]')}catch{}history.unshift({date:new Date().toISOString(),instrument:data.instrument,timeframe:'M15',userDirection:data.direction,aiDirection,verdict:result.verdict,summary:result.finalConclusion||result.summary||summary});localStorage.setItem('aurevia_analysis_history',JSON.stringify(history.slice(0,30)));renderAnalysisHistory();
  if(status)status.textContent='Confrontation effectuée par AUREVIA. Relis et modifie la synthèse avant de l’enregistrer.';
 }catch(error){$('confrontationTitle').textContent='Confrontation non effectuée';$('confrontationText').textContent=error.message||'Erreur pendant la confrontation.';if(status)status.textContent=error.message||'Erreur du moteur IA.';}
 finally{if(button)button.disabled=false;}
}
function restoreMyAnalysis(){
  try{const d=JSON.parse(localStorage.getItem('aurevia_my_analysis')||'null');if(d){$('myAnalysisInstrument').value=d.instrument||'XAUUSD';$('myAnalysisTf').value=d.timeframe||'M15';$('myAnalysisDirection').value=d.direction||'WAIT';$('myAnalysisEntry').value=d.entry||'';if($('myAnalysisZoneLow'))$('myAnalysisZoneLow').value=d.zoneLow||'';if($('myAnalysisZoneHigh'))$('myAnalysisZoneHigh').value=d.zoneHigh||'';if($('myAnalysisOrderType'))$('myAnalysisOrderType').value=d.orderType||'';$('myAnalysisSL').value=d.sl||'';$('myAnalysisTP').value=d.tp||'';$('myAnalysisStructure').value=d.structure||'';$('myAnalysisReason').value=d.reason||'';$('myAnalysisInvalidation').value=d.invalidation||'';$('myAnalysisStatus').textContent='Dernière analyse personnelle restaurée depuis cet appareil.';}else{$('myAnalysisInstrument').value='XAUUSD';$('myAnalysisTf').value='M15';$('myAnalysisDirection').value='WAIT';$('myAnalysisEntry').value='';if($('myAnalysisZoneLow'))$('myAnalysisZoneLow').value='';if($('myAnalysisZoneHigh'))$('myAnalysisZoneHigh').value='';if($('myAnalysisOrderType'))$('myAnalysisOrderType').value='';$('myAnalysisSL').value='';$('myAnalysisTP').value='';$('myAnalysisStructure').value='';$('myAnalysisReason').value='';$('myAnalysisInvalidation').value='';$('myAnalysisStatus').textContent='Aucune analyse personnelle enregistrée sur cet appareil.';$('independentAnalysisTitle').textContent='En attente de comparaison';$('independentAnalysisText').textContent='L’analyse indépendante s’appuiera sur les données réellement disponibles pour l’instrument sélectionné. Le graphique TradingView affiché dans cette page n’est pas automatiquement lu par le moteur.';$('confrontationTitle').textContent='Aucune confrontation effectuée';$('confrontationText').textContent='Après ton analyse personnelle, AUREVIA examinera les deux raisonnements, explicitera ses accords et désaccords et rédigera une synthèse que tu pourras modifier.';}}catch{}
  renderAnalysisHistory();
}

async function loadServiceStatus(){
  const labels={ai:['serviceAI','Moteur IA AUREVIA'],marketData:['serviceMarketData','Données Twelve Data'],supabase:['serviceSupabase','Supabase serveur'],telegram:['serviceTelegram','Notifications Telegram']};
  try{const token=await getAnalysisAccessToken();if(!token)throw new Error('Connexion requise.');const response=await fetch('/api/service-status',{headers:{authorization:`Bearer ${token}`},cache:'no-store'});if(!response.ok)throw new Error('Statut serveur indisponible.');const data=await response.json();for(const [key,[id,label]] of Object.entries(labels)){const el=$(id);const service=data.services?.[key]||{},configured=Boolean(service.configured);let text=`${label} : ${configured?'configuré côté serveur':'non configuré côté serveur'}`;if(key==='tradeMonitor'&&service.schemaReady===false&&service.missingColumns?.length){text=`Surveillance indisponible · migration Supabase requise : ${service.missingColumns.join(', ')}`;}if(key==='ai'&&configured){const providers=(service.providers||[]).map(x=>x.name).filter(Boolean);const m5=service.m5ConsensusConfigured?'configuration M5 complète (3 IA configurées)':`configuration M5 incomplète${service.m5MissingProviders?.length?' · manque '+service.m5MissingProviders.join(', '):''}`;text+=` · ${providers.join(', ')||'fournisseurs non identifiés'} · ${m5}`;}if(el){el.textContent=text;el.dataset.state=configured?'ready':'missing';}const adminId={ai:'adminServiceAI',marketData:'adminServiceMarketData',supabase:'adminServiceSupabase',telegram:'adminServiceTelegram'}[key];if($(adminId))$(adminId).textContent=text;}}
  catch{for(const [key,[id,label]] of Object.entries(labels)){const text=`${label} : statut indisponible (vérification au prochain accès)`;if($(id))$(id).textContent=text;const adminId={ai:'adminServiceAI',marketData:'adminServiceMarketData',supabase:'adminServiceSupabase',telegram:'adminServiceTelegram'}[key];if($(adminId))$(adminId).textContent=text;}}
}


async function adminRequest(payload=null,query=''){
 const token=await getAnalysisAccessToken();if(!token)throw new Error('Connectez-vous pour continuer.');
 const response=await fetch('/api/admin'+query,{method:payload?'POST':'GET',headers:{authorization:`Bearer ${token}`,...(payload?{'content-type':'application/json'}:{})},body:payload?JSON.stringify(payload):undefined,cache:'no-store'});
 const data=await response.json().catch(()=>({error:'Réponse serveur illisible.'}));
 if(!response.ok){const error=new Error(data.error||'Action administrateur impossible.');error.status=response.status;error.code=data.code||null;throw error;}
 return data;
}
function renderAdminUsers(users){
 const host=$('adminUsersRows');if(!host)return;
 host.innerHTML=(users||[]).length?users.map(u=>{
  const suspended=Boolean(u.banned_until&&new Date(u.banned_until)>new Date());
  const online=Boolean(u.online),active=Boolean(u.session_active);
  const lastSeen=u.last_seen?new Date(u.last_seen).toLocaleString():'—';
  const sessionLabel=active?'Session active':'Aucune session active';
  return `<tr><td>${escapeText(u.display_name||u.email||u.id)}<small>${escapeText(u.email||'')}</small></td><td>${u.created_at?new Date(u.created_at).toLocaleDateString():'—'}</td><td>${u.last_sign_in_at?new Date(u.last_sign_in_at).toLocaleString():'Jamais'}</td><td>${escapeText(lastSeen)}${u.user_agent?`<small>${escapeText(u.user_agent.slice(0,90))}</small>`:''}</td><td><span class="admin-state ${online?'is-online':'is-offline'}">${online?'En ligne':'Hors ligne'}</span><small>${escapeText(sessionLabel)}</small></td><td>${u.role==='admin'?'Administrateur':'Utilisateur'}</td><td><div class="table-actions">${suspended?`<button class="small-btn" data-admin-action="activate" data-user="${u.id}">Réactiver</button>`:`<button class="small-btn" data-admin-action="suspend" data-user="${u.id}">Suspendre</button>`}${active?`<button class="small-btn" data-admin-action="revoke_session" data-user="${u.id}">Déconnecter</button>`:''}<button class="small-btn danger-btn" data-admin-action="delete_user" data-user="${u.id}" data-email="${escapeText(u.email||'')}">Suppression standard</button><button class="small-btn danger-btn" data-admin-action="permanent_delete_user" data-user="${u.id}" data-email="${escapeText(u.email||'')}">Suppression définitive + blocage e-mail</button></div></td></tr>`;
 }).join(''):'<tr><td colspan="7" class="empty-cell">Aucun compte correspondant.</td></tr>';
 host.querySelectorAll('[data-admin-action]').forEach(btn=>btn.addEventListener('click',async()=>{
  const action=btn.dataset.adminAction,user_id=btn.dataset.user,email=btn.dataset.email||'';
  const permanent=action==='permanent_delete_user';
   const confirmation=permanent?'SUPPRIMER DÉFINITIVEMENT':null;
  const message=action==='delete_user'?`Supprimer le compte ${email||user_id} et ses données AUREVIA ? L’adresse e-mail pourra être utilisée pour créer un nouveau compte ultérieurement.`:permanent?`SUPPRESSION DÉFINITIVE : le compte ${email||user_id} et ses données seront supprimés. Une empreinte cryptographique de son e-mail sera conservée pour interdire toute nouvelle inscription avec cette adresse. Cette interdiction ne pourra pas être annulée depuis la console.`:action==='revoke_session'?`Déconnecter à distance ${email||user_id} ? La session sera refusée lors du prochain contrôle.`:`Confirmer l’action « ${action} » pour ${email||user_id} ?`;
  if(permanent){
   if(!await confirmInApp({title:'Suppression définitive et blocage e-mail',message,phrase:'SUPPRIMER DÉFINITIVEMENT',confirmLabel:'Bloquer et supprimer',danger:true}))return;
  }else if(!await confirmInApp({title:'Confirmer l’action administrateur',message,confirmLabel:'Confirmer',danger:action==='delete_user'}))return;
  btn.disabled=true;
  try{await adminRequest({action,user_id,...(permanent?{confirmation}:{})});showInAppNotice(({activate:'Compte réactivé.',suspend:'Compte suspendu.',revoke_session:'Session utilisateur révoquée.',delete_user:'Compte supprimé. Son adresse peut être réutilisée.',permanent_delete_user:'Compte supprimé et adresse e-mail définitivement bloquée.'})[action]||'Action administrateur effectuée.',{type:'success'});await loadAdminConsole(adminPage,adminSearchValue);}
  catch(error){showInAppNotice(error.message,{type:'error'});btn.disabled=false;}
 }));
}
function renderAdminAnnouncements(items){
 const host=$('adminAnnouncementsRows');if(!host)return;
 host.innerHTML=items?.length?items.map(a=>{
  const expired=Boolean(a.ends_at&&new Date(a.ends_at)<=new Date());
  const status=expired?'Expirée':a.is_published?'Publiée':'Brouillon';
  return `<tr><td>${escapeText(a.title)}</td><td>${escapeText(a.category)}</td><td>${status}</td><td>${a.ends_at?new Date(a.ends_at).toLocaleString():'Sans expiration'}</td><td><div class="table-actions"><button class="small-btn" data-announcement-toggle="${a.id}" data-published="${a.is_published?'true':'false'}">${a.is_published?'Dépublier':'Publier'}</button>${!expired?`<button class="small-btn" data-announcement-expire="${a.id}">Expirer</button>`:''}</div></td></tr>`;
 }).join(''):'<tr><td colspan="5" class="empty-cell">Aucune annonce.</td></tr>';
 host.querySelectorAll('[data-announcement-toggle]').forEach(btn=>btn.addEventListener('click',async()=>{const publish=btn.dataset.published!=='true';if(!await confirmInApp({title:publish?'Publier cette annonce ?':'Dépublier cette annonce ?',message:publish?'Cette annonce deviendra visible pour son audience.':'Cette annonce ne sera plus visible pour son audience.',confirmLabel:publish?'Publier':'Dépublier'}))return;btn.disabled=true;try{const result=await adminRequest({action:'announcement_publish',announcement_id:btn.dataset.announcementToggle,is_published:publish});showInAppNotice(publish?'Annonce publiée.':'Annonce dépubliée.',{type:'success'});if(result.telegram?.status==='sent'||result.telegram?.status==='partial'||result.telegram?.status==='failed'){const status=$('adminAnnouncementStatus');if(status)status.textContent=`Diffusion Telegram : ${result.telegram.sent||0} envoyé(s), ${result.telegram.failed||0} échec(s).`;}await loadAdminConsole(adminPage,adminSearchValue);}catch(error){showInAppNotice(error.message);btn.disabled=false;}}));
 host.querySelectorAll('[data-announcement-expire]').forEach(btn=>btn.addEventListener('click',async()=>{if(!await confirmInApp({title:'Expirer cette annonce ?',message:'Expirer immédiatement cette annonce globale ?',confirmLabel:'Expirer',danger:true}))return;btn.disabled=true;try{await adminRequest({action:'announcement_expire',announcement_id:btn.dataset.announcementExpire});showInAppNotice('Annonce expirée.',{type:'success'});await loadAdminConsole(adminPage,adminSearchValue);}catch(error){showInAppNotice(error.message);btn.disabled=false;}}));
}
function renderAdminAudit(items){const host=$('adminAuditRows');if(!host)return;host.innerHTML=items?.length?items.map(a=>`<tr><td>${a.created_at?new Date(a.created_at).toLocaleString():'—'}</td><td>${escapeText(a.action)}</td><td>${escapeText(a.actor_id||'—')}</td><td>${escapeText(a.target_user_id||'—')}</td><td>${escapeText(JSON.stringify(a.details||{}))}</td></tr>`).join(''):'<tr><td colspan="5" class="empty-cell">Aucune action enregistrée.</td></tr>';}
let adminUsersCache=[],adminPage=1,adminHasMore=false,adminSearchValue='',adminSearchTimer=null;
const adminSelectedAnnouncementRecipients=new Map();
function renderAnnouncementRecipientPicker(){
 const audience=$('adminAnnouncementAudience'),wrap=$('adminAnnouncementRecipientsWrap'),picker=$('adminAnnouncementRecipients'),help=$('adminAnnouncementRecipientsHelp');
 if(!audience||!wrap||!picker)return;
 const targeted=audience.value==='selected';wrap.hidden=!targeted;
 if(!targeted){picker.disabled=true;if(help)help.textContent='L’annonce sera visible par tous les utilisateurs.';return;}
 picker.disabled=false;
 const current=new Map((adminUsersCache||[]).map(user=>[String(user.id),user]));
 picker.innerHTML=[...current.entries()].map(([id,user])=>`<option value="${escapeText(id)}">${escapeText(user.display_name||user.email||id)}${user.email&&user.display_name?` · ${escapeText(user.email)}`:''}</option>`).join('');
 for(const option of picker.options)option.selected=adminSelectedAnnouncementRecipients.has(option.value);
 if(help)help.textContent=`${adminSelectedAnnouncementRecipients.size} destinataire(s) sélectionné(s) · ${adminUsersCache.length} compte(s) affiché(s). Utilisez la recherche ou la pagination des comptes pour ajouter d’autres utilisateurs. Maximum : 100.`;
}
async function loadAdminConsole(page=adminPage,search=adminSearchValue){
 try{
  adminPage=Math.max(1,page);adminSearchValue=String(search||'').trim();
  const query=new URLSearchParams({page:String(adminPage)});if(adminSearchValue)query.set('q',adminSearchValue);
  const data=await adminRequest(null,`?${query.toString()}`);
  adminHasMore=Boolean(data.pagination?.has_more);$('adminUsersPage').textContent=`Page ${adminPage} · ${data.pagination?.total??0} compte(s)`;$('adminUsersPrev').disabled=adminPage<=1;$('adminUsersNext').disabled=!adminHasMore;
  $('adminUnlocked')?.removeAttribute('hidden');$('adminAiDiagnosticsPanel')?.removeAttribute('hidden');$('adminLicensesPanel')?.removeAttribute('hidden');$('adminUsersPanel')?.removeAttribute('hidden');$('adminAnnouncementsPanel')?.removeAttribute('hidden');$('adminAuditPanel')?.removeAttribute('hidden');
  const stats=data.stats||{};$('adminStatProfiles').textContent=stats.profiles??'—';$('adminStatOnline').textContent=stats.users_online??'—';$('adminStatSessions').textContent=stats.active_sessions??'—';$('adminStatSuspended').textContent=stats.suspended??'—';$('adminStatBlockedEmails').textContent=stats.blocked_emails??'—';$('adminStatTrades').textContent=stats.trading_journal??'—';$('adminStatPositions').textContent=stats.trading_position_groups??'—';$('adminStatTelegram').textContent=stats.telegram_connections??'—';
  adminUsersCache=data.users||[];renderAdminUsers(adminUsersCache);renderAnnouncementRecipientPicker();renderAdminAnnouncements(data.announcements||[]);renderAdminAudit(data.auditLog||[]);loadServiceStatus();
 }catch(error){
  $('adminUnlocked')?.setAttribute('hidden','');$('adminAiDiagnosticsPanel')?.setAttribute('hidden','');$('adminLicensesPanel')?.setAttribute('hidden','');$('adminUsersPanel')?.setAttribute('hidden','');$('adminAnnouncementsPanel')?.setAttribute('hidden','');$('adminAuditPanel')?.setAttribute('hidden','');
  if(error.status===403||error.status===409){window.__aureviaAdminVerified=false;document.querySelector('[data-page="admin"]')?.setAttribute('hidden','');$('page-admin')?.setAttribute('hidden','');if(location.hash==='#admin')history.replaceState(null,'','#accueil');}
  if($('adminUsersNote'))$('adminUsersNote').textContent=error.message;
 }
}

let activeRiskBrokerSpec=null;
async function applyRiskBrokerProfile(instrument,ownerId){
 const spec=await loadBrokerSettings(instrument,ownerId);
 if(String(window.__aureviaUserId||'').trim()!==ownerId)throw new Error('Le compte actif a changé. Rechargez la page.');
 if(!spec)throw new Error('Aucune spécification broker enregistrée pour '+instrument+'. Configurez-la dans Paramètres avant de calculer le risque.');
 const unit=spec.calculationType==='contract'?Number(spec.contractSize):spec.calculationType==='point'?Number(spec.pointValue)/Number(spec.pointSize):Number(spec.tickValue)/Number(spec.tickSize);
 if(!Number.isFinite(unit)||unit<=0)throw new Error('La fiche broker de '+instrument+' est incomplète : vérifiez la taille du contrat ou les valeurs de point/tick.');
 if(!Number.isFinite(Number(spec.minLot))||Number(spec.minLot)<=0||!Number.isFinite(Number(spec.lotStep))||Number(spec.lotStep)<=0)throw new Error('Les limites de volume du profil broker sont invalides.');
 activeRiskBrokerSpec={...spec,unitValuePerLot:unit};
 $('unitValue').value=String(unit);$('riskMinLot').value=String(spec.minLot);$('riskLotStep').value=String(spec.lotStep);$('riskMaxLot').value=spec.maxLot??'';$('riskLeverage').value=spec.leverage??'';
 const status=$('riskBrokerProfileStatus');if(status)status.textContent='Profil broker chargé : '+instrument+' · '+spec.calculationType+' · levier '+(spec.leverage||'non défini')+'.';
 return activeRiskBrokerSpec;
}
function readPositionContractSpec(){
  return {
    accountCurrency:accountCurrency||'', leverage:$('posLeverage').value.trim()?Number($('posLeverage').value):null,
    calculationType:$('posCalculationType').value, contractSize:$('posContract').value.trim()?Number($('posContract').value):null,
    quoteToAccount:1,
    pointSize:$('posPointSize').value.trim()?Number($('posPointSize').value):null, pointValue:$('posPointValue').value.trim()?Number($('posPointValue').value):null,
    tickSize:$('posTickSize').value.trim()?Number($('posTickSize').value):null, tickValue:$('posTickValue').value.trim()?Number($('posTickValue').value):null,
    minLot:Number($('posMinLot').value), lotStep:Number($('posLotStep').value), maxLot:$('posMaxLot').value.trim()?Number($('posMaxLot').value):null,
    feesPerLot:Number($('posFees').value||0)
  };
}
async function applyBrokerProfileToPosition(instrument,ownerId){
 const saved=await loadBrokerSettings(instrument,ownerId);
 if(String(window.__aureviaUserId||'').trim()!==ownerId)throw new Error('Le compte actif a changé. Rechargez la page.');
 if(!saved)throw new Error('Aucune spécification broker enregistrée pour '+instrument+'. Ouvrez Paramètres → Spécifications de trading et enregistrez ce profil avant de créer la position.');
 const set=(id,value)=>{const el=$(id);if(el)el.value=value??'';};
 set('posLeverage',saved.leverage);set('posCalculationType',saved.calculationType||'contract');
 set('posMinLot',saved.minLot??0.01);set('posLotStep',saved.lotStep??0.01);set('posMaxLot',saved.maxLot);
 set('posContract',saved.contractSize);set('posPointSize',saved.pointSize);set('posPointValue',saved.pointValue);
 set('posTickSize',saved.tickSize);set('posTickValue',saved.tickValue);set('posFees',saved.feesPerLot??0);
 updatePositionCalculationFields();
 return readPositionContractSpec();
}
function updatePositionCalculationFields(){
  const type=$('posCalculationType')?.value||'contract';
  document.querySelectorAll('[data-contract-field]').forEach(field=>{field.hidden=field.dataset.contractField!==type;});
}
function bindPositionContractFields(){ $('posCalculationType')?.addEventListener('change',updatePositionCalculationFields);updatePositionCalculationFields(); }

async function refreshTelegramHomeNotice(){
  const ownerId=String(window.__aureviaUserId||'').trim();const notice=$('telegramHomeNotice');if(!notice||!ownerId)return;
  if(!window.__aureviaAuthenticated){notice.hidden=true;return;}
  try{
    const prefs=await loadTelegramPreferences(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
    notice.hidden=Boolean(prefs?.chat_id);
    notice.dataset.state=prefs?.chat_id?'connected':'disconnected';
  }catch(error){
    if(String(window.__aureviaUserId||'').trim()!==ownerId)return;notice.hidden=false;notice.dataset.state='unknown';
    const copy=notice.querySelector('.telegram-home-copy p');
    if(copy)copy.textContent='La liaison Telegram n’a pas pu être vérifiée. Ouvrez cette section pour vérifier votre connexion et activer les notifications.';
  }
}
async function loadTelegramUi(){const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;try{const prefs=await loadTelegramPreferences(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;const status=$('telegramConnectionStatus');if(!prefs){status.textContent='Connectez-vous dans Paramètres & profil pour associer Telegram.';$('saveTelegramPrefs').disabled=true;$('sendTelegramTest').disabled=true;return;}status.textContent=prefs.chat_id?'Compte Telegram associé.':'Compte Telegram non associé.';$('unlinkTelegramAccount').disabled=!prefs.chat_id;$('notifyAll').checked=Boolean(prefs.notify_all_analyses);$('notifySignals').checked=Boolean(prefs.notify_validated_signals);$('notifyEconomic').checked=Boolean(prefs.notify_economic_announcements);$('notifyProductAnnouncements').checked=Boolean(prefs.notify_product_announcements);$('saveTelegramPrefs').disabled=!prefs.chat_id;$('sendTelegramTest').disabled=!prefs.chat_id;}catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId)$('telegramConnectionStatus').textContent=error.message;}}
function renderJournalStats(){
  const manual=loadJournalTrades(),linked=loadLinkedJournal();
  const closedLinked=linked.filter(x=>x.status==='CLOSED');
  const wins=manual.filter(x=>Number(x.result)>0).length+closedLinked.filter(x=>Number(x.realizedPnl)>0).length;
  const losses=manual.filter(x=>Number(x.result)<0).length+closedLinked.filter(x=>Number(x.realizedPnl)<0).length;
  const closedCount=manual.length+closedLinked.length;
  const totalCount=manual.length+linked.length;
  const net=manual.reduce((sum,x)=>sum+Number(x.result||0),0)+linked.reduce((sum,x)=>sum+Number(x.realizedPnl||0),0);
  $('journalCount').textContent=totalCount;$('journalWins').textContent=wins;$('journalLosses').textContent=losses;$('journalWinRate').textContent=closedCount?`${(wins/closedCount*100).toFixed(1)} %`:'—';$('journalNet').textContent=net.toFixed(2);
}

function formatTradeDateTime(value){if(!value)return '—';const date=new Date(value);if(Number.isNaN(date.getTime()))return '—';return new Intl.DateTimeFormat('fr-FR',{timeZone:'Africa/Ouagadougou',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(date);}

function renderLinkedJournal(){const host=$('linkedJournalRows');if(!host)return;const rows=loadLinkedJournal();host.innerHTML=rows.length?rows.map(r=>`<tr><td>${formatTradeDateTime(r.createdAt)}</td><td>${escapeText(r.instrument)}</td><td>${r.mode==='unique'?'Position unique':'Trades séparés'}</td><td>${r.direction}</td><td>${escapeText(r.tpLabel||`${r.childIds?.length||0} TP`)}${r.lot?` · ${Number(r.lot).toFixed(2)} lot` : ''}</td><td>${Number(r.realizedPnl||0).toFixed(2)}</td><td>${r.status==='PENDING'?'EN ATTENTE':r.status==='OPEN'?'OUVERTE':'CLÔTURÉE'}</td><td><button class="small-btn" data-delete-linked-journal="${escapeText(r.cloudId||r.id)}" data-local-journal-id="${escapeText(r.id)}" data-group-id="${escapeText(r.groupId||'')}" data-child-id="${escapeText(r.childId||'')}">Supprimer du journal</button></td></tr>`).join(''):'<tr><td colspan="8" class="empty-cell">Aucune fiche liée.</td></tr>';renderJournalStats(); }
function renderPositions(){
  const host=$('positionRows');if(!host)return;
  const groups=loadTradeGroups();$('positionCount').textContent=`${groups.length} groupe(s)`;
  const rows=groups.flatMap(g=>g.children.map(c=>({g,c})));
  host.innerHTML=rows.length?rows.map(({g,c})=>{
    const volume=c.status==='CLOSED'?0:Number(c.remainingLot||0);
    const margin=calculateEstimatedMargin({entry:c.entry,volume,contractSpec:g.contractSpec});
    const currency=g.contractSpec?.accountCurrency||'';
    const marginLabel=margin===null?'Indisponible':`${margin.toFixed(2)} ${escapeText(currency)}`;
    const closeButton=c.status==='OPEN'? `<button class="small-btn" data-close-child="${c.id}">${g.mode==='unique'?'Clôturer ce lot':'Clôturer'}</button>`:'';
    const actionButtons=g.mode==='separate'
      ? `${closeButton}${['OPEN','PENDING'].includes(c.status)&&!(c.closes||[]).length? ` <button class="small-btn" data-edit-child="${c.id}">Modifier</button>`:''}${c.status==='PENDING'&&!(c.closes||[]).length? ` <button class="small-btn danger" data-delete-pending-child="${c.id}">Supprimer</button>`:''}${c.status==='CLOSED'&&Number(c.remainingLot)<=1e-8&&(c.closes||[]).length? ` <button class="small-btn" data-delete-child="${c.id}">Retirer du suivi</button>`:''}`
      : `${closeButton}${g.children.at(-1)?.id===c.id&&g.status==='OPEN'? ` <button class="small-btn" data-edit-group="${g.id}">Modifier la position</button>`:''}${g.children.at(-1)?.id===c.id&&g.children.every(child=>child.status==='PENDING')? `<button class="small-btn danger" data-delete-pending-group="${g.id}">Supprimer la position en attente</button>`:''}${g.children.at(-1)?.id===c.id&&g.status==='CLOSED'? `<button class="small-btn" data-delete-closed-group="${g.id}">Retirer du suivi</button>`:''}`;
    return `<tr><td>${formatTradeDateTime(g.createdAt||c.createdAt)}</td><td>${escapeText(g.instrument)}</td><td>${g.mode==='unique'?'Position unique':'Trades séparés'}</td><td>${c.direction}</td><td>${escapeText(c.tpLabel)} · ${Number(c.takeProfit)}</td><td>${Number(c.initialLot).toFixed(2)}</td><td>${Number(c.remainingLot).toFixed(2)}</td><td>${marginLabel}</td><td class="${c.realizedPnl>=0?'good':'bad'}">${Number(c.realizedPnl).toFixed(2)} ${escapeText(currency)}</td><td>${c.status==='PENDING'?'EN ATTENTE':c.status==='OPEN'?'OUVERTE':'CLÔTURÉE'}</td><td>${actionButtons||'—'}</td></tr>`;
  }).join('') :'<tr><td colspan="11" class="empty-cell">Aucune position enregistrée.</td></tr>';
  renderLinkedJournal();
  host.querySelectorAll('[data-edit-group]').forEach(btn=>btn.addEventListener('click',()=>{const group=groups.find(g=>g.id===btn.dataset.editGroup);if(!group)return;$('editGroupId').value=group.id;$('editChildId').value='';$('editEntry').value=group.children[0].entry;$('editSL').value=group.children[0].stopLoss;[1,2,3].forEach(i=>{const child=group.children[i-1],wrap=$(`editTP${i}Wrap`);if(wrap)wrap.hidden=!child;if(child)$(`editTP${i}`).value=child.takeProfit;});$('editPositionDialog').showModal();}));
  host.querySelectorAll('[data-edit-child]').forEach(btn=>btn.addEventListener('click',()=>{const group=groups.find(g=>g.children.some(c=>c.id===btn.dataset.editChild));const child=group?.children.find(c=>c.id===btn.dataset.editChild);if(!group||!child)return;$('editGroupId').value=group.id;$('editChildId').value=child.id;$('editEntry').value=child.entry;$('editSL').value=child.stopLoss;$('editTP1').value=child.takeProfit;[2,3].forEach(i=>{const wrap=$(`editTP${i}Wrap`);if(wrap)wrap.hidden=true;});$('editPositionDialog').showModal();}));
     host.querySelectorAll('[data-delete-pending-child]').forEach(btn=>btn.addEventListener('click',async()=>{const childId=btn.dataset.deletePendingChild,group=groups.find(g=>g.children.some(c=>c.id===childId));const child=group?.children.find(c=>c.id===childId);if(!group||!child||child.status!=='PENDING'||group.mode!=='separate')return;if(!await confirmInApp({title:'Supprimer ce trade en attente ?',message:`${group.instrument} · ${child.tpLabel}\nCe trade sera supprimé du suivi ET sa fiche liée sera supprimée du journal de trading. Les autres trades du groupe resteront inchangés.`,confirmLabel:'Supprimer le trade',danger:true}))return;try{const cloud=await deletePendingTradeFromSupabase(group.id,childId);if(!cloud.synced&&cloud.reason!=='not_found')throw new Error('Connectez-vous pour confirmer la suppression cloud.');deletePendingSeparateTradeChild(group.id,childId);renderPositions();renderJournal();showInAppNotice('Trade en attente et fiche journal supprimés.',{type:'success'});}catch(error){showInAppNotice('Suppression impossible : '+error.message,{type:'error'});}}));
   host.querySelectorAll('[data-delete-pending-group]').forEach(btn=>btn.addEventListener('click',async()=>{const groupId=btn.dataset.deletePendingGroup,group=groups.find(g=>g.id===groupId);if(!group||group.mode!=='unique'||!group.children.length||!group.children.every(child=>child.status==='PENDING'))return;if(!await confirmInApp({title:'Supprimer cette position en attente ?',message:`${group.instrument} · Position unique\nTous les trades de cette position seront supprimés du suivi et l’unique fiche liée sera supprimée du journal de trading.`,confirmLabel:'Supprimer la position',danger:true}))return;try{const cloud=await deletePendingTradeFromSupabase(groupId);if(!cloud.synced&&cloud.reason!=='not_found')throw new Error('Connectez-vous pour confirmer la suppression cloud.');deletePendingTradeGroup(groupId);renderPositions();renderJournal();showInAppNotice('Position en attente et fiche journal supprimées.',{type:'success'});}catch(error){showInAppNotice('Suppression impossible : '+error.message,{type:'error'});}}));
   host.querySelectorAll('[data-delete-child]').forEach(btn=>btn.addEventListener('click',async()=>{const childId=btn.dataset.deleteChild,group=groups.find(g=>g.children.some(c=>c.id===childId));const child=group?.children.find(c=>c.id===childId);if(!group||!child)return;if(child.status!=='CLOSED'||Number(child.remainingLot)>1e-8||!(child.closes||[]).length){showInAppNotice('Ce trade doit être entièrement clôturé avant son retrait du suivi.',{type:'error'});return;}if(!await confirmInApp({title:'Retirer ce trade clôturé du suivi ?',message:`${group.instrument} · ${child.tpLabel}\nCe trade sera retiré du suivi. Sa fiche du journal de trading sera conservée.`,confirmLabel:'Retirer du suivi',danger:true}))return;try{const cloud=await deleteTradePositionFromSupabase(group.id,childId);if(!cloud.synced&&cloud.reason!=='not_found')throw new Error('Connectez-vous pour confirmer le retrait cloud.');deleteSeparateTradeChild(group.id,childId);renderPositions();showInAppNotice('Trade retiré du suivi. La fiche du journal de trading est conservée.',{type:'success'});}catch(error){showInAppNotice('Retrait impossible : '+error.message,{type:'error'});}}));
  host.querySelectorAll('[data-delete-unique-group]').forEach(btn=>btn.addEventListener('click',()=>{showInAppNotice('Une position unique doit être entièrement clôturée avant de pouvoir être retirée du suivi.',{type:'error'});}));
  host.querySelectorAll('[data-delete-closed-group]').forEach(btn=>btn.addEventListener('click',async()=>{const groupId=btn.dataset.deleteClosedGroup;if(!await confirmInApp({title:'Supprimer cette position ?',message:'Retirer cette position clôturée du suivi ? Son historique dans le journal de trading sera conservé.',confirmLabel:'Retirer du suivi',danger:true}))return;try{const cloud=await deleteClosedTradeGroupFromSupabase(groupId);if(!cloud.synced&&cloud.reason!=='not_found')throw new Error('Connectez-vous pour confirmer la suppression côté cloud.');}catch(error){showInAppNotice(`Suppression cloud impossible : ${error.message}`);return;}try{deleteClosedTradeGroup(groupId);renderPositions();renderJournal();showInAppNotice('Position clôturée retirée du suivi. Le journal de trading est conservé.',{type:'success'});}catch(error){showInAppNotice(error.message);}}));
  host.querySelectorAll('[data-close-child]').forEach(btn=>btn.addEventListener('click',()=>closeChildAtCurrentQuote(btn.dataset.closeChild,btn)));
}
async function refreshDxyOverview(){
 const host=$('dxyQuoteOverview');if(!host)return;host.textContent='Récupération de la cotation Dollar Index…';
 try{
  const token=await getAnalysisAccessToken();if(!token)throw new Error('Session requise.');
  const response=await fetch('/api/macro-context?instrument=XAUUSD',{headers:{authorization:'Bearer '+token},cache:'no-store'});
  const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Contexte DXY indisponible.');
  const dxy=data.dxy||{};host.replaceChildren();
  const add=(label,value)=>{const item=document.createElement('div');item.className='dxy-metric';const b=document.createElement('b');b.textContent=label;const span=document.createElement('span');span.textContent=value;item.append(b,span);host.append(item);};
  if(!dxy.available){add('Dollar Index','Non disponible');add('État',dxy.notice||'Aucune cotation vérifiée.');return;}
  add('Dollar Index',Number(dxy.price).toLocaleString('fr-FR',{minimumFractionDigits:3,maximumFractionDigits:3}));
  add('Source',dxy.source||'Source non précisée');
  add('Dernière cotation',dxy.asOf?new Date(dxy.asOf).toLocaleString('fr-FR'):'Horodatage absent');
  add('Exploitation IA',dxy.usableForDirectionalBias?'Utilisable avec pondération':'Non exploitable · biais neutralisé');
  if(dxy.change!==null&&dxy.change!==undefined)add('Variation',Number(dxy.change).toLocaleString('fr-FR',{maximumFractionDigits:3}));
  if(dxy.percentChange!==null&&dxy.percentChange!==undefined)add('Variation %',Number(dxy.percentChange).toLocaleString('fr-FR',{maximumFractionDigits:3})+' %');
  const note=document.createElement('p');note.className='footnote';note.textContent=dxy.notice||data.notice||'Le DXY reste un contexte secondaire et ne déclenche jamais seul un scénario.';host.append(note);
 }catch(error){host.textContent='Cotation DXY non disponible : '+error.message;}
}
window.addEventListener('aurevia:dxyrefresh',refreshDxyOverview);
function mountStandaloneDxy(){
 const host=$('dxyStandalone');if(!host)return;
 // Toujours reconstruire le widget avec le symbole explicite : aucun symbole par défaut AAPL.
 host.dataset.loaded='1';
 const frame=document.createElement('iframe');
 frame.title='Graphique Dollar Index DXY — TradingView';
 frame.loading='lazy';frame.referrerPolicy='no-referrer-when-downgrade';
 frame.style.width='100%';frame.style.height='min(720px,78vh)';frame.style.minHeight='520px';frame.style.border='0';frame.allow='fullscreen';
 frame.src='https://www.tradingview.com/widgetembed/?frameElementId=aurevia_dxy_chart&symbol=TVC%3ADXY&interval=60&hidesidetoolbar=0&symboledit=0&saveimage=0&toolbarbg=0b0910&studies=%5B%5D&theme=dark&style=1&timezone=Etc%2FUTC&withdateranges=1&locale=fr';
 host.replaceChildren(frame);
}
async function createPositionFromForm(){
  const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;
  const tps=[1,2,3].map(i=>({label:`TP${i}`,price:Number($(`posTP${i}`).value)})).filter(x=>Number.isFinite(x.price)&&x.price>0);
  try{
    if(!accountCurrency)throw new Error('Renseignez d’abord la devise de votre compte dans Paramètres → Devise du compte.');
    const approved=await confirmInApp({title:'Confirmer la création de cette position ?',message:$('posInstrument').value+' · '+$('posDirection').value+'\nType : '+$('posOrderType').value+'\nLot : '+$('posLot').value+'\nEntrée : '+$('posEntry').value+'\nStop Loss : '+$('posSL').value+'\nObjectifs : '+(tps.map(x=>x.label+' '+x.price).join(' · ')||'Aucun')+'\n\nSuivi interne AUREVIA uniquement. AUREVIA n’exécutera aucun ordre.',confirmLabel:'Créer la position'});
    if(!approved)return;if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
    const selectedOrderType=$('posOrderType').value;
    if(selectedOrderType!=='MARKET'){
      const token=await getAnalysisAccessToken();if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(!token)throw new Error('Session expirée. Reconnectez-vous pour vérifier le cours avant de créer cet ordre.');
      const quoteResponse=await fetch(`/api/market-quote?symbol=${encodeURIComponent($('posInstrument').value)}`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
      const quoteData=await quoteResponse.json().catch(()=>({}));if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
      if(!quoteResponse.ok)throw new Error(quoteData.error||'Cours actuel indisponible : ordre en attente non créé.');
      const quoteAge=Date.now()-new Date(quoteData.fetchedAt||0).getTime();
      if(!Number.isFinite(quoteAge)||quoteAge<0||quoteAge>45000)throw new Error('Cours de marché trop ancien : actualisez les données avant de créer cet ordre.');
      const orderCheck=validatePendingOrderAgainstQuote({orderType:selectedOrderType,direction:$('posDirection').value,entry:Number($('posEntry').value),triggerPrice:$('posTrigger').value.trim()?Number($('posTrigger').value):null,marketPrice:Number(quoteData.price)});
      if(!orderCheck.ok)throw new Error(orderCheck.error);
    }
    const contractSpec=await applyBrokerProfileToPosition($('posInstrument').value,ownerId);contractSpec.quoteCurrency=inferQuoteCurrency($('posInstrument').value);    if(contractSpec.calculationType==='contract'){      if(!contractSpec.quoteCurrency)throw new Error('Devise de cotation inconnue : marge non calculable.');      if(contractSpec.quoteCurrency!==accountCurrency){        const token=await getAnalysisAccessToken();if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(!token)throw new Error('Session expirée. Reconnectez-vous pour récupérer le taux de conversion.');        const response=await fetch(`/api/fx-rate?from=${encodeURIComponent(contractSpec.quoteCurrency)}&to=${encodeURIComponent(accountCurrency)}`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});        const data=await response.json().catch(()=>({}));if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(!response.ok)throw new Error(data.error||'Conversion de devise indisponible.');        const fxSnapshot=validateFxSnapshot(data,{from:contractSpec.quoteCurrency,to:accountCurrency});contractSpec.quoteToAccount=fxSnapshot.rate;contractSpec.fxSnapshot=fxSnapshot;      }else contractSpec.quoteToAccount=1;    }    const checked=validateContractSpec(contractSpec);if(!checked.ok)throw new Error(checked.error);const enteredLot=Number($('posLot').value);if(!Number.isFinite(enteredLot)||enteredLot<=0)throw new Error('Saisissez un volume positif.');if(enteredLot<checked.spec.minLot||(checked.spec.maxLot!==null&&enteredLot>checked.spec.maxLot)||Math.abs(enteredLot/checked.spec.lotStep-Math.round(enteredLot/checked.spec.lotStep))>1e-7)throw new Error('Le lot ne respecte pas les limites de volume indiquées dans les paramètres techniques.');if(String(window.__aureviaUserId||'').trim()!==ownerId)return;const group=createTradeGroup({mode:$('posMode').value,instrument:$('posInstrument').value,direction:$('posDirection').value,lot:enteredLot,lotStep:checked.spec.lotStep,entry:Number($('posEntry').value),stopLoss:Number($('posSL').value),takeProfits:tps,autoJournal:$('posAutoJournal').checked,orderType:$('posOrderType').value,triggerPrice:$('posTrigger').value.trim()?Number($('posTrigger').value):null,limitPrice:$('posLimit').value.trim()?Number($('posLimit').value):null,expiresAt:$('posExpiry').value?new Date($('posExpiry').value).toISOString():null,contractSpec:checked.spec,brokerSnapshot:{accountCurrency:checked.spec.accountCurrency,leverage:checked.spec.leverage}});
    saveTradeGroup(group);renderPositions();showInAppNotice('Position créée localement dans AUREVIA. Synchronisation cloud en cours…',{type:'info',duration:6500});const tradeLines=[`AUREVIA COPILOT · TRADE ENREGISTRÉ`,`Instrument : ${group.instrument}`,`Direction : ${group.direction}`,`Type : ${group.orderType}`,`Entrée : ${group.children[0].entry}`,`Stop Loss : ${group.children[0].stopLoss}`,`Take Profits : ${group.children.map(c=>`${c.tpLabel} ${c.takeProfit} (${c.initialLot} lot)`).join(' · ')}`,`Volume total : ${group.requestedLot}`,`Suivi interne AUREVIA uniquement · aucun ordre exécuté par AUREVIA.`];queueTradeGroupSync(group.id,tradeLines.join('\\n'));const sync=await flushTradeSyncQueue();if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(sync.pending)showInAppNotice('Position conservée sur cet appareil. Synchronisation cloud en attente ; nouvelle tentative automatique.',{type:'warning'});
  }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId)showInAppNotice(error.message);}
}
async function closeChildAtCurrentQuote(childId,button=null){
  const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;
  if(button)button.disabled=true;
  try{
    const groups=loadTradeGroups();
    const group=groups.find(g=>g.children.some(c=>c.id===childId));
    const child=group?.children.find(c=>c.id===childId);
    if(!group||!child)throw new Error('Trade introuvable.');
    if(child.status==='PENDING')throw new Error('Ce trade est encore en attente : il ne peut pas être clôturé avant son activation et son passage au statut OUVERT.');
    if(child.status!=='OPEN'||!(Number(child.remainingLot)>0))throw new Error('Seul un trade ouvert avec un volume restant peut être clôturé.');
    const volume=Number(child.remainingLot);
    const token=await getAnalysisAccessToken();if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
    if(!token)throw new Error('Connectez-vous pour récupérer un cours de marché récent.');
    const quoteResponse=await fetch(`/api/market-quote?symbol=${encodeURIComponent(group.instrument)}`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
    const quoteData=await quoteResponse.json().catch(()=>({}));if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
    const exit=Number(quoteData.price);
    if(!quoteResponse.ok||!Number.isFinite(exit)||exit<=0)throw new Error(quoteData.error||'Cours de clôture indisponible. Réessayez dans quelques instants.');
    const quoteDate=quoteData.fetchedAt?new Date(quoteData.fetchedAt):new Date();
    if(Number.isNaN(quoteDate.getTime())||Date.now()-quoteDate.getTime()>5*60*1000)throw new Error('Le dernier cours reçu est trop ancien. Actualisez les cotations avant de clôturer.');
    let closeSpec=group.contractSpec?{...group.contractSpec}:null,fxSnapshot=null;
    if(closeSpec?.calculationType==='contract'){
      const quoteCurrency=closeSpec.quoteCurrency||inferQuoteCurrency(group.instrument);
      if(!quoteCurrency)throw new Error(`Devise de cotation inconnue pour ${group.instrument}. Calcul de clôture impossible.`);
      if(quoteCurrency!==closeSpec.accountCurrency){
        const fxResponse=await fetch(`/api/fx-rate?from=${encodeURIComponent(quoteCurrency)}&to=${encodeURIComponent(closeSpec.accountCurrency)}`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
        const fxData=await fxResponse.json().catch(()=>({}));if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
        if(!fxResponse.ok)throw new Error(fxData.error||'Taux de conversion indisponible.');
        fxSnapshot=validateFxSnapshot(fxData,{from:quoteCurrency,to:closeSpec.accountCurrency});
        closeSpec={...closeSpec,quoteCurrency,quoteToAccount:fxSnapshot.rate,fxSnapshot};
      }
    }
    const actualEntry=Number(child.actualEntryPrice);
    if(!Number.isFinite(actualEntry)||actualEntry<=0)throw new Error('Saisissez le prix réel d’exécution manuelle dans « Modifier les niveaux » avant de calculer le résultat.');
    const fees=volume*(closeSpec?.feesPerLot??group.feesPerLot??0);
    const preview=calculateClosePnl({direction:child.direction,entry:actualEntry,exit,volume,contractSize:group.contractSize,quoteToAccount:closeSpec?.quoteToAccount??group.quoteToAccount??1,fees,contractSpec:closeSpec});
    const currency=preview.currency||closeSpec?.accountCurrency||'';
    const amount=Number(preview.net||0);
    const resultLabel=amount>0?'GAIN ESTIMÉ':amount<0?'PERTE ESTIMÉE':'RÉSULTAT ESTIMÉ : ÉQUILIBRE';
    const nextGroupRealized=Number(groupSummary(group).realized)+amount;
    const remainingGroupVolume=Math.max(0,Number(groupSummary(group).remaining)-volume);
    const quoteTime=quoteDate.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    const approved=await confirmInApp({
      title:'Confirmer la clôture de ce lot ?',
      message:`${group.instrument} · ${child.direction} · ${child.tpLabel}\nCours de référence Twelve Data : ${exit}\nCours relevé à : ${quoteTime}\nVolume clôturé : ${volume}\n${resultLabel} : ${amount.toFixed(2)} ${currency}\nRésultat cumulé après clôture : ${nextGroupRealized.toFixed(2)} ${currency}\nVolume restant dans la position : ${remainingGroupVolume}\n\nLe cours est indicatif : aucun ordre n’est envoyé au broker. Confirmez uniquement si vous souhaitez enregistrer cette clôture dans AUREVIA.`,
      confirmLabel:'Confirmer la clôture'
    });
    if(!approved)return;
    if(String(window.__aureviaUserId||'').trim()!==ownerId)throw new Error('Le compte actif a changé. Rechargez la position avant de poursuivre.');
    const latestGroup=loadTradeGroups().find(g=>g.id===group.id);
    const latestChild=latestGroup?.children.find(c=>c.id===childId);
    if(!latestChild||latestChild.status!=='OPEN'||Math.abs(Number(latestChild.remainingLot)-volume)>1e-8)throw new Error('La position a changé pendant la confirmation. Actualisez le suivi avant de réessayer.');
    recordPartialClose(latestGroup,childId,{volume,exit,contractSpec:closeSpec,contractSize:latestGroup.contractSize,quoteToAccount:closeSpec?.quoteToAccount??latestGroup.quoteToAccount,feesPerLot:latestGroup.feesPerLot,fxSnapshot});
    const closedChild=latestGroup.children.find(x=>x.id===childId),closeEvent=closedChild.closes.at(-1);
    persistTradeGroup(latestGroup);
    renderPositions();renderJournal();renderLinkedJournal();
    const finalCurrency=closeEvent.currency||currency;
    const finalLabel=closeEvent.net>0?'gain':closeEvent.net<0?'perte':'résultat nul';
    showInAppNotice(`Clôture enregistrée : ${finalLabel} de ${Number(closeEvent.net).toFixed(2)} ${finalCurrency}. Volume restant sur ce lot : ${closedChild.remainingLot}.`,{type:closeEvent.net<0?'warning':'success',duration:8000});
    sendTelegramNotification({type:'trade_close',text:`AUREVIA COPILOT · CLÔTURE CONFIRMÉE\n${latestGroup.instrument} · ${closedChild.direction} · ${closedChild.tpLabel}\nVolume clôturé : ${closeEvent.volume}\nCours de référence Twelve Data : ${closeEvent.exit}\nRésultat net estimé : ${Number(closeEvent.net).toFixed(2)} ${finalCurrency}\nVolume restant sur ce lot : ${closedChild.remainingLot}\nSuivi interne AUREVIA uniquement · aucun ordre exécuté par AUREVIA.`},ownerId).catch(()=>{});
    const closeTelegramText=`AUREVIA COPILOT · CLÔTURE ENREGISTRÉE\\n${latestGroup.instrument} · ${latestGroup.direction}\\n${closedChild.tpLabel} · ${closeEvent.volume} lot(s)\\nRésultat net : ${closeEvent.net}`;queueTradeCloseSync(latestGroup.id,closedChild.id,closeEvent.id,closeTelegramText);const sync=await flushTradeSyncQueue();if(sync.pending)showInAppNotice('Clôture conservée localement. Synchronisation cloud en attente ; Aucune notification Telegram ne partira avant confirmation cloud.',{type:'warning',duration:9000});
  }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId)showInAppNotice(error.message,{type:'error'});}
  finally{if(button)button.disabled=false;}
}
let announcementCache=[],announcementFilter='all';
function updateAnnouncementBadge(){const badge=$('announcementUnreadBadge');if(!badge)return;const count=announcementCache.filter(a=>!a.is_read).length;badge.textContent=count>99?'99+':String(count);badge.hidden=count===0;}
function renderAnnouncements(){const ownerId=String(window.__aureviaUserId||'').trim();const host=$('announcementList');if(!host)return;const items=announcementCache.filter(a=>announcementFilter==='all'||!a.is_read);updateAnnouncementBadge();document.querySelectorAll('[data-announcement-filter]').forEach(b=>b.classList.toggle('active',b.dataset.announcementFilter===announcementFilter));if(!items.length){host.innerHTML=`<div class="empty-cell">${announcementFilter==='unread'?'Aucune annonce non lue.':'Aucune annonce publiée pour le moment.'}</div>`;return;}const now=Date.now();host.innerHTML=items.map(a=>{const expired=a.ends_at&&Date.parse(a.ends_at)<now;const date=a.created_at?new Date(a.created_at).toLocaleString('fr-FR'):'Date inconnue';const url=typeof a.source_url==='string'&&/^https:\/\//i.test(a.source_url)?a.source_url:null;return `<article class="announcement-card ${a.is_read?'is-read':'is-unread'}"><div class="announcement-card-top"><span class="announcement-category">${escapeText(a.category||'Information')}</span><span class="announcement-state">${a.is_read?'Lue':'Non lue'}${expired?' · Archivée':''}</span></div><h3>${escapeText(a.title)}</h3><p>${escapeText(a.body).replace(/\n/g,'<br>')}</p><div class="announcement-meta"><span>${escapeText(date)}</span>${expired?'<span>Annonce expirée · conservée dans l’historique</span>':''}</div><div class="announcement-actions">${url?`<a href="${escapeText(url)}" target="_blank" rel="noopener noreferrer">Consulter la source</a>`:''}${!a.is_read?`<button class="small-btn" type="button" data-announcement-read="${escapeText(a.id)}">Marquer comme lue</button>`:''}</div></article>`;}).join('');host.querySelectorAll('[data-announcement-read]').forEach(btn=>btn.addEventListener('click',async()=>{btn.disabled=true;try{await markAnnouncementAsRead(btn.dataset.announcementRead,ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;const item=announcementCache.find(a=>a.id===btn.dataset.announcementRead);if(item){item.is_read=true;item.read_at=new Date().toISOString();}renderAnnouncements();showInAppNotice('Annonce marquée comme lue.',{type:'success'});}catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId){$('announcementStatus').textContent='Lecture non synchronisée : '+error.message;showInAppNotice('Impossible de synchroniser la lecture : '+error.message,{type:'error'});btn.disabled=false;}}}));}
async function loadAnnouncements(){const ownerId=String(window.__aureviaUserId||'').trim();if(!window.__aureviaAuthenticated||!ownerId)return;const status=$('announcementStatus');if(status)status.textContent='Actualisation des annonces…';try{const announcements=await loadPublishedAnnouncements(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;announcementCache=announcements;renderAnnouncements();if(status)status.textContent=`${announcementCache.length} annonce(s) publiée(s) · ${announcementCache.filter(a=>!a.is_read).length} non lue(s).`;}catch(error){if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(status)status.textContent='Impossible de charger les annonces : '+error.message;const host=$('announcementList');if(host)host.innerHTML='<div class="empty-cell">Les annonces ne sont pas disponibles. Réessayez après vérification de votre connexion.</div>';}}
async function refreshAccountCurrency(){
 const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return null;const notice=$('accountCurrencyNotice'),status=$('accountCurrencyStatus'),select=$('profileAccountCurrency'),risk=$('accountCurrency');
 try{const value=await loadAccountCurrency(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return null;accountCurrency=value;if(select)select.value=accountCurrency||'';if(risk)risk.value=accountCurrency||'À configurer dans Paramètres';if(notice)notice.hidden=Boolean(accountCurrency);if(status)status.textContent=accountCurrency?`Devise enregistrée : ${accountCurrency}. Elle sera utilisée automatiquement.`:'Aucune devise enregistrée. Choisissez-la puis enregistrez.'}
 catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId&&status)status.textContent='Impossible de charger la devise : '+error.message;return null;}
}
function populateBrokerProfileInstruments(){
 const select=$('brokerProfileInstrument');if(!select)return;
 const groups=new Map();
 Object.entries(MARKET_INSTRUMENTS).forEach(([id,item])=>{
  const group=item.category||'Autres instruments';
  if(!groups.has(group))groups.set(group,[]);
  groups.get(group).push({id,label:item.label});
 });
 const selected=select.value;
 select.replaceChildren();
 groups.forEach((items,label)=>{
  const group=document.createElement('optgroup');group.label=label;
  items.forEach(item=>{const option=document.createElement('option');option.value=item.id;option.textContent=item.label;group.append(option);});
  select.append(group);
 });
 if(selected&&[...select.options].some(option=>option.value===selected))select.value=selected;
 if(!select.value&&select.options.length)select.selectedIndex=0;
 return select.value;
}
function updateBrokerProfileFields(){
 const type=$('brokerProfileCalculationType')?.value||'contract';
 document.querySelectorAll('[data-broker-profile]').forEach(field=>{field.hidden=field.dataset.brokerProfile!==type;});
}
async function refreshBrokerProfile(){
 const ownerId=String(window.__aureviaUserId||'').trim();const select=$('brokerProfileInstrument'),status=$('brokerProfileStatus');if(!select)return;
 populateBrokerProfileInstruments();
 if(!ownerId){if(status)status.textContent='Connectez-vous pour charger les spécifications enregistrées.';return;}
 try{
  const spec=await loadBrokerSettings(select.value,ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;const set=(id,value)=>{const el=$(id);if(el)el.value=value??'';};
  set('brokerProfileCalculationType',spec?.calculationType||'contract');set('brokerProfileLeverage',spec?.leverage);
  set('brokerProfileMinLot',spec?.minLot??0.01);set('brokerProfileLotStep',spec?.lotStep??0.01);set('brokerProfileMaxLot',spec?.maxLot);
  set('brokerProfileContractSize',spec?.contractSize);set('brokerProfilePointSize',spec?.pointSize);set('brokerProfilePointValue',spec?.pointValue);
  set('brokerProfileTickSize',spec?.tickSize);set('brokerProfileTickValue',spec?.tickValue);set('brokerProfileFees',spec?.feesPerLot??0);
  if(status)status.textContent=spec?'Spécifications enregistrées chargées pour '+select.value+'.':'Aucune fiche enregistrée pour '+select.value+'.';if($('tradingConfigNotice'))$('tradingConfigNotice').hidden=Boolean(spec);
  updateBrokerProfileFields();
 }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId&&status)status.textContent='Chargement impossible : '+error.message;}
}
async function persistBrokerProfile(){
 const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const button=$('saveBrokerProfile'),status=$('brokerProfileStatus');
 try{
  const instrument=$('brokerProfileInstrument').value;
  const value=id=>$(id)?.value?.trim()||null;
  const spec={calculationType:value('brokerProfileCalculationType'),leverage:value('brokerProfileLeverage'),minLot:value('brokerProfileMinLot'),lotStep:value('brokerProfileLotStep'),maxLot:value('brokerProfileMaxLot'),contractSize:value('brokerProfileContractSize'),pointSize:value('brokerProfilePointSize'),pointValue:value('brokerProfilePointValue'),tickSize:value('brokerProfileTickSize'),tickValue:value('brokerProfileTickValue'),feesPerLot:value('brokerProfileFees')};
  if(button)button.disabled=true;
  await saveBrokerSettings(instrument,spec,ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
  if(status)status.textContent='Spécifications enregistrées pour '+instrument+'. Elles seront réutilisées dans AUREVIA et Telegram.';if($('tradingConfigNotice'))$('tradingConfigNotice').hidden=true;
  showInAppNotice('Paramètres techniques enregistrés pour '+instrument+'.',{type:'success'});await refreshBrokerProfile();
 }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId){if(status)status.textContent=error.message;showInAppNotice(error.message,{type:'error'});}}
 finally{if(button)button.disabled=false;}
}
async function persistAccountCurrency(){const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const button=$('saveAccountCurrency');try{const selected=$('profileAccountCurrency').value;if(!selected)throw new Error('Choisissez une devise avant de continuer.');if(!await confirmInApp({title:'Enregistrer la devise du compte ?',message:'La devise '+selected+' sera utilisée pour les calculs de risque et le suivi des positions.',confirmLabel:'Enregistrer la devise'}))return;if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(button)button.disabled=true;const value=await saveAccountCurrency(selected,ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;accountCurrency=value;if($('accountCurrency').value!==undefined)$('accountCurrency').value=value;if($('accountCurrencyNotice'))$('accountCurrencyNotice').hidden=true;if($('accountCurrencyStatus'))$('accountCurrencyStatus').textContent=`Devise enregistrée : ${value}.`;showInAppNotice(`Devise du compte enregistrée : ${value}.`,{type:'success'});}catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId){if($('accountCurrencyStatus'))$('accountCurrencyStatus').textContent=error.message;showInAppNotice(error.message,{type:'error'});}}finally{if(button)button.disabled=false;}}
async function adminLicenseRequest(action,payload={}){
 const token=await getAnalysisAccessToken();if(!token)throw new Error('Session administrateur absente.');
 const response=await fetch('/api/admin-licenses'+(action==='list'?'':'?'),{method:action==='list'?'GET':'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},...(action==='list'?{}:{body:JSON.stringify({action,...payload})}),cache:'no-store'});
 const result=await response.json().catch(()=>({}));
 if(!response.ok||result.ok!==true)throw new Error(result.error||'Action de licence impossible.');
 return result;
}
async function loadAdminLicenses(){
 const body=$('adminLicensesRows');if(!body)return;
 body.innerHTML='<tr><td colspan="7" class="empty-cell">Chargement…</td></tr>';
 try{
  const result=await adminLicenseRequest('list');
  body.replaceChildren();
  for(const license of result.licenses||[]){
   const tr=document.createElement('tr');
   const values=[license.key_prefix,license.plan_code,license.duration_days===null?'Illimitée':`${license.duration_days} jours`,license.status,license.assigned_user_id||'—',license.expires_at?new Date(license.expires_at).toLocaleDateString('fr-FR'):'—'];
   for(const value of values){const td=document.createElement('td');td.textContent=String(value);tr.append(td);}
   const action=document.createElement('td');
   if(['issued','active'].includes(license.status)){
    const btn=document.createElement('button');btn.type='button';btn.className='small-btn';btn.textContent='Suspendre';btn.addEventListener('click',async()=>{if(!await confirmInApp({title:'Suspendre cette licence ?',message:'L’accès associé sera bloqué immédiatement.',confirmLabel:'Suspendre',danger:true}))return;try{await adminLicenseRequest('set_status',{license_id:license.id,status:'suspended'});await loadAdminLicenses();}catch(error){showInAppNotice(error.message,{type:'error'});}});action.append(btn);
    const revoke=document.createElement('button');revoke.type='button';revoke.className='small-btn';revoke.textContent='Révoquer';revoke.addEventListener('click',async()=>{if(!await confirmInApp({title:'Révoquer définitivement ?',message:'Cette clé ne pourra plus être utilisée.',confirmLabel:'Révoquer',danger:true}))return;try{await adminLicenseRequest('set_status',{license_id:license.id,status:'revoked'});await loadAdminLicenses();}catch(error){showInAppNotice(error.message,{type:'error'});}});action.append(revoke);
   }else action.textContent='—';
   tr.append(action);body.append(tr);
  }
  if(!body.children.length)body.innerHTML='<tr><td colspan="7" class="empty-cell">Aucune licence générée.</td></tr>';
 }catch(error){body.innerHTML=`<tr><td colspan="7" class="empty-cell">${error.message}</td></tr>`;}
}
async function issueAdminLicenses(){
 const button=$('adminIssueLicenses'),status=$('adminLicenseStatus'),output=$('adminIssuedKeys');
 if(button){button.disabled=true;button.textContent='Génération…';}
 if(output){output.hidden=true;output.textContent='';}
 try{
  const duration=$('adminLicenseDuration').value;
  const result=await adminLicenseRequest('issue',{count:Number($('adminLicenseCount').value),duration_days:duration==='unlimited'?'unlimited':Number(duration),plan_code:$('adminLicensePlan').value});
  const keys=(result.issued||[]).map(item=>item.license_key);
  if(output){output.hidden=false;output.textContent=keys.join('\n');}
  if(status)status.textContent=`${keys.length} clé(s) créée(s). Copiez-les maintenant : elles ne seront plus affichées intégralement.`;
  await loadAdminLicenses();
 }catch(error){if(status)status.textContent=error.message;}
 finally{if(button){button.disabled=false;button.textContent='Générer les clés';}}
}
function bindEvents(){
  let pendingAdminRoute=false;
  $('refreshDxyOverview')?.addEventListener('click',refreshDxyOverview);
  $('saveAccountCurrency')?.addEventListener('click',persistAccountCurrency);
  $('saveBrokerProfile')?.addEventListener('click',persistBrokerProfile);

  $('brokerProfileInstrument')?.addEventListener('change',refreshBrokerProfile);
  $('brokerProfileCalculationType')?.addEventListener('change',updateBrokerProfileFields);
  window.addEventListener('aurevia:localownerchange',()=>{accountCurrency=null;if($('profileAccountCurrency'))$('profileAccountCurrency').value='';if($('accountCurrency'))$('accountCurrency').value='À configurer dans Paramètres';if($('accountCurrencyNotice'))$('accountCurrencyNotice').hidden=false;if($('tradingConfigNotice'))$('tradingConfigNotice').hidden=false;if($('accountCurrencyStatus'))$('accountCurrencyStatus').textContent='Chargement de la devise du compte…';if($('brokerProfileStatus'))$('brokerProfileStatus').textContent='Chargement des paramètres techniques…';['brokerProfileLeverage','brokerProfileMaxLot','brokerProfileContractSize','brokerProfilePointSize','brokerProfilePointValue','brokerProfileTickSize','brokerProfileTickValue'].forEach(id=>{if($(id))$(id).value='';});if($('brokerProfileCalculationType'))$('brokerProfileCalculationType').value='contract';if($('brokerProfileMinLot'))$('brokerProfileMinLot').value='0.01';if($('brokerProfileLotStep'))$('brokerProfileLotStep').value='0.01';if($('brokerProfileFees'))$('brokerProfileFees').value='0';updateBrokerProfileFields();if($('telegramConnectionStatus'))$('telegramConnectionStatus').textContent='Chargement des préférences Telegram…';if($('telegramChatId'))$('telegramChatId').value='';if($('telegramPairCode'))$('telegramPairCode').textContent='Aucun code généré.';if($('telegramPairStatus'))$('telegramPairStatus').textContent='Aucune liaison Telegram chargée.';['saveTelegramPrefs','sendTelegramTest','unlinkTelegramAccount'].forEach(id=>{if($(id))$(id).disabled=true;});if($('notifyAll'))$('notifyAll').checked=false;if($('notifySignals'))$('notifySignals').checked=true;if($('notifyEconomic'))$('notifyEconomic').checked=false;if($('notifyProductAnnouncements'))$('notifyProductAnnouncements').checked=false;announcementCache=[];announcementFilter='all';renderAnnouncements();if($('announcementStatus'))$('announcementStatus').textContent='Chargement des annonces…';if($('scenarioWatchList'))$('scenarioWatchList').innerHTML='<div class="empty-cell">Chargement des scénarios du compte…</div>';pendingValidationScenario=null;if($('validationTradeNav'))$('validationTradeNav').hidden=true;if($('validationScenarioTitle'))$('validationScenarioTitle').textContent='Aucun scénario sélectionné';if($('validationScenarioStatus'))$('validationScenarioStatus').textContent='En attente';if($('validationScenarioLevels'))$('validationScenarioLevels').innerHTML='<span>Instrument <b>—</b></span><span>Direction <b>—</b></span><span>Type d’ordre <b>—</b></span><span>Prix proposé par l’IA M5 <b>—</b></span><span>Stop Loss <b>—</b></span><span>Take Profits <b>—</b></span>';if($('validationTradeStatus'))$('validationTradeStatus').textContent='En attente de votre validation manuelle.';initJournal();renderJournal();renderJournalStats();renderPositions();renderLinkedJournal();restoreMyAnalysis();restoreScenarioDraft();});
  window.addEventListener('aurevia:authchange',async event=>{if(!window.__aureviaAuthenticated)return;const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const wasBooted=authenticatedBooted;if(event.detail?.event==='SIGNED_IN'&&wasBooted)window.dispatchEvent(new CustomEvent('aurevia:localownerchange',{detail:{userId:ownerId}}));const access=await refreshLicenseAccess(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId||!access)return;bootAuthenticatedApp();refreshAccountCurrency();refreshBrokerProfile();refreshTelegramHomeNotice();loadTelegramUi();loadAnalysis();loadAnnouncements();if(event.detail?.event==='SIGNED_IN'&&wasBooted){pendingValidationScenario=null;if($('validationTradeNav'))$('validationTradeNav').hidden=true;initJournal();restoreMyAnalysis();restoreScenarioDraft();renderJournal();renderJournalStats();renderPositions();renderLinkedJournal();try{const synced=await syncManualJournalToSupabase(loadJournalTrades(),ownerId);if(String(window.__aureviaUserId||'').trim()===ownerId&&synced.reason!=='account_changed'){mergeJournalTrades(synced.entries);renderJournal();renderJournalStats();}}catch(error){console.warn('Synchronisation du journal après changement de compte différée :',error.message);}if(String(window.__aureviaUserId||'').trim()===ownerId)await refreshScenarioWatchList();}if(event.detail?.event==='SIGNED_IN'||event.detail?.event==='INITIAL_SESSION'){try{const restored=await restoreTradeGroupsFromSupabase(String(window.__aureviaUserId||''));if(restored.restored){mergeRestoredTradeGroups(restored.groups,restored.journal);renderPositions();renderLinkedJournal();renderJournal();renderJournalStats();}}catch(error){console.warn('Restauration cloud AUREVIA indisponible :',error.message);}}});
  window.addEventListener('aurevia:licensechange',event=>updateLicenseGate(event.detail));
  $('activateLicenseBtn')?.addEventListener('click',()=>activateUserLicense('licenseKeyInput','activateLicenseBtn','licenseGateStatus'));
  $('settingsActivateLicenseBtn')?.addEventListener('click',()=>activateUserLicense('settingsLicenseKeyInput','settingsActivateLicenseBtn','settingsLicenseStatus'));
  $('adminIssueLicenses')?.addEventListener('click',issueAdminLicenses);
  $('adminRefreshLicenses')?.addEventListener('click',loadAdminLicenses);
  window.addEventListener('aurevia:adminchange',event=>{
    const allowed=event.detail?.isAdmin===true;window.__aureviaAdminVerified=allowed;
    const announcementsLink=document.querySelector('[data-page="annonces"]');
    if(announcementsLink)announcementsLink.hidden=false;
    const announcementsView=$('page-annonces');
    if(announcementsView)announcementsView.hidden=false;
    if(allowed){loadAnnouncements();loadAdminLicenses();}
    if(allowed&&pendingAdminRoute){pendingAdminRoute=false;showPage('admin');}
    else if(!allowed){pendingAdminRoute=false;if(location.hash==='#admin')showPage('accueil');}
    else if(allowed&&location.hash==='#admin')loadAdminConsole();
  });
  $('instrumentSelect').addEventListener('change',e=>setSelectedSymbol(e.target.value));
  $('analysisInstrumentSelect')?.addEventListener('change',e=>setSelectedSymbol(e.target.value));
  document.querySelectorAll('.ticker').forEach(t=>t.addEventListener('click',()=>{document.querySelector('[data-page="marches"]')?.click();setSelectedSymbol(t.dataset.symbol);}));
  document.querySelectorAll('#timeframes button').forEach(b=>b.addEventListener('click',()=>setTimeframe(b.dataset.tf)));
  $('refreshBtn').addEventListener('click',()=>{mountTradingView();loadAnalysis();});
  $('analyzeBtn')?.addEventListener('click',()=>loadAnalysis());
  $('menuToggle').addEventListener('click',()=>$('sidebar').classList.toggle('open'));
  const showPage = requestedPage => {
    let page=requestedPage;
    if(page==='admin'&&window.__aureviaAdminVerified!==true){if(window.__aureviaAdminVerified===null)pendingAdminRoute=true;page='accueil';}
    document.querySelectorAll('[data-page-view]').forEach(v=>v.classList.toggle('active',v.dataset.pageView===page));
    document.querySelectorAll('[data-page]').forEach(a=>a.classList.toggle('active',a.dataset.page===page));
    $('sidebar').classList.remove('open');
    if(page==='marches'){mountTradingView();mountDxyChart();mountTickerTape();}else cleanupTickerTape();
    if(economicCalendarCleanup&&page!=='actualites'){economicCalendarCleanup();economicCalendarCleanup=null;}
    if(page==='actualites'&&!economicCalendarCleanup){economicCalendarCleanup=initEconomicCalendar($('calendarStandalone'));}
    if(page==='positions')renderPositions();
    if(page==='dxy'){mountStandaloneDxy();refreshDxyOverview();}
    if(page==='telegram'){loadTelegramUi();refreshTelegramHomeNotice();}
    if(page==='parametres')loadServiceStatus();
    if(page==='admin')loadAdminConsole(1);
    if(page==='annonces')loadAnnouncements();
    history.replaceState(null,'','#'+page);
    window.scrollTo({top:0,behavior:'smooth'});
  };
  document.querySelectorAll('[data-page]').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();showPage(a.dataset.page);}));
  const initial=location.hash.replace('#','');
  if(document.querySelector(`[data-page-view="${initial}"]`))showPage(initial);
  window.addEventListener('hashchange',()=>{
    const requested=location.hash.replace('#','');
    if(document.querySelector(`[data-page-view="${requested}"]`))showPage(requested);
  });

  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>document.querySelector(`[data-page="${b.dataset.goto}"]`)?.click()));
  document.querySelectorAll('.home-asset').forEach(b=>b.addEventListener('click',()=>{document.querySelector('[data-page="marches"]')?.click();setSelectedSymbol(b.dataset.symbol);}));
  $('riskInstrument')?.addEventListener('change',async()=>{const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;try{await applyRiskBrokerProfile($('riskInstrument').value,ownerId);}catch(error){activeRiskBrokerSpec=null;if($('riskBrokerProfileStatus'))$('riskBrokerProfileStatus').textContent=error.message;}});
  $('calculateRisk').addEventListener('click',async()=>{
    const button=$('calculateRisk');if(button)button.disabled=true;
    try{
      if(!accountCurrency)throw new Error('Renseignez la devise du compte dans Paramètres avant de calculer.');
      const instrument=$('riskInstrument').value,brokerSpec=await applyRiskBrokerProfile(instrument,String(window.__aureviaUserId||'').trim()),quoteCurrency=inferQuoteCurrency(instrument);
      if(!quoteCurrency)throw new Error('Devise de cotation inconnue pour cet instrument : conversion du risque impossible.');
      let quoteToAccount=1;
      if(brokerSpec.calculationType==='contract'&&quoteCurrency!==accountCurrency){
        const token=await getAnalysisAccessToken();if(!token)throw new Error('Session expirée. Reconnectez-vous pour récupérer le taux de conversion.');
        const response=await fetch(`/api/fx-rate?from=${encodeURIComponent(quoteCurrency)}&to=${encodeURIComponent(accountCurrency)}`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
        const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||`Conversion ${quoteCurrency} → ${accountCurrency} indisponible.`);
        quoteToAccount=validateFxSnapshot(data,{from:quoteCurrency,to:accountCurrency}).rate;
      }
      const entry=Number($('entryPrice').value),stop=Number($('stopPrice').value),tp=Number($('takeProfit').value);
      const enteredDistance=Number($('slDistance').value);const distance=enteredDistance>0?enteredDistance:(entry>0&&stop>0?Math.abs(entry-stop):NaN);
      const reward=entry>0&&tp>0?Math.abs(tp-entry):null;
      const leverageValue=$('riskLeverage').value.trim()?Number($('riskLeverage').value):null;
      const result=calculatePositionRisk({balance:Number($('accountBalance').value),riskAmount:Number($('riskAmount').value),stopDistance:distance,unitValuePerLot:Number($('unitValue').value),quoteToAccount,lotStep:Number($('riskLotStep').value),minLot:Number($('riskMinLot').value),maxLot:$('riskMaxLot').value.trim()?Number($('riskMaxLot').value):null,rewardDistance:reward,entryPrice:entry>0?entry:null,leverage:leverageValue});
      $('riskResult').textContent=result.error||`Calcul estimatif pour ${instrument} · ${result.lots.toFixed(2)} lot(s) · risque réellement engagé : ${result.riskMoney.toFixed(2)} ${accountCurrency}`;
      $('riskMoneyOut').textContent=result.error?'—':`${result.riskMoney.toFixed(2)} ${accountCurrency}`;$('lotsOut').textContent=result.error?'—':result.lots.toFixed(2);$('lossOut').textContent=result.error?'—':`${result.riskMoney.toFixed(2)} ${accountCurrency}`;$('gainOut').textContent=result.error||result.gain===null?'—':`${result.gain.toFixed(2)} ${accountCurrency}`;$('rrOut').textContent=result.error||result.rr===null?'—':`1:${result.rr.toFixed(2)}`;$('riskPctOut').textContent=result.error||result.riskPercentActual===null?'—':`${result.riskPercentActual.toFixed(2)} %`;$('marginOut').textContent=result.error||result.margin===null?'—':`${result.margin.toFixed(2)} ${accountCurrency}`;
    }catch(error){$('riskResult').textContent=error.message;for(const id of ['riskMoneyOut','lotsOut','lossOut','gainOut','rrOut','riskPctOut','marginOut'])$(id).textContent='—';}
    finally{if(button)button.disabled=false;}
  });
  $('savePositionEdit')?.addEventListener('click',async()=>{
 const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;
 try{
  const group=loadTradeGroups().find(g=>g.id===$('editGroupId').value);if(!group)throw new Error('Position introuvable.');
  const childId=$('editChildId').value;
  if(childId){
   const entry=Number($('editEntry').value),stopLoss=Number($('editSL').value),takeProfit=Number($('editTP1').value);
   const child=group.children.find(c=>c.id===childId);if(!child)throw new Error('Trade introuvable.');
   if(!await confirmInApp({title:'Modifier ce trade séparé ?',message:group.instrument+' · '+child.tpLabel+'\nEntrée : '+entry+'\nStop Loss : '+stopLoss+'\nTake Profit : '+takeProfit+'\n\nSeul ce trade sera modifié.',confirmLabel:'Enregistrer ce trade'}))return;
   if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
   editSeparateTradeChild(group,childId,{entry,stopLoss,takeProfit});persistTradeGroup(group);$('editPositionDialog').close();renderPositions();
   try{const result=await syncTradeGroupToSupabase(group,ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(result.synced&&child.status==='OPEN')await syncActualFillPriceToSupabase(group.id,childId,entry,ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;showInAppNotice(result.synced?'Trade modifié et synchronisé.':'Trade modifié localement ; cloud non confirmé.',{type:result.synced?'success':'info'});}catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId)showInAppNotice('Trade modifié localement, mais synchronisation cloud impossible : '+error.message,{type:'error'});}
   return;
  }
  const tps=group.children.map((_,i)=>Number($(`editTP${i+1}`).value));
  if(!await confirmInApp({title:'Confirmer la modification de cette position ?',message:group.instrument+'\nNouvelle entrée : '+$('editEntry').value+'\nNouveau Stop Loss : '+$('editSL').value+'\nNouveaux objectifs : '+tps.join(' · ')+'\n\nLes changements seront appliqués au suivi AUREVIA.',confirmLabel:'Enregistrer les modifications'}))return;
  if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
  editOpenTradeGroup(group,{entry:Number($('editEntry').value),stopLoss:Number($('editSL').value),takeProfits:tps});persistTradeGroup(group);$('editPositionDialog').close();renderPositions();showInAppNotice('Position modifiée localement. Synchronisation cloud en cours…',{type:'info'});
  try{const result=await syncTradeGroupToSupabase(group,ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(result.synced){if(group.children.some(child=>child.status==='OPEN'))await syncActualFillPriceToSupabase(group.id,null,Number($('editEntry').value),ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;showInAppNotice('Modification de la position synchronisée.',{type:'success'});}else showInAppNotice('Modification enregistrée localement ; synchronisation cloud non confirmée.',{type:'info'});}catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId)showInAppNotice(`Modification locale enregistrée, mais synchronisation cloud impossible : ${error.message}`,{type:'error'});}
 }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId)showInAppNotice(error.message,{type:'error'});}
});
$('addTradeBtn').addEventListener('click',()=>{const dialog=$('tradeDialog');$('tradeForm').reset();if(!dialog.open)dialog.showModal();});
  $('closeTradeDialog')?.addEventListener('click',()=>{$('tradeDialog').close('cancel');});
  $('tradeDialog')?.addEventListener('click',event=>{if(event.target===$('tradeDialog'))$('tradeDialog').close('cancel');});
  $('tradeDialog')?.addEventListener('cancel',()=>{$('tradeForm').reset();});
  $('tradeDialog')?.addEventListener('close',()=>{$('tradeForm').reset();});
  $('linkedJournalRows')?.addEventListener('click',async event=>{const btn=event.target.closest('[data-delete-linked-journal]');if(!btn)return;if(!await confirmInApp({title:'Supprimer cette fiche du journal ?',message:'Cette action supprime uniquement la fiche journal. La position et son suivi resteront inchangés.',confirmLabel:'Supprimer la fiche',danger:true}))return;try{const cloud=await deleteLinkedJournalEntryFromSupabase(btn.dataset.deleteLinkedJournal,btn.dataset.groupId||null,btn.dataset.childId||null);if(!cloud.synced&&cloud.reason!=='not_found')throw new Error('Connectez-vous pour confirmer la suppression cloud.');deleteLinkedJournalEntry(btn.dataset.localJournalId);renderLinkedJournal();renderJournalStats();showInAppNotice('Fiche supprimée du journal. Le suivi de position est conservé.',{type:'success'});}catch(error){showInAppNotice('Suppression de la fiche impossible : '+error.message,{type:'error'});}});
  $('journalRows')?.addEventListener('click',async event=>{const btn=event.target.closest('[data-delete-journal]');if(!btn)return;if(!await confirmInApp({title:'Supprimer cette entrée ?',message:'Supprimer définitivement cette entrée du journal local ?',confirmLabel:'Supprimer',danger:true}))return;try{await deleteManualJournalFromSupabase(btn.dataset.deleteJournal);}catch(error){showInAppNotice('Suppression refusée : la synchronisation cloud a échoué. '+error.message,{type:'error'});return;}const result=deleteJournalTrade(btn.dataset.deleteJournal);if(!result.ok){showInAppNotice(result.error);return;}renderJournal();renderJournalStats();showInAppNotice('Entrée supprimée du journal.',{type:'success'});});
  $('saveTrade').addEventListener('click',async()=>{
    const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;
    if(!await confirmInApp({title:'Ajouter ce trade au journal ?',message:$('tradeInstrument').value+' · '+$('tradeDirection').value+'\nRésultat net : '+$('tradeResult').value+'\nDate : '+$('tradeDate').value+'\n\nCette entrée sera ajoutée à votre journal AUREVIA.',confirmLabel:'Ajouter au journal'}))return;if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
    const result=addJournalTrade({instrument:$('tradeInstrument').value,direction:$('tradeDirection').value,result:Number($('tradeResult').value),date:$('tradeDate').value,note:$('tradeNote').value});
    if(result.ok){syncManualJournalToSupabase(loadJournalTrades(),ownerId).then(cloud=>{if(String(window.__aureviaUserId||'').trim()!==ownerId||cloud.reason==='account_changed')return;mergeJournalTrades(cloud.entries);renderJournal();renderJournalStats();}).catch(error=>{if(String(window.__aureviaUserId||'').trim()===ownerId)showInAppNotice('Trade conservé sur cet appareil, synchronisation cloud à réessayer : '+error.message,{type:'info'});});sendTelegramNotification({type:'trade_close',text:`AUREVIA COPILOT · TRADE AJOUTÉ AU JOURNAL\n${$('tradeInstrument').value} · ${$('tradeDirection').value}\nRésultat net : ${Number($('tradeResult').value).toFixed(2)}\nDate : ${$('tradeDate').value}\nNote : ${$('tradeNote').value||'—'}`},ownerId).catch(()=>{});renderJournal();renderJournalStats();$('tradeDialog').close();$('tradeForm').reset();showInAppNotice('Trade ajouté au journal.',{type:'success'});}else showInAppNotice(result.error,{type:'error'});
  });
  $('settingsBtn').addEventListener('click',()=>document.querySelector('[data-page="parametres"]')?.click());
  document.querySelectorAll('[data-announcement-filter]').forEach(btn=>btn.addEventListener('click',()=>{announcementFilter=btn.dataset.announcementFilter;renderAnnouncements();}));
  $('announcementMarkAllRead')?.addEventListener('click',async event=>{
    const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const btn=event.currentTarget;
    const status=$('announcementStatus');
    if(btn.disabled)return;
    if(!await confirmInApp({title:'Marquer toutes les annonces comme lues ?',message:'Toutes les annonces actuellement non lues seront marquées comme lues sur votre compte.',confirmLabel:'Tout marquer comme lu'}))return;
    if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
    btn.disabled=true;
    const originalLabel=btn.textContent;
    btn.textContent='Synchronisation…';
    if(status)status.textContent='Mise à jour de vos lectures…';
    try{
      const latest=await loadPublishedAnnouncements(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
      announcementCache=latest;
      const unread=latest.filter(item=>!item.is_read&&item.id);
      if(!unread.length){
        renderAnnouncements();
        if(status)status.textContent='Toutes les annonces sont déjà marquées comme lues.';
        return;
      }
      const result=await markAllAnnouncementsAsRead(unread.map(item=>item.id),ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
      if(!result?.success)throw new Error('Le serveur n’a pas confirmé la mise à jour.');
      const verified=await loadPublishedAnnouncements(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
      announcementCache=verified;
      const remaining=verified.filter(item=>!item.is_read).length;
      renderAnnouncements();
      if(status)status.textContent=remaining===0
        ? `${unread.length} annonce(s) marquée(s) comme lue(s).`
        : `Mise à jour partielle : ${remaining} annonce(s) restent non lues.`;
      showInAppNotice(remaining===0?`${unread.length} annonce(s) marquée(s) comme lue(s).`:`Mise à jour partielle : ${remaining} annonce(s) restent non lues.`,{type:remaining===0?'success':'info'});
    }catch(error){
      if(String(window.__aureviaUserId||'').trim()===ownerId){if(status)status.textContent='Échec du marquage comme lu : '+(error?.message||'Erreur inconnue')+'. Actualisez la page ou reconnectez-vous.';
      showInAppNotice('Échec du marquage comme lu : '+(error?.message||'Erreur inconnue'),{type:'error'});
      console.error('AUREVIA mark-all-announcements-read:',error);}
    }finally{
      btn.disabled=false;
      btn.textContent=originalLabel;
    }
  });
  $('adminRefreshStatus')?.addEventListener('click',()=>loadAdminConsole(adminPage,adminSearchValue));
  $('adminAnnouncementAudience')?.addEventListener('change',renderAnnouncementRecipientPicker);
  $('adminAnnouncementRecipients')?.addEventListener('change',event=>{
    for(const option of event.target.options){
      if(option.selected)adminSelectedAnnouncementRecipients.set(option.value,option.textContent);
      else adminSelectedAnnouncementRecipients.delete(option.value);
    }
    if(adminSelectedAnnouncementRecipients.size>100){
      const selected=[...event.target.selectedOptions].map(option=>option.value),last=selected[selected.length-1];
      adminSelectedAnnouncementRecipients.delete(last);const option=[...event.target.options].find(item=>item.value===last);if(option)option.selected=false;
      $('adminAnnouncementStatus').textContent='Limite de 100 destinataires par annonce. Le dernier choix a été retiré.';
    }
    renderAnnouncementRecipientPicker();
  });
  $('adminUsersPrev')?.addEventListener('click',()=>loadAdminConsole(adminPage-1,adminSearchValue));
  $('adminUsersNext')?.addEventListener('click',()=>loadAdminConsole(adminPage+1,adminSearchValue));
  $('adminUserSearch')?.addEventListener('input',()=>{clearTimeout(adminSearchTimer);adminSearchTimer=setTimeout(()=>loadAdminConsole(1,$('adminUserSearch').value),350);});
  $('adminRunAiDiagnostics')?.addEventListener('click',async()=>{
    const button=$('adminRunAiDiagnostics'),status=$('adminAiDiagnosticsStatus'),rows=$('adminAiDiagnosticsRows');
    button.disabled=true;status.textContent='Test des trois fournisseurs de la chaîne séquentielle…';
    rows.innerHTML='<tr><td colspan="5" class="empty-cell">Tests en cours…</td></tr>';
    try{
      const result=await adminRequest({action:'ai_provider_diagnostics'});
      const labels={OK:'OPÉRATIONNEL',NOT_CONFIGURED:'NON CONFIGURÉ',TIMEOUT:'DÉLAI DÉPASSÉ',NETWORK_ERROR:'ERREUR RÉSEAU',HTTP_ERROR:'ERREUR HTTP',INVALID_RESPONSE:'RÉPONSE INVALIDE'};
      rows.innerHTML=(result.roles||result.results||[]).map(item=>{
        const state=labels[item.status]||item.status||'INCONNU';
        const fallbackText=Array.isArray(item.fallbacks)?'Secours : '+item.fallbacks.map(f=>f.provider+(f.configured?(f.testOk?' ✓':' · non validé'):' · non configuré')).join(' → '):null;const detail=[item.role,item.error,item.httpStatus?'HTTP '+item.httpStatus:null,fallbackText].filter(Boolean).join(' · ')||'Réponse JSON de test valide.';
        return '<tr><td>'+escapeText(item.label||item.id)+'</td><td>'+escapeText(item.model||'—')+'</td><td><span class="admin-state '+(item.ok?'is-online':'is-offline')+'">'+escapeText(state)+'</span></td><td>'+(Number.isFinite(Number(item.latencyMs))?escapeText(String(item.latencyMs)+' ms'):'—')+'</td><td>'+escapeText(detail)+'</td></tr>';
      }).join('')||'<tr><td colspan="5" class="empty-cell">Aucun résultat retourné.</td></tr>';
      const ok=(result.results||[]).filter(item=>item.ok).length,total=(result.results||[]).length;const roleCount=(result.roles||[]).length;
      status.textContent='Test terminé · '+ok+'/'+total+' fournisseurs répondent ; '+roleCount+' rôles sont configurés · '+(result.checkedAt?new Date(result.checkedAt).toLocaleString('fr-FR'):'');
      status.dataset.state=ok===total?'ready':ok?'warning':'error';
    }catch(error){status.textContent='Diagnostic impossible : '+error.message;status.dataset.state='error';rows.innerHTML='<tr><td colspan="5" class="empty-cell">Le serveur n’a pas pu exécuter le diagnostic.</td></tr>';}
    finally{button.disabled=false;}
  });
  $('adminCheckTelegramBot')?.addEventListener('click',async()=>{
    const button=$('adminCheckTelegramBot'),status=$('adminTelegramBotCheckStatus');button.disabled=true;status.textContent='Interrogation sécurisée de Telegram…';
    try{const result=await adminRequest({action:'telegram_bot_check'});if(result.valid&&result.webhook?.configured){status.textContent=`Token valide · Bot : ${result.bot.first_name}${result.bot.username?' (@'+result.bot.username+')':''} · Webhook configuré${result.webhook.last_error?' · Dernière erreur Telegram : '+result.webhook.last_error:''}`;status.dataset.state='ready';}else if(result.valid){status.textContent=`Token valide, mais liaison entrante non prête : ${result.message||'Webhook non configuré.'}`;status.dataset.state='error';}else{status.textContent=result.message||'Telegram n’a pas validé le token.';status.dataset.state='error';}}
    catch(error){status.textContent='Contrôle impossible : '+error.message;status.dataset.state='error';}
    finally{button.disabled=false;}
  });
  $('adminCreateAnnouncement')?.addEventListener('click',async()=>{
    const status=$('adminAnnouncementStatus');
    try{
      const endsValue=$('adminAnnouncementEndsAt').value,audience=$('adminAnnouncementAudience')?.value||'all';
      const recipientIds=audience==='selected'?[...adminSelectedAnnouncementRecipients.keys()]:[];
      if(audience==='selected'&&!recipientIds.length)throw new Error('Sélectionnez au moins un destinataire pour une annonce ciblée.');
      if(recipientIds.length>100)throw new Error('Une annonce ciblée est limitée à 100 destinataires.');
      const isPublished=$('adminAnnouncementPublish').checked,title=$('adminAnnouncementTitle').value.trim();
      if(!await confirmInApp({title:'Confirmer la création de cette annonce ?',message:(title||'Annonce sans titre')+'\nAudience : '+(audience==='selected'?recipientIds.length+' destinataire(s) sélectionné(s)':'tous les utilisateurs')+'\nPublication immédiate : '+(isPublished?'Oui':'Non')+'\n\n'+$('adminAnnouncementBody').value.trim().slice(0,300),confirmLabel:isPublished?'Créer et publier':'Créer le brouillon'}))return;
      status.textContent='Enregistrement…';
      const result=await adminRequest({action:'announcement_create',title:$('adminAnnouncementTitle').value,body:$('adminAnnouncementBody').value,category:$('adminAnnouncementCategory').value,source_url:$('adminAnnouncementUrl').value||null,ends_at:endsValue?new Date(endsValue).toISOString():null,is_published:isPublished,audience,recipient_ids:recipientIds});
      $('adminAnnouncementTitle').value='';$('adminAnnouncementBody').value='';$('adminAnnouncementEndsAt').value='';adminSelectedAnnouncementRecipients.clear();renderAnnouncementRecipientPicker();status.textContent=`Annonce ${audience==='selected'?'ciblée · '+(result.recipient_count||recipientIds.length)+' destinataire(s)':'générale · tous les utilisateurs'} enregistrée.`+(result.telegram?.status==='sent'||result.telegram?.status==='partial'||result.telegram?.status==='failed'?` Telegram : ${result.telegram.sent||0} envoyé(s), ${result.telegram.failed||0} échec(s).`:'');showInAppNotice('Annonce créée avec succès.',{type:'success'});await loadAdminConsole(adminPage,adminSearchValue);
    }catch(error){status.textContent=error.message;showInAppNotice(error.message,{type:'error'});}
  });
  window.addEventListener('aurevia:adminchange',e=>{if(e.detail?.isAdmin)loadAdminConsole(1,adminSearchValue);});
  $('refreshScenarioWatch')?.addEventListener('click',refreshScenarioWatchList);
  $('saveMyAnalysis').addEventListener('click',saveMyAnalysis);
  $('saveFinalScenario')?.addEventListener('click',()=>saveScenarioFromUi('synthesis'));
  $('saveAiScenarioDirect')?.addEventListener('click',()=>saveScenarioFromUi('ai'));
  $('scenarioFinalSummary')?.addEventListener('input',()=>{if($('scenarioSaveStatus'))$('scenarioSaveStatus').textContent='Synthèse modifiée non enregistrée. Le brouillon est conservé sur cet appareil.';saveScenarioDraft();});
  $('structureScenarioText')?.addEventListener('click',structureScenarioSummary);
  $('restoreScenarioDraft')?.addEventListener('click',restoreScenarioDraft);
  $('compareMyAnalysis').addEventListener('click',compareMyAnalysis);
  updateScenarioEditorMeta();
  if(localStorage.getItem('aurevia_scenario_summary_draft'))restoreScenarioDraft();
  $('myAnalysisInstrument')?.addEventListener('change',updateScenarioEditorMeta);
  $('myAnalysisDirection')?.addEventListener('change',updateScenarioEditorMeta);
  $('clearAnalysisHistory').addEventListener('click',async()=>{if(!await confirmInApp({title:'Effacer l’historique des confrontations ?',message:'Toutes les comparaisons enregistrées sur cet appareil seront supprimées. Cette action est irréversible.',confirmLabel:'Effacer l’historique',danger:true}))return;try{localStorage.removeItem('aurevia_analysis_history');renderAnalysisHistory();showInAppNotice('Historique des confrontations effacé.',{type:'success'});}catch(error){showInAppNotice('Impossible d’effacer l’historique : '+error.message,{type:'error'});}});
  $('createPositionBtn').addEventListener('click',createPositionFromForm);
  $('validationMode')?.addEventListener('change',updateValidationModeHelp);$('validationCalcType')?.addEventListener('change',updateValidationContractFields);$('confirmTradeValidation')?.addEventListener('click',confirmTradeValidation);$('cancelTradeValidation')?.addEventListener('click',()=>{pendingValidationScenario=null;$('validationTradeNav').hidden=true;document.querySelector('[data-page="marches"]')?.click();});updateValidationModeHelp();updateValidationContractFields();
  $('generateTelegramCode').addEventListener('click',async()=>{const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const generate=$('generateTelegramCode'),unlink=$('unlinkTelegramAccount'),save=$('saveTelegramPrefs'),test=$('sendTelegramTest');if(!await confirmInApp({title:'Générer un code de liaison Telegram ?',message:'AUREVIA va créer un code temporaire valable 10 minutes pour relier votre conversation privée avec @AureviaCopilotBot.',confirmLabel:'Générer le code'}))return;if(String(window.__aureviaUserId||'').trim()!==ownerId)return;try{generate.disabled=true;$('telegramPairStatus').textContent='Génération du code…';const code=await createTelegramPairingCode(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;$('telegramPairCode').textContent=code;$('telegramPairStatus').textContent='Code valable 10 minutes. Envoyez /start '+code+' au bot officiel.';unlink.disabled=false;save.disabled=false;test.disabled=false;for(let attempt=0;attempt<10;attempt++){await new Promise(resolve=>setTimeout(resolve,2000));if(String(window.__aureviaUserId||'').trim()!==ownerId)return;const connection=await loadTelegramPreferences(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(connection?.chat_id){$('telegramConnectionStatus').textContent='Telegram connecté · conversation privée vérifiée.';$('telegramPairStatus').textContent='Liaison confirmée. Vous pouvez enregistrer vos préférences et envoyer un test.';showInAppNotice('Liaison Telegram confirmée.',{type:'success'});break;}}if(String(window.__aureviaUserId||'').trim()===ownerId)await refreshTelegramHomeNotice();}catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId){$('telegramPairStatus').textContent='Connexion Telegram impossible : '+error.message;showInAppNotice('Génération du code Telegram impossible : '+error.message,{type:'error'});}}finally{generate.disabled=false;}});
  $('unlinkTelegramAccount')?.addEventListener('click',async()=>{
    const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const button=$('unlinkTelegramAccount'),status=$('telegramConnectionStatus');
    if(!await confirmInApp({title:'Délier Telegram ?',message:'Les notifications vers cette conversation seront arrêtées. Votre compte AUREVIA, vos trades et votre journal resteront intacts.',confirmLabel:'Délier Telegram',danger:true}))return;
    if(String(window.__aureviaUserId||'').trim()!==ownerId)return;button.disabled=true;status.textContent='Déliaison en cours…';
    try{
      const result=await unlinkTelegramAccount(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
      const verified=await loadTelegramPreferences(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(verified?.chat_id)throw new Error('La liaison Telegram est toujours présente côté serveur. Réessayez ou contactez le support.');
      status.textContent='Compte Telegram délié. Les notifications vers cette conversation sont arrêtées.'+(result.warning?' '+result.warning:'');
      $('telegramPairCode').textContent='Aucun code généré.';
      $('telegramPairStatus').textContent='Vous pouvez relier un compte Telegram à tout moment.';
      button.disabled=true;$('saveTelegramPrefs').disabled=true;$('sendTelegramTest').disabled=true;$('generateTelegramCode').disabled=false;
      $('notifyAll').checked=false;$('notifySignals').checked=true;$('notifyEconomic').checked=false;$('notifyProductAnnouncements').checked=false;await refreshTelegramHomeNotice();
    }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId){status.textContent='Déliaison impossible : '+error.message;button.disabled=false;}}
  });
  $('saveTelegramPrefs').addEventListener('click',async()=>{const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const prefs={all:$('notifyAll').checked,signals:$('notifySignals').checked,economic:$('notifyEconomic').checked,productAnnouncements:$('notifyProductAnnouncements').checked};if(!await confirmInApp({title:'Enregistrer les préférences Telegram ?',message:'Notifications générales : '+(prefs.all?'Activées':'Désactivées')+'\nSignaux : '+(prefs.signals?'Activés':'Désactivés')+'\nActualités économiques : '+(prefs.economic?'Activées':'Désactivées')+'\nAnnonces produit : '+(prefs.productAnnouncements?'Activées':'Désactivées'),confirmLabel:'Enregistrer les préférences'}))return;if(String(window.__aureviaUserId||'').trim()!==ownerId)return;try{await saveTelegramPreferences(prefs,ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;$('telegramConnectionStatus').textContent='Préférences enregistrées.';showInAppNotice('Préférences Telegram enregistrées.',{type:'success'});}catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId){$('telegramConnectionStatus').textContent=error.message;showInAppNotice(error.message,{type:'error'});}}});
  $('sendTelegramTest')?.addEventListener('click',async()=>{const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const status=$('telegramTestStatus');if(!await confirmInApp({title:'Envoyer un message de test Telegram ?',message:'AUREVIA enverra un message de vérification dans votre conversation privée avec @AureviaCopilotBot.',confirmLabel:'Envoyer le test'}))return;if(String(window.__aureviaUserId||'').trim()!==ownerId)return;status.textContent='Envoi du test en cours…';$('sendTelegramTest').disabled=true;try{const result=await sendTelegramTest(ownerId);if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(!result.sent)throw new Error(result.reason||'Telegram n’a pas confirmé l’envoi.');status.textContent='Test accepté par Telegram. Vérifiez votre conversation avec @AureviaCopilotBot.';showInAppNotice('Message de test accepté par Telegram.',{type:'success'});}catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId){status.textContent='Échec du test : '+error.message;showInAppNotice('Échec du test Telegram : '+error.message,{type:'error'});}}finally{if(String(window.__aureviaUserId||'').trim()===ownerId)$('sendTelegramTest').disabled=false;}});
  $('posMode').addEventListener('change',()=>{$('posModeHelp').textContent=$('posMode').value==='unique'?'Position unique : le lot saisi est réparti entre les TP sélectionnés.':'Trades séparés : le lot saisi est appliqué individuellement à chaque TP sélectionné.';});
  const syncOrderFields=()=>{const type=$('posOrderType').value;const isBuy=type.startsWith('BUY '),isSell=type.startsWith('SELL '),isStop=type.includes('STOP'),isLimit=type.endsWith('LIMIT');if(isBuy||isSell)$('posDirection').value=isBuy?'BUY':'SELL';$('posTriggerWrap').hidden=!isStop;$('posLimitWrap').hidden=!(isLimit||type.includes('STOP LIMIT'));$('posExpiryWrap').hidden=type==='MARKET';$('posTrigger').required=isStop;$('posLimit').required=isLimit||type.includes('STOP LIMIT');$('posTrigger').disabled=!isStop;$('posLimit').disabled=!(isLimit||type.includes('STOP LIMIT'));$('posExpiry').disabled=type==='MARKET';$('posLimit').placeholder=type.includes('STOP LIMIT')?'Prix limite après déclenchement':'Prix d’entrée limite';};
  $('posOrderType').addEventListener('change',syncOrderFields);$('posDirection').addEventListener('change',()=>{const type=$('posOrderType').value;if(type!=='MARKET'&&((type.startsWith('BUY')&&$('posDirection').value==='SELL')||(type.startsWith('SELL')&&$('posDirection').value==='BUY')))$('posOrderType').value='MARKET';syncOrderFields();});syncOrderFields();
  $('reduceMotion').addEventListener('change',e=>{localStorage.setItem('aurevia_reduce_motion',e.target.checked?'1':'0');document.documentElement.classList.toggle('reduce-motion',e.target.checked);window.dispatchEvent(new CustomEvent('aurevia:motionchange',{detail:{reduced:e.target.checked}}));});
  $('reduceMotion').checked=localStorage.getItem('aurevia_reduce_motion')==='1';document.documentElement.classList.toggle('reduce-motion',$('reduceMotion').checked);initAppInstallation();
}
async function refreshLicenseAccess(expectedUserId=null){
 const ownerId=expectedUserId||String(window.__aureviaUserId||'').trim();if(expectedUserId&&String(window.__aureviaUserId||'').trim()!==expectedUserId)return false;const token=await getAnalysisAccessToken();if(!token||String(window.__aureviaUserId||'').trim()!==ownerId)return false;
 try{
  const response=await fetch('/api/license',{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
  const state=await response.json().catch(()=>({}));if(String(window.__aureviaUserId||'').trim()!==ownerId)return false;
  if(!response.ok||state.ok!==true)throw new Error(state.error||'Vérification de licence indisponible.');
  window.__aureviaLicense=state;updateLicenseGate(state);return ['trial','licensed'].includes(state.status);
 }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId)updateLicenseGate({status:'unavailable',message:error.message});return false;}
}
function updateLicenseGate(state){
 const gate=$('licenseRequiredGate');if(!gate)return;
 const isAdmin=state?.plan==='admin';
 const settingsLicensePanel=$('settingsLicensePanel');if(settingsLicensePanel)settingsLicensePanel.hidden=isAdmin;
 const active=window.__aureviaAuthenticated&&['trial','licensed'].includes(state?.status);
 gate.hidden=!window.__aureviaAuthenticated||active;
 const status=$('licenseGateStatus');
 if(status){
  if(state?.status==='expired')status.textContent='Votre période d’essai de 3 jours est terminée. Saisissez une clé de licence fournie par KOMI Group pour retrouver l’accès.';
  else if(state?.status==='suspended')status.textContent='Votre licence est suspendue. Contactez le support KOMI Group.';
  else if(state?.status==='revoked')status.textContent='Cette licence a été révoquée. Contactez le support KOMI Group.';
  else status.textContent=state?.message||'Le statut de votre licence ne peut pas être vérifié pour le moment.';
 }
 const trial=$('licenseTrialInfo'),settingsStatus=$('settingsLicenseStatus');
 if(trial){
  if(state?.status==='trial'&&state.trial_expires_at)trial.textContent=`Démo gratuite active jusqu’au ${new Date(state.trial_expires_at).toLocaleString('fr-FR')} · ${state.days_remaining??'—'} jour(s) restant(s).`;
  else if(state?.status==='licensed')trial.textContent=state.plan==='admin'?'Accès administrateur KOMI Group.':`Licence active${state.expires_at?' jusqu’au '+new Date(state.expires_at).toLocaleDateString('fr-FR'): ' sans date d’expiration'}.`;
  else if(state?.status)trial.textContent=`Statut de licence : ${state.status}.`;
 }
 if(settingsStatus){
  if(state?.status==='trial')settingsStatus.textContent='Démo active · vous pouvez saisir une clé dès maintenant pour activer votre licence.';
  else if(state?.status==='licensed')settingsStatus.textContent='Licence active'+(state.expires_at?' jusqu’au '+new Date(state.expires_at).toLocaleDateString('fr-FR'):'.');
  else settingsStatus.textContent=state?.message||'Saisissez votre clé de licence pour activer votre accès.';
 }
}
async function activateUserLicense(inputId='licenseKeyInput',buttonId='activateLicenseBtn',statusId='licenseGateStatus'){
 const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;const button=$(buttonId),input=$(inputId),status=$(statusId);
 const key=String(input?.value||'').trim().toUpperCase();
 if(!key){if(status)status.textContent='Saisissez votre clé de licence.';return;}
 const token=await getAnalysisAccessToken();if(String(window.__aureviaUserId||'').trim()!==ownerId)return;if(!token){if(status)status.textContent='Reconnectez-vous pour activer votre licence.';return;}
 if(button){button.disabled=true;button.textContent='Vérification…';}
 try{
  const response=await fetch('/api/license',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({license_key:key}),cache:'no-store'});
  const result=await response.json().catch(()=>({}));if(String(window.__aureviaUserId||'').trim()!==ownerId)return;
  if(!response.ok||result.ok!==true)throw new Error(({INVALID_KEY:'Clé invalide ou inconnue.',LICENSE_EXPIRED:'Cette licence a expiré.',LICENSE_SUSPENDED:'Cette licence est suspendue.',LICENSE_REVOKED:'Cette licence a été révoquée.',LICENSE_UNAVAILABLE:'Cette licence n’est pas disponible.'})[result.code]||result.error||'Activation impossible.');
  window.__aureviaLicense=result;updateLicenseGate(result);if(input)input.value='';
  if(status)status.textContent='Licence activée. Chargement de votre espace AUREVIA…';
  location.reload();
 }catch(error){if(String(window.__aureviaUserId||'').trim()===ownerId&&status)status.textContent=error.message;}
 finally{if(button){button.disabled=false;button.textContent='Activer ma licence';}}
}
let authenticatedBooted=false;
function bootAuthenticatedApp(){if(authenticatedBooted||!window.__aureviaAuthenticated)return;const ownerId=String(window.__aureviaUserId||'').trim();if(!ownerId)return;authenticatedBooted=true;refreshAccountCurrency();refreshBrokerProfile();refreshTelegramHomeNotice();restoreMyAnalysis();refreshScenarioWatchList();setInterval(()=>{if(window.__aureviaAuthenticated)refreshScenarioWatchList();},60000);initJournal();renderJournal();syncManualJournalToSupabase(loadJournalTrades(),ownerId).then(cloud=>{if(String(window.__aureviaUserId||'').trim()!==ownerId||cloud.reason==='account_changed')return;mergeJournalTrades(cloud.entries);renderJournal();renderJournalStats();}).catch(error=>{if(String(window.__aureviaUserId||'').trim()===ownerId)console.warn('Synchronisation du journal manuel différée :',error.message);});renderPositions();renderLinkedJournal();flushTradeSyncQueue();setInterval(()=>{if(window.__aureviaAuthenticated)flushTradeSyncQueue();},30000);setInterval(()=>{if(window.__aureviaAuthenticated&&document.querySelector('[data-page-view="marches"]')?.classList.contains('active'))refreshSelectedQuote();},60000);setInterval(async()=>{if(!window.__aureviaAuthenticated)return;try{const restored=await restoreTradeGroupsFromSupabase(String(window.__aureviaUserId||''));if(restored.restored){mergeRestoredTradeGroups(restored.groups,restored.journal);renderPositions();renderLinkedJournal();}}catch(error){console.warn('Actualisation du suivi cloud indisponible :',error.message);}},60000);syncMarketAvailability();mountTradingView();mountDxyChart();if(document.querySelector('[data-page-view="dxy"]')?.classList.contains('active'))refreshDxyOverview();refreshSelectedQuote();$('chartStatus').textContent='Données en attente · lancez une analyse pour interroger Twelve Data';$('chartSource').textContent='TradingView · données OHLC chargées à la demande';$('signalState').textContent='WAIT';$('signalExplain').textContent='Aucune requête de marché au démarrage. Appuyez sur Analyser pour lancer le pipeline obligatoire H4 → H1 → M30 → M15 (jusqu’à 500 bougies M15 clôturées). Gemini rend la décision finale ; M5 confirme séparément l’entrée après mitigation.';$('mtfRows').innerHTML='<tr><td colspan="4" class="empty-cell">En attente du lancement manuel de l’analyse.</td></tr>';syncMarketAvailability();}
function init(){bindEvents();bindPositionContractFields();updateClock();setInterval(updateClock,1000);populateBrokerProfileInstruments();if('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('/sw.js').catch(()=>{});initAuth().then(()=>{if(window.__aureviaAuthenticated&&['trial','licensed'].includes(window.__aureviaLicense?.status))bootAuthenticatedApp();}).catch(error=>console.warn('Initialisation AUREVIA différée :',error?.message||error));}
init();
