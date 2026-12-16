# AUREVIA COPILOT — chantier unique de finalisation
Date de référence : 16 décembre 2026
Branche de travail : `main` uniquement

## Décisions fonctionnelles à préserver
- Architecture à cinq IA : Gemini (H4, 42 bougies), Z.AI (H1, 168), Groq (M30, 336), OpenRouter (M15, jusqu’à 500), puis Cloudflare pour la synthèse finale.
- Fenêtre de contexte commune : cinq jours.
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
- Mise à jour du texte de régression obsolète et correction du texte M15 de 250 à jusqu’à 500 bougies.
- Tests unitaires ajoutés pour la signature, l’expiration, la falsification et le refus d’enregistrement sans preuve.

## Vérifications restantes avant clôture
1. Exécuter la suite complète de tests et le build sur le dernier commit `main`.
2. Tester le parcours complet M15 → confrontation → sauvegarde → surveillance → mitigation → M5 → validation manuelle, y compris le canal Telegram.
3. Vérifier le fonctionnement réel de chacun des cinq fournisseurs IA, sans déclencher de consommation payante non autorisée.
4. Diagnostiquer les cotations Twelve Data / affichage des instruments et confirmer leur fraîcheur réelle.
5. Diagnostiquer la synchronisation GDELT et la table d’actualités vide.
6. Vérifier l’exécution et les résultats des tâches planifiées.
7. Confirmer que l’interface conserve TradingView comme calendrier visible et qu’aucune autre source ne le remplace.
8. Présenter les résultats de vérification, puis attendre l’autorisation avant tout déploiement.

## État de livraison
Les modifications de code sont sur `main`. La validation CI complète du dernier commit n’est pas encore confirmée. Le site publié reste sur un déploiement antérieur ; aucun nouveau déploiement n’a été demandé ni lancé dans ce chantier.
