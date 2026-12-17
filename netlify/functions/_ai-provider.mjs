// Registre IA serveur AUREVIA : Gemini > OpenRouter > Cloudflare > Groq pour le fallback générique.
// Les collaborations M15/M5 définissent leur propre rôle et ordre de contrôle par fournisseur.
const env = (name) => {
  let value = '';
  try { value = globalThis.Netlify?.env?.get?.(name) || ''; } catch {}
  return String(value || process.env[name] || '').trim();
};
const PROVIDER_TIMEOUT_MS = 8500;
const TOTAL_BUDGET_MS = 28000;
const PROVIDER_TIMEOUTS = { gemini: 8500, openrouter: 8500, cloudflare: 9000, groq: 7000, zai: 8500 };

export function configuredAIProviders() {
  const providers = [];
  if (env('GEMINI_API_KEY')) providers.push({
    id: 'gemini', name: 'Gemini', key: env('GEMINI_API_KEY'),
    model: env('GEMINI_MODEL') || 'gemini-3.8-flash',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
  });
  if (env('OPENROUTER_API_KEY')) providers.push({
    id: 'openrouter', name: 'OpenRouter', key: env('OPENROUTER_API_KEY'),
    model: env('OPENROUTER_MODEL') || 'nvidia/nemotron-3-ultra-550b-a55b:free',
    url: 'https://openrouter.ai/api/v1/chat/completions'
  });
  if (env('CLOUDFLARE_API_TOKEN') && env('CLOUDFLARE_ACCOUNT_ID')) providers.push({
    id: 'cloudflare', name: 'Cloudflare', key: env('CLOUDFLARE_API_TOKEN'),
    model: env('CLOUDFLARE_MODEL') || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    url: `https://api.cloudflare.com/client/v4/accounts/${env('CLOUDFLARE_ACCOUNT_ID')}/ai/v1/chat/completions`
  });
  if (env('GROQ_API_KEY')) providers.push({
    id: 'groq', name: 'Groq', key: env('GROQ_API_KEY'),
    model: env('GROQ_MODEL') || 'openai/gpt-oss-120b',
    url: 'https://api.groq.com/openai/v1/chat/completions'
  });
  if (env('ZAI_API_KEY')) providers.push({
    id: 'zai', name: 'Z.AI · GLM-4.7-Flash', key: env('ZAI_API_KEY'),
    model: env('ZAI_MODEL') || 'glm-4.7-flash',
    url: env('ZAI_BASE_URL') || 'https://api.z.ai/api/paas/v4/chat/completions'
  });
  return providers;
}

function parseModelJson(content) {
  const raw=String(content||'').trim().replace(/^\\uFEFF/,'').replace(/^```(?:json)?\\s*/i,'').replace(/\\s*```$/,'').trim();
  const candidates=[raw],firstBrace=raw.indexOf('{'),lastBrace=raw.lastIndexOf('}');
  if(firstBrace>=0&&lastBrace>firstBrace&&raw.slice(firstBrace,lastBrace+1)!==raw)candidates.push(raw.slice(firstBrace,lastBrace+1));
  for(const candidate of candidates){try{return JSON.parse(candidate);}catch{}}
  throw new Error('Réponse JSON inexploitable.');
}

function safeIssue(status, bodyText, payload) {
  // Ne jamais renvoyer le corps brut du fournisseur au navigateur.
  // On ne conserve qu'un message court, après suppression des secrets et URL.
  const message = String(payload?.error?.message || payload?.message || bodyText || `HTTP ${status}`)
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/(api[_-]?key|token|authorization|secret)["'\s:=]+[^\s,"'}]+/gi, '$1=[redacted]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[provider-url]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .slice(0, 180);
  return message || `HTTP ${status}`;
}

function providerErrorCode(status) {
  if (status === 401 || status === 403) return 'AUTH_OR_PERMISSION';
  if (status === 402) return 'BILLING_REQUIRED';
  if (status === 404) return 'MODEL_OR_ENDPOINT_NOT_FOUND';
  if (status === 413) return 'PAYLOAD_TOO_LARGE';
  if (status === 429) return 'RATE_LIMIT_OR_QUOTA';
  if (status === 400 || status === 422) return 'INVALID_REQUEST';
  if (status >= 500) return 'PROVIDER_SERVER_ERROR';
  return 'HTTP_ERROR';
}

function compactMessagesForGroq(messages) {
  // Groq peut refuser les requêtes trop volumineuses (HTTP 413). On garde
  // le prompt système et les données décisionnelles, mais on réduit le détail.
  return messages.map((message, index) => {
    const content = String(message?.content || '');
    if (index === 0 || message?.role === 'system') return { ...message, content: content.slice(0, 8500) };
    try {
      const data = JSON.parse(content);
      if (Array.isArray(data.candles)) data.candles = data.candles.slice(-20);
      if (Array.isArray(data.patterns)) data.patterns = data.patterns.slice(-4);
      for (const key of ['indicators', 'structure', 'volumeProfile', 'fibonacci']) {
        if (data[key] && typeof data[key] === 'object') {
          const entries = Object.entries(data[key]).slice(0, 12);
          data[key] = Object.fromEntries(entries);
        }
      }
      if (data.context) {
        data.context = {
          timeframes: data.context.timeframes || {},
          macro: typeof data.context.macro === 'string' ? data.context.macro.slice(0, 500) : (data.context.macro && typeof data.context.macro === 'object' ? {configured:data.context.macro.configured,notice:data.context.macro.notice} : data.context.macro)
        };
      }
      return { ...message, content: JSON.stringify(data) };
    } catch {
      return { ...message, content: content.slice(0, 12000) };
    }
  });
}

function compactMessagesForCloudflare(messages) {
  // Llama sur Workers reçoit un contexte intermédiaire : assez riche pour
  // comparer les unités, mais sans historique OHLC exhaustif ni macro verbeuse.
  return messages.map((message, index) => {
    const content = String(message?.content || '');
    if (message?.role === 'system') return { ...message, content: content.slice(0, 10500) };
    try {
      const data = JSON.parse(content);
      if (Array.isArray(data.candles)) data.candles = data.candles.slice(-24);
      if (Array.isArray(data.patterns)) data.patterns = data.patterns.slice(-5);
      if (data.context?.timeframes) {
        for (const [tf, frame] of Object.entries(data.context.timeframes)) {
          if (frame && typeof frame === 'object') {
            data.context.timeframes[tf] = { available: frame.available, bias: frame.bias, ema20: frame.ema20, ema50: frame.ema50, ema200: frame.ema200, rsi14: frame.rsi14, breaks: (frame.breaks || []).slice(-2), sweeps: (frame.sweeps || []).slice(-1) };
          }
        }
      }
      if (data.context?.macro && typeof data.context.macro === 'object') data.context.macro = { configured: data.context.macro.configured, notice: data.context.macro.notice };
      return { ...message, content: JSON.stringify(data).slice(0, 18000) };
    } catch { return { ...message, content: content.slice(0, index === 0 ? 10500 : 14000) }; }
  });
}

function providerRequestBody(provider, messages, temperature, max_tokens, compact = false) {
  const selectedMessages = provider.id === 'groq' ? (compact ? compactMessagesForGroq(messages) : messages) : provider.id === 'cloudflare' ? compactMessagesForCloudflare(messages) : messages;
  const providerOutputLimit = provider.id === 'gemini' ? Math.min(max_tokens, 2200) : provider.id === 'cloudflare' ? Math.min(max_tokens, 1400) : Math.min(max_tokens, 1800);
  const body = { model: provider.model, messages: selectedMessages, temperature, stream: false };
  // Groq déprécie max_tokens au profit de max_completion_tokens.
  if (provider.id === 'groq') {
    body.max_completion_tokens = providerOutputLimit;
    // GPT-OSS peut consommer le budget de sortie dans son raisonnement interne
    // et retourner HTTP 200 avec message.content vide. Réduire l'effort
    // et demander explicitement une réponse JSON exploitable.
    if (provider.model.startsWith('openai/gpt-oss-')) {
      body.reasoning_effort = 'low';
      body.include_reasoning = false;
      body.response_format = { type: 'json_object' };
    }
  } else { body.max_tokens = providerOutputLimit; if (provider.id === 'zai' || provider.id === 'openrouter') body.response_format = { type: 'json_object' }; }
  return body;
}

function logAttempt(attempt) {
  // Aucun secret, corps de requête ou contenu de réponse n'est journalisé.
  console.warn('[AUREVIA AI provider attempt]', JSON.stringify(attempt));
}

export async function runAureviaAI({ messages, temperature = 0.25, max_tokens = 2600, providerIds = null }) {
  const configured = configuredAIProviders();
  const allowed = Array.isArray(providerIds) && providerIds.length ? new Set(providerIds.map(String)) : null;
  const providers = allowed ? [...allowed].map(id => configured.find(provider => provider.id === id)).filter(Boolean) : configured;
  const attempts = [];
  const startedAt = Date.now();

  for (const provider of providers) {
    const remaining = TOTAL_BUDGET_MS - (Date.now() - startedAt);
    if (remaining < 900) {
      const skipped = {
        provider: provider.name, status: 0, code: 'BUDGET_EXHAUSTED',
        issue: 'Budget global atteint avant cette tentative', elapsedMs: 0
      };
      attempts.push(skipped);
      logAttempt(skipped);
      break;
    }

    const providerLimit = PROVIDER_TIMEOUTS[provider.id] || PROVIDER_TIMEOUT_MS;
    const timeoutMs = Math.max(700, Math.min(providerLimit, remaining - 500));
    const attemptStarted = Date.now();
    try {
      let response;
      let bodyText = '';
      let payload = {};
      let compactGroqRetry = false;
      let transientGeminiRetry = false;
      let transientZaiRetry = false;
      for (let requestNo = 0; requestNo < 2; requestNo++) {
        const compact = provider.id === 'groq' && compactGroqRetry;
        const requestBody = JSON.stringify(providerRequestBody(provider, messages, temperature, max_tokens, compact));
        response = await fetch(provider.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${provider.key}`,
            'content-type': 'application/json'
          },
          body: requestBody,
          signal: AbortSignal.timeout(timeoutMs)
        });
        bodyText = await response.text();
        payload = {};
        try { payload = JSON.parse(bodyText); } catch {}
        if (provider.id === 'groq' && response.status === 413 && !compactGroqRetry) {
          compactGroqRetry = true;
          continue;
        }
        const geminiMessage = String(payload?.error?.message || payload?.message || bodyText);
        const providerErrorCode = String(payload?.error?.code ?? payload?.code ?? '');
        const geminiHardQuota = /billing|daily quota|per day|per month|quota exceeded|limit:\\s*0|insufficient quota|payment required|generate.?content free tier.*limit/i.test(geminiMessage);
        const geminiTemporary = provider.id === 'gemini' &&
          (response.status === 503 ||
           (response.status === 429 && !geminiHardQuota &&
            /RESOURCE_EXHAUSTED|high demand|overloaded|rate.?limit|temporarily unavailable|try again/i.test(geminiMessage)));
        if (geminiTemporary && !transientGeminiRetry && Date.now() - startedAt < TOTAL_BUDGET_MS - 5000) {
          transientGeminiRetry = true;
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }
        const zaiTemporary = provider.id === 'zai' && response.status === 429 &&
          ['1302', '1305'].includes(providerErrorCode);
        if (zaiTemporary && !transientZaiRetry && Date.now() - startedAt < TOTAL_BUDGET_MS - 5000) {
          transientZaiRetry = true;
          await new Promise(resolve => setTimeout(resolve, providerErrorCode === '1305' ? 900 : 500));
          continue;
        }
        break;
      }

      if (!response.ok) {
        const attempt = {
          provider: provider.name, model: provider.model, status: response.status,
          code: providerErrorCode(response.status),
          issue: safeIssue(response.status, bodyText, payload),
          elapsedMs: Date.now() - attemptStarted, timeoutMs, compactRetry: compactGroqRetry
        };
        attempts.push(attempt);
        logAttempt(attempt);
        continue;
      }

      const message = payload?.choices?.[0]?.message;
      const choice = payload?.choices?.[0] || {};
      const extractText = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(part => typeof part === 'string' ? part : extractText(part?.text ?? part?.content ?? part?.summary ?? '')).filter(Boolean).join('\\n') : value && typeof value === 'object' ? extractText(value.text ?? value.content ?? value.summary ?? '') : '';
      const content = [extractText(message?.content), extractText(choice.text), extractText(message?.reasoning), extractText(message?.reasoning_details), extractText(message?.analysis), extractText(payload?.output_text), extractText(payload?.output)].filter(Boolean).join('\\n').trim();
      if (!content.trim()) {
        const finishReason = String(payload?.choices?.[0]?.finish_reason || 'unknown');
        const attempt = {
          provider: provider.name, model: provider.model, status: response.status,
          code: finishReason === 'length' ? 'OUTPUT_BUDGET_EXHAUSTED' : 'EMPTY_RESPONSE',
          issue: finishReason === 'length'
            ? 'Budget de sortie épuisé avant le JSON final'
            : `HTTP 200 sans texte exploitable (finish_reason: ${finishReason})`,
          elapsedMs: Date.now() - attemptStarted, timeoutMs
        };
        attempts.push(attempt);
        logAttempt(attempt);
        continue;
      }

      let data;
      try { data = parseModelJson(content); }
      catch {
        const attempt = {
          provider: provider.name, model: provider.model, status: response.status,
          code: 'INVALID_JSON', issue: 'Le fournisseur a répondu, mais son JSON est invalide',
          elapsedMs: Date.now() - attemptStarted, timeoutMs
        };
        attempts.push(attempt);
        logAttempt(attempt);
        continue;
      }

      console.info('[AUREVIA AI success]', JSON.stringify({
        provider: provider.name, model: provider.model,
        fallbackDepth: attempts.length, elapsedMs: Date.now() - startedAt,
        attempts: attempts.map(({provider,status,code,elapsedMs}) => ({provider,status,code,elapsedMs}))
      }));
      return { data, provider: provider.name, model: provider.model, attempts };
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      const attempt = {
        provider: provider.name, model: provider.model, status: 0,
        code: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
        issue: timedOut ? `Délai dépassé après ${timeoutMs} ms` : String(error?.message || 'Erreur réseau').slice(0, 180),
        elapsedMs: Date.now() - attemptStarted, timeoutMs
      };
      attempts.push(attempt);
      logAttempt(attempt);
    }
  }

  const missing = providers.length === 0;
  const elapsedMs = Date.now() - startedAt;
  const summary = {
    configuredProviders: providers.map(({name,model}) => ({name,model})),
    attempts: attempts.map(({provider,model,status,code,issue,elapsedMs,timeoutMs}) =>
      ({provider,model,status,code,issue,elapsedMs,timeoutMs})),
    elapsedMs
  };
  console.error('[AUREVIA AI exhausted]', JSON.stringify(summary));
  throw Object.assign(new Error(missing
    ? 'Aucun fournisseur IA n’est configuré côté serveur.'
    : 'Tous les fournisseurs IA ont échoué. Consultez le diagnostic des tentatives.'), {
    statusCode: missing ? 503 : 502,
    code: missing ? 'AI_NOT_CONFIGURED' : 'AI_ALL_PROVIDERS_FAILED',
    attempts: summary.attempts,
    elapsedMs
  });
}
