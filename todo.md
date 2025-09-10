## TODO — Cursor Cruise Control

Statut actuel: MVP fonctionnel injecté via `content_script.js` (UI flottante, file de prompts, préfixe global, boucle unitaire, délai, détection multi-signal, persistance locale, panneau déplaçable/minimisable).

Référence: [Background Agents — Documentation Cursor](https://docs.cursor.com/en/background-agent)

### 1) Robustesse détection d'état (prioritaire)
- [x] Ajouter un `MutationObserver` sur la zone de chat/`aria-live` pour détecter précisément l’ajout d’un bloc réponse.
- [x] Détecter l’état via la sidebar "Background Agent" (sélecteurs configurables côté Advanced Selectors) en fallback.
- [x] Détecter la fin par réactivation du champ (`role="textbox"`) ET du bouton submit + disparition spinner (mode strict et ultra-strict 3/3).
- [x] Exposer dans l’UI les timeouts (min wait / hard timeout) et un mode "strict"/"ultra-strict".
- [x] Ajouter un petit tableau de bord Debug (états des capteurs: submit, spinner, messages, sidebar) pour diagnostiquer les faux positifs.

### 2) Résilience longue durée / anti-throttle
- [x] Réduire le polling au profit d’événements (MutationObserver), avec secours par intervalle faible.
- [x] Reprise après reload: sérialiser l’état en cours (index courant, file restante) et autoriser "Reprendre".
- [x] Verrou multi-onglets (storage lock) pour s’assurer qu’un seul onglet pilote la séquence à la fois.
- [x] Stratégie de retry en cas d’échec (backoff, nb max de tentatives par prompt, option "Continuer en cas d’erreur").

### 3) Sélecteurs DOM et compatibilité UI Cursor
- [x] Centraliser les sélecteurs dans un module avec fallback progressif (id, aria, proximité du champ, heuristiques).

### 4) Persistance & configuration
- [x] Migrer de `localStorage` vers `chrome.storage.sync` (schéma, versionning, migration one-shot).
- [ ] Préfixe global: presets multi-profils + bascule rapide.

### 5) UX/UI
- [x] Historique d’exécution (timestamp, prompt envoyé, durée, succès/erreur) + export JSON.
- [x] Boutons Pause/Reprendre, Passer.
- [x] Réordonner la file (drag & drop), Effacer.
- [x] Indicateur de progression (x/y), estimation du temps restant.
- [x] Position du panneau persistante (écran multiple).

### 6) Intégration "Background Agents" (docs Cursor)
- [ ] Étudier l’API officielle "Background Agents" pour piloter l’agent sans dépendre du DOM (liste agents, envoi de prompts, statut). Voir doc: [Background Agents](https://docs.cursor.com/en/background-agent) et la page API associée.
- [ ] Si exploitable via fetch authentifié: ajouter un mode "API" (auth via cookies/token), polling de statut serveur, et exécution fiable hors variations UI.
- [ ] Aligner les prompts types avec la spec `environment.json` (install/start/terminals) pour accélérer la mise en place côté agent.

### 7) Qualité / Tests
- [x] Mode "Dry Run" (n’envoie rien, simule la détection) pour valider la config chez l’utilisateur.

### 8) Sécurité & confidentialité
- [ ] Éviter tout logging de contenu sensible (masquage des secrets, options d’anonymisation de logs).
- [ ] Disclaimer sur les risques d’auto-exécution (cf. doc Cursor — prompt injection pour background agents).
- [ ] Respect des permissions minimales (host_permissions, matches), et politique de mise à jour des sélecteurs.

### 9) Packaging & publication
- [ ] Icônes (`icons/`: 16/32/48/128) et assets.
- [x] README avec guide d’installation (Load unpacked), usage.
- [ ] Licence, versioning sémantique, CHANGELOG.
- [ ] Validation Manifest V3 (warnings Lighthouse/Chrome), privacy policy pour Chrome Web Store.

### 10) Améliorations post-MVP
- [ ] Planification (horaire), réveil automatique de l’onglet, reprise après crash navigateur.
- [ ] Intégration à d’autres vues Cursor si nécessaire (ex: liste globale des agents).

---

### Critères d’acceptation clés (MVP prêt à tourner la nuit)
- [ ] Enchaîne N prompts sans intervention, même si l’onglet n’est pas au premier plan.
- [ ] Zéro double-envoi par prompt, détection fiable de fin (3 signaux, min-wait, settle check).
- [ ] Reprise après refresh (même séquence, même index) et bouton Stop fonctionnel instantanément.


