import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
const sw=await readFile(new URL('../sw.js',import.meta.url),'utf8');
test('l’interface expose les treize espaces fonctionnels',()=>{const pages=[...html.matchAll(/data-page-view="([^"]+)"/g)].map(x=>x[1]);assert.equal(new Set(pages).size,13);for(const page of ['accueil','marches','risque','journal','positions','validation-trade','dxy','actualites','annonces','telegram','parametres','guide','admin'])assert.ok(pages.includes(page));});
test('le logo officiel, le décor cosmique et le réglage mobile sont présents',()=>{assert.match(html,/assets\/aurevia-logo-mark\.png/);assert.match(html,/id="galaxyCanvas"/);assert.match(html,/id="reduceMotion"/);assert.match(html,/auth-brand[^]*assets\/aurevia-logo-mark\.png/);assert.match(html,/id="installAppBtn"/);});
test('le badge flottant de marque n’est pas présent dans la navigation',()=>{assert.doesNotMatch(html,/sidebar-foot|floating-brand-badge/);});
test('le service worker met en cache les modules locaux requis',()=>{for(const file of ['app.js','analysis.js','confluence.js','fibonacci.js','volume-profile.js','trade-management.js','market-catalog.js','fx-conversion.js','galaxy.js'])assert.ok(sw.includes(`/${file}`));assert.ok(sw.includes('/assets/komi-group-logo.svg'));});
test('les écrans ne demandent aucune clé API à l’utilisateur',()=>{assert.doesNotMatch(html,/GROQ_API_KEY|TWELVEDATA_API_KEY|TELEGRAM_BOT_TOKEN|SUPABASE_SERVICE_ROLE_KEY/);});

test('la console admin et son contenu sont masqués jusqu’à la vérification serveur',()=>{assert.match(html,/id="page-admin" hidden/);assert.match(html,/id="adminUnlocked" hidden/);assert.match(html,/data-page="admin"[^>]*hidden/);assert.doesNotMatch(html,/id="adminBootstrap"/);});

test('la superposition cosmique ne casse pas le header sticky ni la sidebar fixe',async()=>{const css=await readFile(new URL('../style.css',import.meta.url),'utf8');assert.match(css,/\.topbar\{[^}]*position:sticky/);assert.match(css,/\.sidebar\{[^}]*position:fixed/);assert.doesNotMatch(css,/body> :not\(\.space-scene\):not\(\.ambient\)\{position:relative/);assert.match(css,/\.mobile-nav\{display:none!important\}/);assert.doesNotMatch(html,/class="mobile-nav"/);assert.match(css,/padding-bottom:15px!important/);});
test('les onze rubriques sont des pages sœurs et non imbriquées dans Marchés',()=>{assert.match(html,/ne constitue jamais un signal d’entrée\.<\/p><\/section><\/section><\/section><section class="page-view" data-page-view="risque"/);});
test('la lisibilité de l’analyse est renforcée sur ordinateur et mobile',async()=>{const css=await readFile(new URL('../style.css',import.meta.url),'utf8');assert.match(css,/#page-marches \.analysis-form label\{font-size:15px/);assert.match(css,/#page-marches \.structure-card p\{font-size:13px/);assert.match(css,/@media\(max-width:600px\)/);});
test('le fond cosmique utilise un rendu WebGL avec profondeur 3D',async()=>{const galaxy=await readFile(new URL('../galaxy.js',import.meta.url),'utf8');assert.match(galaxy,/getContext\('webgl'/);assert.match(galaxy,/u_time/);assert.match(galaxy,/perspective/);});

test('la cotation affichée est celle de la paire sélectionnée via Twelve Data',async()=>{const quote=await readFile(new URL('../netlify/functions/market-quote.mjs',import.meta.url),'utf8');assert.match(html,/id="selectedQuotePrice"/);assert.match(html,/id="analysisInstrumentSelect"/);assert.match(quote,/api\.twelvedata\.com\/quote/);assert.match(quote,/interval','1min'/);assert.match(quote,/quoteAt/);assert.match(quote,/QUOTE_STALE/);});
test('l’installation PWA dispose du déclencheur navigateur et des instructions iOS',async()=>{const app=await readFile(new URL('../app.js',import.meta.url),'utf8');assert.match(html,/id=\"installAppBtn\"/);assert.match(app,/beforeinstallprompt/);assert.match(app,/Sur iPhone/);});

test('le parcours Installation est documenté dans le Guide et le manifeste PWA fournit les tailles requises',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../manifest.webmanifest',import.meta.url),'utf8'));
  assert.match(html,/INSTALLATION[\s\S]*Installer AUREVIA COPILOT[\s\S]*iPhone \/ iPad[\s\S]*Android[\s\S]*Windows \/ macOS/);
  assert.ok(manifest.icons.some(icon=>icon.sizes==='192x192'&&icon.purpose==='any'));
  assert.ok(manifest.icons.some(icon=>icon.sizes==='512x512'&&icon.purpose==='any'));
  assert.ok(manifest.icons.some(icon=>icon.sizes==='512x512'&&icon.purpose==='maskable'));
  for(const file of ['aurevia-app-icon-192.png','aurevia-app-icon.png','aurevia-app-icon-maskable.png','aurevia-apple-touch-icon.png']){
    const {access}=await import('node:fs/promises'); await access(new URL(`../assets/${file}`,import.meta.url)); assert.ok(sw.includes(`/assets/${file}`));
  }
  assert.match(html,/apple-touch-icon[^>]*180x180/);
});

test('le même emblème officiel est affiché dans l’en-tête et dans les deux états du profil',()=>{
  assert.match(html,/class="brand"[^]*class="brand-logo" src="assets\/aurevia-logo-mark\.png"/);
  assert.match(html,/id="authSignedOut"[^]*class="auth-brand"[^]*assets\/aurevia-logo-mark\.png/);
  assert.match(html,/id="authSignedIn"[^]*class="auth-brand profile-brand"[^]*assets\/aurevia-logo-mark\.png/);
});

test('aucun appel Twelve Data automatique au démarrage : analyse uniquement à la demande',async()=>{
  const app=await readFile(new URL('../app.js',import.meta.url),'utf8');
  const init=app.match(/function init\(\)\{([\s\S]*?)\}\ninit\(\);/)?.[1]||'';
  assert.ok(init,'fonction init présente');
  assert.doesNotMatch(init,/refreshMarketQuotes\(|loadAnalysis\(/);
  assert.match(app,/Données en attente/);
  assert.match(app,/function bootAuthenticatedApp\(\)/);
  assert.match(app,/if\(!window\.__aureviaAuthenticated\)return/);
  assert.match(app,/refreshBtn[^]*loadAnalysis\(\)/);
});

test('inscription et connexion utilisateur passent exclusivement par Google',async()=>{
  const auth=await readFile(new URL('../auth.js',import.meta.url),'utf8');
  assert.match(html,/id="googleLoginBtn"/);
  assert.match(html,/id="googleSignupBtn"/);
  assert.doesNotMatch(html,/id="authEmail"|id="authPassword"|id="signUpBtn"/);
  assert.doesNotMatch(auth,/signInWithPassword|\.auth\.signUp\(|signInWithOtp|resetPasswordForEmail/);
  assert.match(auth,/signInWithOAuth\(\{provider:'google'/);
});

test('le parcours Google seul force le choix du compte et la marque OAuth est documentée',async()=>{const auth=await readFile(new URL('../auth.js',import.meta.url),'utf8');const guide=await readFile(new URL('../docs/GOOGLE_OAUTH_BRANDING.md',import.meta.url),'utf8');assert.match(auth,/queryParams:\{prompt:'select_account'\}/);assert.match(guide,/Google Auth Platform – Branding/);assert.match(guide,/assets\/aurevia-google-oauth-logo\.jpg/);});
test('le statut administrateur vient du backend et non du rôle local du profil',async()=>{const auth=await readFile(new URL('../auth.js',import.meta.url),'utf8');const api=await readFile(new URL('../netlify/functions/admin-api.mjs',import.meta.url),'utf8');assert.match(auth,/\/api\/admin\?verify=1/);assert.match(api,/aurevia_is_admin/);assert.doesNotMatch(auth,/select\('display_name,role'\)/);});

test('le bouton Analyser est visible, accessible et relié au moteur de chargement', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(html, /id=\"analyzeBtn\"[^>]*>[^<]*Analyser le marché/);
  assert.match(html, /id=\"analyzeStatus\"[^>]*aria-live=\"polite\"/);
  assert.match(app, /analyzeBtn.*addEventListener\('click',\(\)=>loadAnalysis\(\)\)/);
  assert.match(app, /Analyse en cours/);
});

test('les horaires des sessions sont affichés en heure du Burkina Faso avec DST IANA', async () => {
  const app = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /function zoneOffsetMinutes/);
  assert.match(app, /heure Burkina Faso \(UTC\)/);
  assert.match(app, /Europe\/London/);
  assert.match(app, /America\/New_York/);
});

test('les quatre historiques du pipeline sont chargés en parallèle et M5 reste séparé',async()=>{
 const analysis=await readFile(new URL('../analysis.js',import.meta.url),'utf8');
 assert.match(analysis,/H4:\{interval:'4h',count:42\}/);assert.match(analysis,/H1:\{interval:'1h',count:168\}/);
 assert.match(analysis,/M30:\{interval:'30min',count:336\}/);assert.match(analysis,/M15:\{interval:'15min',count:500\}/);
 assert.match(analysis,/Promise\.allSettled/);assert.match(analysis,/Les quatre unités sont nécessaires au pipeline séquentiel/);
 assert.doesNotMatch(analysis,/M5:'5min'/);
});


test('AUREVIA bloque tout l’espace tant qu’un compte Google n’est pas authentifié',async()=>{
  const auth=await readFile(new URL('../auth.js',import.meta.url),'utf8');
  assert.match(html,/<body class="auth-required">/);
  assert.match(html,/id="authRequiredGate"[^]*id="googleLoginGateBtn"/);
  assert.match(html,/ordinateur[^]*Tablette[^]*Téléphone/i);
  assert.match(auth,/document\.body\.classList\.add\('auth-required'\)/);
  assert.match(auth,/document\.body\.classList\.toggle\('auth-required',!logged\)/);
  assert.match(auth,/gate\.hidden=logged/);
  assert.match(auth,/googleLoginGateBtn/);
  assert.match(auth,/googleSignupGateBtn/);
  assert.match(auth,/window\.__aureviaAuthenticated=logged/);
});


test('connexion et inscription Google sont deux parcours distincts et l’inscription refuse un compte déjà existant',async()=>{
  const auth=await readFile(new URL('../auth.js',import.meta.url),'utf8');
  assert.match(html,/id="googleLoginGateBtn"/);
  assert.match(html,/id="googleSignupGateBtn"/);
  assert.match(html,/id="googleLoginBtn"/);
  assert.match(html,/id="googleSignupBtn"/);
  assert.match(auth,/bindGoogleAuth\('googleLoginGateBtn','login'\)/);
  assert.match(auth,/bindGoogleAuth\('googleSignupGateBtn','signup'\)/);
  assert.match(auth,/consumeAuthIntent\(session\.user\)/);
  assert.match(auth,/EXISTING_ACCOUNT/);
  assert.match(auth,/Cette adresse Google possède déjà un compte AUREVIA/);
  assert.match(auth,/sessionStorage\.setItem\('aurevia_auth_intent'/);
});

test('le centre d’annonces expose filtres, badge et actions de lecture',async()=>{const app=await readFile(new URL('../app.js',import.meta.url),'utf8');const auth=await readFile(new URL('../auth.js',import.meta.url),'utf8');assert.match(html,/data-page="annonces"/);assert.match(html,/id="announcementUnreadBadge"/);assert.match(html,/data-announcement-filter="unread"/);assert.match(app,/markAllAnnouncementsAsRead/);assert.match(auth,/from\('announcement_reads'\)/);assert.match(auth,/ignoreDuplicates:true/);});
test('la migration annonce conserve les annonces publiées expirées et isole les lectures par utilisateur',async()=>{const sql=await readFile(new URL('../supabase/migrations/20261112132006_announcement_reads_and_history_access.sql',import.meta.url),'utf8');assert.match(sql,/is_published = true/);assert.match(sql,/announcement_reads/);assert.match(sql,/auth\.uid\(\) = user_id/);assert.match(sql,/aurevia_session_is_active\(\)/);});

test('la devise du compte est définie une fois dans les paramètres et réutilisée pour chaque position',async()=>{const app=await readFile(new URL('../app.js',import.meta.url),'utf8');const auth=await readFile(new URL('../auth.js',import.meta.url),'utf8');const engine=await readFile(new URL('../contract-engine.js',import.meta.url),'utf8');assert.doesNotMatch(html,/id="brokerSettingsPanel"/);assert.doesNotMatch(html,/id="posBrokerName"|id="posAccountType"|id="posAccountCurrency"/);assert.match(html,/id="profileAccountCurrency"/);assert.match(html,/id="accountCurrencyNotice"/);assert.doesNotMatch(html,/id="posConversion"/);assert.match(html,/id="posContract"/);assert.match(html,/id="posCalculationType"/);assert.match(app,/readPositionContractSpec/);assert.match(app,/accountCurrency\|\|''/);assert.match(auth,/account_currency/);assert.match(engine,/calculationType/);assert.match(engine,/pointValue/);assert.match(engine,/tickValue/);});

test('le build publie le moteur universel de calcul contractuel',async()=>{const build=await readFile(new URL('../scripts/build.mjs',import.meta.url),'utf8');const sw=await readFile(new URL('../sw.js',import.meta.url),'utf8');assert.match(build,/contract-engine\.js/);assert.match(sw,/contract-engine\.js/);});

test('le profil broker est centralisé dans Paramètres et jamais ressaisi dans Capital ou Positions',async()=>{
  const settingsStart=html.indexOf('<section class="panel" id="brokerProfileSettings">');
  const settingsEnd=html.indexOf('</section>',settingsStart);
  const capitalStart=html.indexOf('data-page-view="risque"');
  const capitalEnd=html.indexOf('data-page-view="journal"',capitalStart);
  const positionsStart=html.indexOf('data-page-view="positions"');
  const positionsEnd=html.indexOf('data-page-view="validation-trade"',positionsStart);
  const settings=html.slice(settingsStart,settingsEnd);
  const capital=html.slice(capitalStart,capitalEnd);
  const positions=html.slice(positionsStart,positionsEnd);
  assert.ok(!settings.includes('id="riskBrokerName"'));
  assert.ok(!settings.includes('id="riskAccountType"'));
  assert.ok(!settings.includes('id="saveBrokerAccountProfile"'));
  assert.ok(settings.includes('id="brokerProfileInstrument"'));
  assert.ok(!capital.includes('id="riskBrokerName"'));
  assert.ok(!capital.includes('id="riskAccountType"'));
  for(const id of ['unitValue','riskMinLot','riskLotStep','riskMaxLot','riskLeverage']){
    const fieldIndex=capital.indexOf('id="'+id+'"');
    const labelStart=capital.lastIndexOf('<label',fieldIndex);
    assert.ok(fieldIndex>=0&&capital.slice(labelStart,fieldIndex).startsWith('<label hidden>'),id+' doit être masqué dans le calculateur capital');
  }
  assert.ok(capital.includes('id="riskBrokerProfileStatus"'));
  const app=await readFile(new URL('../app.js',import.meta.url),'utf8');
  assert.ok(app.includes('async function applyRiskBrokerProfile(instrument,ownerId)'));
  assert.ok(app.includes("brokerSpec.calculationType==='contract'&&quoteCurrency!==accountCurrency"));
  assert.ok(app.includes("if(calculationType==='contract'&&quoteCurrency&&quoteCurrency!==accountCurrency)"));
  assert.ok(!positions.includes('id="posBrokerName"'));
  assert.ok(!positions.includes('id="posAccountType"'));
  assert.ok(positions.includes('id="legacyPositionBrokerFields" hidden disabled'));
  assert.ok(positions.includes('id="posContract"'));
});
test('la validation et le suivi des positions reprennent les spécifications enregistrées par instrument',async()=>{
  const app=await readFile(new URL('../app.js',import.meta.url),'utf8');
  assert.ok(app.includes('loadBrokerSettings(scenario.instrument,ownerId)'));
  assert.ok(app.includes('async function applyBrokerProfileToPosition(instrument,ownerId)'));
  assert.ok(app.includes("await applyBrokerProfileToPosition($('posInstrument').value,ownerId)"));
  assert.ok(app.includes('Aucune spécification broker enregistrée pour'));
});
test('le logo de marque reste visible sans fusion d’écran avec le fond galactique',async()=>{
  const css=await readFile(new URL('../style.css',import.meta.url),'utf8');
  assert.ok(css.includes('.brand-logo{display:block!important'));
  assert.ok(css.includes('mix-blend-mode:normal!important'));
});

test('tous les logos affichés par l’interface sont présents dans les assets',async()=>{
 const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
 const komi=await readFile(new URL('../assets/komi-group-logo.svg',import.meta.url),'utf8');
 const aurevia=await readFile(new URL('../assets/aurevia-logo-mark.png',import.meta.url));
 assert.ok(html.includes('assets/komi-group-logo.svg'));
 assert.ok(komi.includes('<svg')&&komi.includes('KOMI Group'));
 assert.ok(aurevia.byteLength>1000);
});

test('le calculateur de position reste disponible sans le panneau equity et limites',()=>{
 const start=html.indexOf('data-page-view="risque"'),end=html.indexOf('data-page-view="journal"',start),capital=html.slice(start,end);
 assert.ok(capital.includes('id="riskInstrument"'));
 assert.ok(capital.includes('id="riskAmount"'));
 assert.ok(capital.includes('id="calculateRisk"'));
 for(const id of ['riskAccountControls','riskEquity','riskMarginUsed','riskPeakEquity','riskDailyLossLimit','riskWeeklyLossLimit','saveRiskControls'])assert.ok(!capital.includes('id="'+id+'"'),id+' ne doit plus être affiché');
});

test('le guide ne référence plus la gestion equity/limites retirée et renvoie vers le profil broker',()=>{
 const guide=html.slice(html.indexOf('MÉTHODE AUREVIA'));
 assert.doesNotMatch(guide,/limites de pertes quotidiennes|limites de pertes hebdomadaires|Suivi de l’equity/);
 assert.match(guide,/Profil broker &amp; devise/);
});
