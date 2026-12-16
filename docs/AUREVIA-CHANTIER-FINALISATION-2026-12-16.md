# AUREVIA COPILOT — chantier unique de finalisation
Date de référence : 16 décembre 2026
Branche de travail : `main` uniquement

## Décisions fonctionnelles à préserver
- Architecture à cinq IA : Gemini (H4, 42 bougies), Z.AI (H1, 168), Groq (M30, 336), OpenRouter (M15, jusqu’à 500), puis Cloudflare pour la synthèse finale.
- Fenêtre de contexte commune : jusqu’à 500 bougies M15 clôturées (environ 5,2 jours continus en marché 24/7), afin de conserver au moins 30 bougies H4 dans les alignements habituels.
- Validation d’entrée distincte en M5 : Groq principal, OpenRouter contradicteur, Cloudflare contrôleur.
- La confrontation trader/AUREVIA doit aboutir à ACCORD ou PARTIEL pour autoriser l’enregistrement d’un scénario.
- Parcours opérationnel : analyse M15 → confrontation → enregistrement et surveillance → mitigation → validation M5 → proposition de trade → confirmation humaine.
- Aucune exécution automatique d’ordre. Le prix réel d’exécution manuelle est requis pour enregistrer une entrée MARKET.
- Calendrier économique affiché : TradingView.
- Pas de branche temporaire. Tous les correctifs sont intégrés directement à `main`.

## Garde-fous de livraison
- Aucun déploiement Netlify sans accord explicite de l’utilisateur. Le déploiement automatique reste désactivé.
- Aucune migration ni modification de schéma Supabase sans autorisation explicite.
- Aucune suppression de branche sans autorisation.
- Éviter tout appel IA externe payant de test sans confirmation ; la présence de clés d’API ne vaut pas preuve de fonctionnement réel.

## Correctif intégré à main
- Ajout d’une preuve de confrontation signée côté serveur, limitée à 15 minutes et liée à l’utilisateur, l’instrument, le sens, la zone et aux niveaux du scénario.
- L’API d’enregistrement vérifie la signature, le contexte et la cohérence des niveaux avant insertion. Un appel direct à l’API sans preuve valide est refusé.
- Le navigateur transmet la preuve délivrée par le service de confrontation ; le stockage local seul ne suffit plus.
- Les niveaux d’un scénario ne peuvent pas être modifiés entre la confrontation et l’enregistrement sans relancer la confrontation.
- Les diagnostics de chaque fournisseur IA (étape, statut, code, latence et motif d’échec) sont transmis par le backend et affichés dans les détails de l’analyse.
- Correction d’un défaut de reprise HTTP 413 : le compactage Groq cible désormais la structure réellement imbriquée du rapport M30, conserve les 336 bougies, les rapports précédents et le contexte macro, et refuse les historiques hors limite.
- Message de sécurité explicite ajouté à l’interface : aucune entrée n’est proposée après une erreur technique ou des données invalides.
- Les tests hérités qui imposaient 250 bougies M15 ou rendaient H4/H1/M30 facultatifs ont été réécrits pour contrôler le contrat actuel, sans modifier les exigences fonctionnelles.
- Mise à jour du texte de régression obsolète et correction du texte M15 de 250 à jusqu’à 500 bougies.
- Tests unitaires ajoutés pour la signature, l’expiration, la falsification et le refus d’enregistrement sans preuve.
- Synchronisation FRED corrigée : ajout d’un délai de 650 ms entre les requêtes individuelles afin de respecter la limite de deux requêtes par seconde ; test de régression associé.

## Vérifications restantes avant clôture
1. Exécuter la suite complète de tests et le build sur le dernier commit `main`.
2. Tester le parcours complet M15 → confrontation → sauvegarde → surveillance → mitigation → M5 → validation manuelle, y compris le canal Telegram.
3. Vérifier le fonctionnement réel de chacun des cinq fournisseurs IA, sans déclencher de consommation payante non autorisée.
4. Diagnostiquer les cotations Twelve Data / affichage des instruments et confirmer leur fraîcheur réelle.
5. Diagnostiquer la synchronisation GDELT et la table d’actualités vide.
6. Vérifier l’exécution et les résultats des tâches planifiées.
7. Confirmer que l’interface conserve TradingView comme calendrier visible et qu’aucune autre source ne le remplace.
8. Présenter les résultats de vérification, puis attendre l’autorisation avant tout déploiement.

## État opérationnel observé pendant le chantier
- Les fonctions `scenario-watch` et `trade-watch` répondent actuellement HTTP 200 sur les derniers passages observés. Les nombreuses erreurs 500 antérieures coïncident avec le redémarrage/rétablissement de la base Supabase ; elles ne sont pas reproduites sur les derniers passages consultés.
- `global-news-sync` a eu 22 réponses HTTP 502 et 3 réponses HTTP 200 sur les dernières 24 heures. Les passages réussis ne déclenchent aucune insertion dans `global_news_events` : la table reste vide. Le problème GDELT reste donc à isoler entre source amont et récupération d’articles.
- `market-quote` a renvoyé HTTP 200 pour XAU/USD et HTTP 502 pour XAG/USD dans les requêtes observées. La table `aurevia_market_quotes` ne contient qu’une cotation ancienne (15 novembre 2026) ; elle ne prouve pas la disponibilité actuelle de l’ensemble des instruments.
- Le calendrier FRED a continué à insérer/actualiser des événements dans `economic_release_events` (21 lignes observées, prochaine date enregistrée au 30 décembre 2026).

## État de livraison
Les modifications de code sont sur `main`. La suite complète doit être confirmée sur le dernier commit. Le build de production est `npm run build` (`node scripts/build.mjs`) ; il reconstruit uniquement `dist/` à partir des fichiers locaux et ne contacte aucun service externe. Netlify est configuré pour publier `dist/` et déployer les fonctions depuis `netlify/functions`. Aucun build ni déploiement de production n’a été lancé à ce stade. Le site publié reste sur un déploiement antérieur ; aucun nouveau déploiement n’a été demandé ni lancé dans ce chantier.


## Procédure de déploiement manuel (à exécuter uniquement après accord)
1. Ouvrir le projet Netlify `aurevia-copilot-ia` et vérifier que la branche de production est `main`.
2. Les builds étant actuellement arrêtés dans les paramètres Netlify, ouvrir **Project configuration → Developer settings → Continuous deployment → Build settings** et choisir **Activate builds**. Cette action seule ne lance pas de build, mais réactive les déclenchements futurs par push Git tant que les builds restent actifs.
3. Ouvrir **Deploys**, choisir **Trigger deploy**, puis déclencher le déploiement de la branche de production `main`.
4. Vérifier que le build et les fonctions sont en état `ready` avant de considérer la version comme publiée. Si l’auto-publication est suspendue, publier explicitement le déploiement prêt depuis sa page de détails.
5. Tester le site de production et les fonctions planifiées après publication.
6. Une fois le déploiement vérifié, réarrêter les builds si l’objectif reste de bloquer toute automatisation future. Il faudra les réactiver temporairement au prochain déploiement manuel.

Ne pas utiliser Netlify Drop ni téléverser un ancien dossier `dist`. Le déploiement Git doit construire le HEAD de `main` avec `npm run build`, publier `dist/` et inclure les fonctions de `netlify/functions`. Aucun déploiement n’est lancé par cette procédure tant que l’utilisateur ne l’exécute pas ou ne l’autorise pas explicitement.


## Renforcement des preuves de scénario — 16 décembre 2026
- Le pipeline /api/ai-analysis émet désormais une attestation HMAC liée au compte, à l’instrument, à la direction et à l’empreinte complète des niveaux du scénario (entrée, zone, SL, TP et type/prix d’ordre). Durée de validité : 5 minutes.
- /api/ai-confrontation refuse toute analyse non attestée et ne délivre une preuve de confrontation que si la zone personnelle correspond exactement à la zone du scénario M15 attesté.
- La preuve de confrontation est liée au nonce de l’attestation initiale, à tous les niveaux, au compte et à l’instrument. Elle expire après 15 minutes.
- scenario-api revérifie l’empreinte exacte et consomme le nonce via aurevia_consume_scenario_confrontation_proof avant l’insertion. Une preuve rejouée est refusée. En cas de migration absente ou de RPC indisponible, l’enregistrement échoue fermé.
- La migration 20261216190000_aurevia_single_use_server_attested_scenario_proofs.sql est ajoutée à main, mais **n’a pas été exécutée sur Supabase**. Elle doit être appliquée avant de déployer le code qui consomme le RPC.
- Le secret de signature dédié AUREVIA_SCENARIO_PROOF_SECRET est pris en charge. À défaut, une clé de signature distincte est dérivée par HMAC à partir de la clé de service Supabase (séparation de domaine).
- Fenêtre commune corrigée : jusqu’aux 500 dernières bougies M15 clôturées ; les historiques H4/H1/M30 sont alignés sur le timestamp de la première bougie M15 retenue. Cette marge évite le défaut observé où 480 bougies M15 ne laissaient souvent que 29 bougies H4. Les plafonds restent H4 42, H1 168, M30 336 et M15 500.

- L’endpoint `ai-analysis` impose également côté serveur au plus 500 bougies M15 et vérifie que H4/H1/M30 restent dans la même fenêtre temporelle ; un client modifié ne peut donc pas demander une analyse hors fenêtre en contournant le filtrage de l’interface.
- Limite à garder en tête : les bougies OHLC transmises à ai-analysis sont toujours préparées par le client. L’attestation garantit que les niveaux sont ceux produits par le pipeline serveur pour ces données ; elle ne constitue pas, à elle seule, une preuve indépendante de provenance des bougies.
- Aucun build, preview, déploiement ou changement Supabase n’a été effectué.
