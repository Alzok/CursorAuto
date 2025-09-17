# Plan Unifié — CursorAuto (TODO consolidé)

Ce document fusionne les tâches restantes issues de: todo_global.md, todo_api.md et l’ancien todo.md, et inclut des recommandations d’audit.

Liens utiles:
- API Cursor Background Agents: https://docs.cursor.com/en/background-agent/api/overview
- Monorepo: apps/chrome-extension, apps/vscode-extension, apps/web-app

## Priorités Immédiates (Critiques)
- [x] VS Code: corriger la base API en `https://api.cursor.com` (actuellement `https://cursor.com`).
- [x] Packaging Chrome: inclure `LICENSE` dans `apps/chrome-extension/dist` (copie depuis la racine du repo).
- [x] .gitignore: ignorer tous les `dist/` et `releases/` imbriqués + ignorer `apps/web-app/docker/.env`.
- [x] Chrome content_script: supprimer code inatteignable dans `isChromeStorageAvailable()` et nettoyage mineur.
- [x] Web App: fournir `apps/web-app/docker/.env.example` et doc rapide; conserver `env_file: ./docker/.env`.
- [x] Dist racine: marquer `dist/` à la racine comme obsolète (ne pas l’utiliser); privilégier `apps/chrome-extension/dist`.

## Extension Chrome (Mode API)
 - [x] QA permissions et justifications Chrome Web Store (host_permissions limités à `cursor.com`).
- [x] UI Agents: ajouter bouton « Stop All » (confirmation) connecté au handler existant.
- [x] UI Agents: pagination « Load more » via `nextCursor`.
 - [x] Follow-up/Launch: support des pièces jointes (images) pour création et follow-up.
- [x] Filtres: par statut (RUNNING/FINISHED/ERROR) et recherche par nom.
- [x] Logs/Privacy: pas de logs de clé API; PRIVACY.md clarifiée; permissions réduites (suppression de `scripting`).
- [x] Nettoyage: retirer le code DOM legacy non utilisé (réduction de taille, clarté) — transformé en stubs inoffensifs.

## Extension VS Code
 - [x] UI: liste agents sélectionnable.
 - [x] Validations: désactivation des actions API si clé manquante + message.
 - [x] Timeline: coalescence simple des messages (×N + horodatage).
 - [x] Robustesse: messages d’état harmonisés (parité Chrome).
 - [x] Agents UI: filtre par nom/id (recherche) dans l’UI VS Code.
 - [x] Build & Publish: `vsce`, publisher réel, icônes, README/CHANGELOG.
 - [x] VSIX: script `npm run vsix` (vsce requis) + instructions d’installation.
- [x] Sidebar + Panel: vue disponible dans la barre latérale et dans le panneau bas.
- [x] Mode switch: ajout d’un sélecteur Live (Cursor)/Background (API) — Live désactivé faute d’API VS Code.
- [x] Préférence d’emplacement: réglage `cursorauto.preferredViewLocation` (sidebar/panel) avec révélation automatique.
- [x] Agents: pagination « Load more » dans l’UI VS Code.
- [x] Backoff: client API avec retry/jitter sur 429 et 5xx.
- [x] Layout piloté par config + when (cursorauto.layout) et commande `cursorauto.switchLayout`.
- [x] Retain context: `retainContextWhenHidden: true` sur les vues.
- [x] Action opportuniste: `Open Cursor AI` si une commande `aichat.*` existe.
 - [x] Live mode (démo): boutons "Apply Edit" et "Open Terminal" dans la Webview (actions workspace sûres).
 - [x] UI validation basique: désactiver actions API si `apiKey` vide.

## Web App (API/Worker/Web)
- [x] Auth: endpoints signup/login/refresh/reset/verify (Fastify) + hash (argon2/bcrypt).
- [x] Données: schéma Postgres + migrations (Prisma/Knex).
- [x] Fonctionnel: endpoints sequences/prompts/runs/logs; proxy Cursor API par utilisateur.
- [x] Worker: BullMQ/Agenda (jobs, retries, backoff, CRON), Redis.
- [ ] UI: Next.js/React (Login, Dashboard, Sequence Builder, Run detail SSE/WS).
- [ ] Observabilité: health, logs, métriques, rate‑limit, CORS.
 - [x] Docker: docs + Makefile; variables d’env standardisées (Makefile basique ajouté).

## Webhooks (Optionnel, Recommandé)
- [ ] Vérification signature HMAC (X-Webhook-Signature), stockage des évènements, affichage temps réel.

## Housekeeping
- [x] Supprimer les anciens fichiers TODO (`todo_api.md`, `todo_global.md`).
- [ ] Harmoniser le nom du projet (« Cursor Auto ») dans les métadonnées (ex: LICENSE) — décision produit.
 - [x] Supprimer/archiver `dist/` racine obsolète; documenter le répertoire build unique.

---

## Recommandations d’audit intégrées
- Corriger l’URL API dans VS Code, sinon toutes les requêtes échoueront.
- Renforcer .gitignore pour éviter de versionner des artefacts build imbriqués.
- Garantir l’inclusion de la licence dans les artefacts Chrome.
- Réduire le code mort DOM et le code inatteignable pour clarifier l’architecture API‑first.
- Ajouter un `.env.example` côté Docker et ignorer `.env` réel.

---

## Avancement (sera coché au fur et à mesure)
- [x] VS Code: base API corrigée
- [x] .gitignore renforcé
- [x] Packaging Chrome: LICENSE incluse
- [x] content_script: code inatteignable supprimé
- [x] .env.example ajouté (web-app)
- [x] Dist racine marqué obsolète (doc)
- [x] Stop All (UI) ajouté
- [x] Agents pagination « Load more »
 - [x] VS Code: UI améliorée + vsce
- [ ] Web App: Auth + DB + Worker + Web

## Check-up Global (OK/KO) — Résumé actions
- [x] Supprimer « dist/ » à la racine (obsolète) et s'assurer qu'il n'est plus référencé.
- [x] Supprimer le fichier `.tmp` à la racine (inutile).
- [x] VS Code: définir un `publisher` réel et préparer le packaging `vsce` (icônes, README/CHANGELOG).
 - [x] Chrome: retirer complètement le code DOM legacy du bundle (actuellement stubbé) pour réduire la taille.
- [x] Chrome: micro‑UI pour le bouton « Load more » (style cohérent avec le reste).
- [x] Web App: ajouter un README d'usage docker-compose (référence `.env.example`).
