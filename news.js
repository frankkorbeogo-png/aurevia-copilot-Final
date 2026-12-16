function el(tag,className,text){
 const node=document.createElement(tag);
 if(className)node.className=className;
 if(text!==undefined)node.textContent=String(text);
 return node;
}

export function initEconomicCalendar(container){
 if(!container)return ()=>{};
 let disposed=false,timer=null,observer=null,loadId=0;
 const section=el('section','aurevia-calendar-tv');
 const heading=el('div','calendar-tv-heading','Calendrier économique');
 const description=el('p','calendar-tv-description','Calendrier mondial fourni exclusivement par TradingView.');
 const status=el('p','calendar-tv-status','Chargement du calendrier TradingView…');
 const mount=el('div','aurevia-calendar-tv-mount');
 const actions=el('div','calendar-tv-actions');
 const sourceLink=el('a','small-btn','Ouvrir le calendrier TradingView');
 sourceLink.href='https://www.tradingview.com/economic-calendar/';
 sourceLink.target='_blank';
 sourceLink.rel='noopener noreferrer';
 const retry=el('button','small-btn','Recharger TradingView');
 retry.type='button';
 actions.append(sourceLink,retry);
 section.append(heading,description,status,mount,actions);
 container.replaceChildren(section);
 const load=()=>{
  if(disposed)return;
  const current=++loadId;
  if(timer)clearTimeout(timer);
  if(observer)observer.disconnect();
  mount.replaceChildren();
  const widget=el('div','tradingview-widget-container');
  widget.style.width='100%';
  widget.style.height='min(760px, 78vh)';
  widget.style.minHeight='520px';
  const inner=el('div','tradingview-widget-container__widget');
  inner.style.width='100%';
  inner.style.height='100%';
  widget.append(inner);
  const script=document.createElement('script');
  script.type='text/javascript';
  script.src='https://s3.tradingview.com/external-embedding/embed-widget-events.js';
  script.async=true;
  script.text=JSON.stringify({colorTheme:'dark',isTransparent:false,locale:'fr',importanceFilter:'-1,0,1',width:'100%',height:'100%'});
  script.onerror=()=>{
   if(!disposed&&current===loadId)status.textContent='TradingView est temporairement indisponible. Utilisez le lien officiel ou réessayez.';
  };
  widget.append(script);
  mount.replaceChildren(widget);
  status.textContent='Connexion à TradingView…';
  observer=new MutationObserver(()=>{
   if(inner.querySelector('iframe')){
    if(timer)clearTimeout(timer);
    status.textContent='Calendrier TradingView chargé.';
   }
  });
  observer.observe(mount,{childList:true,subtree:true});
  timer=setTimeout(()=>{
   if(!disposed&&current===loadId&&!inner.querySelector('iframe'))status.textContent='Le widget TradingView tarde à répondre. Vous pouvez le recharger ou ouvrir le calendrier officiel.';
  },15000);
 };
 retry.addEventListener('click',load);
 load();
 return ()=>{
  disposed=true;
  loadId++;
  if(timer)clearTimeout(timer);
  if(observer)observer.disconnect();
  container.replaceChildren();
 };
}
