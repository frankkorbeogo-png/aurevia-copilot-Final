# Diagnostic technique — OpenRouter et Gemini (17 décembre 2026)

## Périmètre et méthode
- Dépôt : `frankkorbeogo-png/aurevia-copilot-Final`
- Branche examinée : `main`
- HEAD examiné : `3137150c0c3aa96198d4407f39224460aed6e6b4`
- Méthode : lecture directe des fichiers GitHub de `main`. Aucun Netlify Agent Runner.
- Aucun code applicatif, secret, variable d'environnement ou paramètre de déploiement modifié pendant ce diagnostic.
- Aucun déploiement effectué.
- Limite : les journaux d'exécution Netlify et les détails de quota côté console Gemini/OpenRouter n'étaient pas disponibles dans les éléments GitHub consultés. Les causes amont ne peuvent donc pas être affirmées comme certaines.

## Résumé exécutif
Le code contient déjà des garde-fous importants : les quatre analyses H4/H1/M30/M15 sont séquentielles et obligatoires; une étape manquante retourne WAIT; Gemini est requis pour la synthèse finale et son échec retourne WAIT; l'entrée M5 exige Groq, OpenRouter et Cloudflare et utilise une contre-analyse et un audit en parallèle.

Les deux incidents observés ne sont pas équivalents :
- OpenRouter : timeout observé à 9 501 ms lors du test utilisateur. Le code de collaboration alloue jusqu'à 9 000 ms à l'étape M15, tandis que le helper `ask` utilise le budget restant de l'étape et `AbortSignal.timeout`. L'écart entre 9 000 et 9 501 ms peut inclure la préparation, le traitement de réponse et les surcoûts de fonction; il ne prouve pas à lui seul que le fournisseur a mis 9,5 s à répondre.
- Gemini : HTTP 429 observé en 148 ms. Le code le classe en limite/quota, mais ne peut pas distinguer à lui seul un quota de projet épuisé, une limite de fréquence ou une surcharge amont sans le corps d'erreur exact et les métadonnées de quota. Le retry Gemini n'est déclenché pour HTTP 429 que si le corps contient `RESOURCE_EXHAUSTED`, `high demand` ou `overloaded`; un 429 de quota permanent est donc normalement renvoyé sans retry supplémentaire dans ce chemin.

## Constats vérifiés dans le code

### 1. Registre fournisseur générique — `netlify/functions/_ai-provider.mjs`
- Ordre du fallback générique : Gemini, OpenRouter, Cloudflare, Groq, Z.AI (selon les fournisseurs configurés).
- Modèle Gemini par défaut : `gemini-3.8-flash`; variable `GEMINI_MODEL`.
- Modèle OpenRouter par défaut : `nvidia/nemotron-3-ultra-550b-a55b:free`; variable `OPENROUTER_MODEL`.
- Timeout fournisseur générique : 8 500 ms pour Gemini et OpenRouter.
- Budget total du fallback générique : 28 000 ms.
- HTTP 429 est classé de façon générique `RATE_LIMIT_OR_QUOTA`.
- Gemini reçoit une seconde tentative après 350 ms si le code reconnaît 429/503 et un message de surcharge/ressource épuisée; ce mécanisme ne permet pas de diagnostiquer le quota précis.
- Les tentatives sont journalisées sans secret ni corps complet. Le message d'erreur fournisseur est nettoyé et tronqué.

### 2. Collaboration multi-IA — `netlify/functions/ai-collaboration.mjs`
- Ordre séquentiel vérifié : Cloudflare H4 → Z.AI H1 → Groq M30 → OpenRouter M15 → Gemini synthèse finale.
- Budgets d'étape : Cloudflare 9 000 ms; Z.AI 10 500 ms; Groq 4 500 ms; OpenRouter 9 000 ms; synthèse Gemini 10 500 ms.
- Le temps nécessaire aux étapes suivantes et à la synthèse est réservé avant de lancer chaque analyste.
- Le helper `ask` applique `AbortSignal.timeout`, journalise les diagnostics et retente certaines erreurs transitoires reconnues.
- Gemini : timeout de requête plafonné à 7 500 ms; retry de timeout possible sous conditions de budget; retry 429 uniquement pour les signatures textuelles de surcharge/RESOURCE_EXHAUSTED.
- Si une des quatre analyses obligatoires échoue, la collaboration retourne WAIT et marque la chaîne incomplète.
- Si Gemini n'est pas configuré, échoue, dépasse le budget ou produit une synthèse invalide, la collaboration retourne WAIT sans publier de décision directionnelle.
- La synthèse finale est contrôlée par `validateFinalSynthesis`; les réponses non conformes sont bloquées.
- M5 : les trois fournisseurs Groq, OpenRouter et Cloudflare doivent être disponibles. La contre-analyse OpenRouter et l'audit Cloudflare sont lancés avec `Promise.allSettled`; si OpenRouter échoue, la confirmation M5 est refusée.

### 3. Route d'analyse — `netlify/functions/ai-analysis.mjs`
- La route renvoie les diagnostics fournisseurs au client et conserve le statut des étapes.
- En cas d'échec du pipeline, elle renvoie une erreur et des diagnostics, pas une décision directionnelle de remplacement.

### 4. Variables documentées — `.env.example`
- `GEMINI_API_KEY`, `GEMINI_MODEL`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` sont documentées.
- Le fichier d'exemple ne révèle aucune valeur secrète.

### 5. Tests existants
- `tests/ai-provider-resilience-v249.test.js` couvre le retry Gemini 503 puis fallback Cloudflare, la compaction Groq après 413 et le fallback après timeout Cloudflare.
- `tests/ai-provider-capacity-v2411.test.js` couvre notamment les limites de contexte et l'historique M15.
- `tests/ai-collaboration-compaction.test.js` couvre la compaction des rôles, y compris le payload critique OpenRouter.
- Ces tests ne démontrent pas que le quota réel Gemini est disponible ni que le modèle gratuit OpenRouter répond dans les délais de production.

## Causes probables et niveau de confiance

### OpenRouter — timeout
**Confiance élevée :** le timeout applicatif de l'étape M15 est borné à 9 000 ms dans la collaboration. Le test observé à 9 501 ms est compatible avec une expiration/limite applicative et ses surcoûts; il ne démontre pas une panne OpenRouter.
**Confiance moyenne :** le modèle gratuit `nvidia/nemotron-3-ultra-550b-a55b:free` peut subir une latence variable, une disponibilité limitée ou une file d'attente amont. Cela doit être confirmé par les journaux et la réponse OpenRouter.
**À confirmer :** si le timeout provient d'OpenRouter, du fournisseur sous-jacent, de la limite de la fonction Netlify ou de l'enveloppe de temps de la collaboration.

### Gemini — HTTP 429
**Confiance élevée :** l'application reçoit un HTTP 429 et le classe comme limite/quota; la requête échoue très rapidement (148 ms dans le test rapporté), ce qui ressemble davantage à un refus immédiat du fournisseur qu'à un timeout.
**Confiance faible sur la cause précise :** impossible de différencier quota journalier/projet, RPM/TPM, limite de modèle ou surcharge temporaire sans le corps d'erreur exact, les headers de quota et la console/API Gemini.
**Point à vérifier :** le test utilisateur affichait Gemini 3.1 Flash alors que le modèle par défaut du dépôt est `gemini-3.8-flash`. La valeur runtime de `GEMINI_MODEL` peut expliquer cet écart; elle doit être contrôlée dans Netlify sans afficher la clé.

## Correctifs recommandés — ne pas appliquer avant validation
1. OpenRouter : conserver le timeout borné, mais distinguer dans les diagnostics le temps réseau de la durée totale de l'étape; relever les headers `Retry-After`, l'identifiant de requête OpenRouter et le statut amont lorsque disponibles, sans journaliser le prompt ni les secrets.
2. OpenRouter : vérifier la disponibilité/latence du modèle gratuit configuré. Si les délais sont structurels, choisir explicitement un modèle compatible et autorisé par le propriétaire, plutôt que d'augmenter aveuglément le timeout.
3. Gemini : extraire et classifier proprement le code d'erreur structuré et les métadonnées de quota; ne pas retenter les 429 de quota permanent. Respecter `Retry-After` pour les limites temporaires lorsqu'il est fourni.
4. Gemini : vérifier le projet, le modèle runtime, l'activation de l'API, la facturation et les quotas dans la console Google AI; ne jamais exposer la clé.
5. Ajouter des tests ciblés : 429 quota permanent sans retry; 429 surcharge avec retry temporisé; 429 avec Retry-After; 503; OpenRouter timeout au seuil exact; réponse OpenRouter lente mais valide; erreurs de fournisseur propagées sans faux consensus.
6. Vérifier les journaux Netlify Functions correspondant à l'heure exacte du test pour comparer `timeoutMs`, `elapsedMs`, `providerStatus`, l'identifiant de requête et les limites de durée de fonction.

## Conclusion
Le code de `main` empêche déjà de produire un consensus directionnel incomplet lorsque OpenRouter ou Gemini échoue dans le pipeline principal. Les incidents empêchent donc la validation complète du moteur, mais les garde-fous observés réduisent le risque de faux consensus. La cause exacte du 429 Gemini et l'origine amont du timeout OpenRouter restent à confirmer avec les journaux d'exécution et les consoles fournisseurs. Aucun correctif de code n'a été appliqué dans ce diagnostic.
