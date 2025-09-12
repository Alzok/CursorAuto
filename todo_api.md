## Mode API – Plan, Onboarding, Endpoints et Migration UI

Ce document centralise:
- Un tutoriel d’onboarding pour la clé API Cursor
- Un client API minimal (headers, base URL, gestion erreurs)
- Un cheatsheet d’endpoints (cURL + fetch) prêt à copier/coller
- Un plan pour remplacer la logique DOM par des appels API en gardant l’UI

Références (docs officielles Cursor Background Agents API):
- [Overview](https://docs.cursor.com/en/background-agent/api/overview)
- [Webhooks](https://docs.cursor.com/en/background-agent/api/webhooks)
- [List Agents](https://docs.cursor.com/en/background-agent/api/list-agents)
- [Agent Status](https://docs.cursor.com/en/background-agent/api/agent-status)
- [Agent Conversation](https://docs.cursor.com/en/background-agent/api/agent-conversation)
- [Launch an Agent](https://docs.cursor.com/en/background-agent/api/launch-an-agent)
- [Add Follow-up](https://docs.cursor.com/en/background-agent/api/add-followup)
- [Delete Agent](https://docs.cursor.com/en/background-agent/api/delete-agent)
- [API Key Info](https://docs.cursor.com/en/background-agent/api/api-key-info)
- [List Models](https://docs.cursor.com/en/background-agent/api/list-models)
- [List Repositories](https://docs.cursor.com/en/background-agent/api/list-repositories)


### 1) Onboarding clé API (Mode API)

Objectif: si aucune clé n’est configurée, afficher un écran d’onboarding « Mode API » avec:
- Champ input « API Key »
- Bouton « Start »
- Lien vers la doc sur la création de clé

Étapes utilisateur:
1. Aller au Dashboard Cursor → Integrations pour créer une clé API.
   - Voir la doc: [Overview](https://docs.cursor.com/en/background-agent/api/overview)
2. Copier la clé générée.
3. Dans notre interface, coller la clé dans l’input « API Key » et cliquer « Start ».
4. À la soumission, valider la clé en appelant un endpoint simple (ex: lister les modèles ou les agents). Si 200 OK, on persiste la clé et on affiche l’interface principale.

Stockage recommandé de la clé:
- Extension Chrome/Edge: `chrome.storage.local` (ou `chrome.storage.sync`)
- Web app simple: `localStorage`

Validation de la clé (au choix):
- GET `/v0/me` (API Key Info) → 200 si clé valide (préféré)
- GET `/v0/models` (List Models) → 200 si clé valide (fallback)
- GET `/v0/agents?limit=1` → 200 si clé valide (fallback)


### 2) Client API – base URL, headers, gestion erreurs

- Base URL: `https://api.cursor.com`
- Authentification: header `Authorization: Bearer <API_KEY>`
- JSON: `Content-Type: application/json` pour POST
- Gestion erreurs/rate limit: traiter 401/403 (clé invalide/droits), 429 (retry/budget), 5xx (retry backoff)

Exemple client minimal (JS fetch):

```javascript
const API_BASE = 'https://api.cursor.com';

async function cursorApi(path, { method = 'GET', body, token, signal } = {}) {
  const headers = { 'Authorization': `Bearer ${token}` };
  if (body) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error('Unauthorized: API key missing/invalid or insufficient permissions');
  }
  if (res.status === 429) {
    throw new Error('Rate limited: please retry with backoff');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Request failed ${res.status}: ${text}`);
  }
  const contentType = res.headers.get('content-type') || '';
  return contentType.includes('application/json') ? res.json() : res.text();
}
```


### 3) Endpoints – Cheatsheet (cURL + fetch)

Tous les endpoints ci-dessous nécessitent le header:
- `Authorization: Bearer <API_KEY>`

#### 3.1 List Agents — GET `/v0/agents`
Doc: [List Agents](https://docs.cursor.com/en/background-agent/api/list-agents)

Paramètres query:
- `limit` (1–100, défaut 20)
- `cursor` (pagination)

Exemple cURL:
```bash
curl --request GET \
  --url 'https://api.cursor.com/v0/agents?limit=20' \
  --header 'Authorization: Bearer ${API_KEY}'
```

Exemple fetch:
```javascript
const data = await cursorApi('/v0/agents', { token: API_KEY });
```

Réponse (extrait):
```json
{
  "agents": [
    {
      "id": "bc_abc123",
      "name": "Add README Documentation",
      "status": "RUNNING",
      "source": { "repository": "https://github.com/your-org/your-repo", "ref": "main" },
      "target": {
        "branchName": "cursor/add-readme-1234",
        "url": "https://cursor.com/agents?id=bc_abc123",
        "prUrl": "https://github.com/your-org/your-repo/pull/1234",
        "autoCreatePr": false
      },
      "summary": "Added README.md with installation instructions and usage examples",
      "createdAt": "2024-01-15T10:30:00Z"
    }
  ],
  "nextCursor": "bc_def456"
}
```

#### 3.2 Agent Status — GET `/v0/agents/{id}`
Doc: [Agent Status](https://docs.cursor.com/en/background-agent/api/agent-status)

Exemple cURL:
```bash
curl --request GET \
  --url 'https://api.cursor.com/v0/agents/bc_abc123' \
  --header 'Authorization: Bearer ${API_KEY}'
```

Exemple fetch:
```javascript
const agent = await cursorApi('/v0/agents/bc_abc123', { token: API_KEY });
```

#### 3.3 Agent Conversation — GET `/v0/agents/{id}/conversation`
Doc: [Agent Conversation](https://docs.cursor.com/en/background-agent/api/agent-conversation)

Exemple cURL:
```bash
curl --request GET \
  --url 'https://api.cursor.com/v0/agents/bc_abc123/conversation' \
  --header 'Authorization: Bearer ${API_KEY}'
```

Exemple fetch:
```javascript
const convo = await cursorApi('/v0/agents/bc_abc123/conversation', { token: API_KEY });
```

Note: utile pour afficher le fil d’événements/logs côté UI.

#### 3.4 Launch an Agent — POST `/v0/agents`
Doc: [Launch an Agent](https://docs.cursor.com/en/background-agent/api/launch-an-agent)

Body typique (simplifié, voir doc pour schéma complet):
```json
{
  "name": "Add README Documentation",
  "prompt": { "text": "Add README.md with installation and usage" },
  "source": {
    "repository": "https://github.com/your-org/your-repo",
    "ref": "main"
  },
  "target": {
    "autoCreatePr": true
  },
  "model": "claude-4-sonnet-thinking", // optionnel — ou laisser vide pour "Auto"
  "webhookUrl": "https://your.app/webhooks/cursor"
}
```

Exemple cURL:
```bash
curl --request POST \
  --url 'https://api.cursor.com/v0/agents' \
  --header 'Authorization: Bearer ${API_KEY}' \
  --header 'Content-Type: application/json' \
  --data '{
    "name": "Add README Documentation",
    "instructions": "Add README.md with installation and usage",
    "source": {"repository": "https://github.com/your-org/your-repo", "ref": "main"},
    "target": {"autoCreatePr": true},
    "webhookUrl": "https://your.app/webhooks/cursor"
  }'
```

Compat:
- Ancien schéma possible sur certaines versions: `instructions: "..."` au lieu de `prompt.text`. En cas d’erreur 400, tenter l’autre forme.

Exemple fetch:
```javascript
let created;
try {
  created = await cursorApi('/v0/agents', {
    method: 'POST', token: API_KEY,
    body: {
      name: 'Add README Documentation',
      prompt: { text: 'Add README.md with installation and usage' },
      source: { repository: 'https://github.com/your-org/your-repo', ref: 'main' },
      target: { autoCreatePr: true },
      model: '', // vide → Auto
      webhookUrl: 'https://your.app/webhooks/cursor'
    }
  });
} catch (e) {
  created = await cursorApi('/v0/agents', {
    method: 'POST', token: API_KEY,
    body: {
      name: 'Add README Documentation',
      instructions: 'Add README.md with installation and usage',
      source: { repository: 'https://github.com/your-org/your-repo', ref: 'main' },
      target: { autoCreatePr: true },
      webhookUrl: 'https://your.app/webhooks/cursor'
    }
  });
}
```

#### 3.5 Add Follow-up — POST `/v0/agents/{id}/followup`
Doc: [Add Follow-up](https://docs.cursor.com/en/background-agent/api/add-followup)

Body minimal:
```json
{ "prompt": { "text": "Please also add a Contributing section" } }
```

Compat:
- Ancien schéma possible: `{ message: "..." }`. En cas d’erreur 400, tenter l’autre forme.

Exemple fetch:
```javascript
try {
  await cursorApi('/v0/agents/bc_abc123/followup', {
    method: 'POST', token: API_KEY,
    body: { prompt: { text: 'Please also add a Contributing section' } }
  });
} catch (e) {
  await cursorApi('/v0/agents/bc_abc123/followup', {
    method: 'POST', token: API_KEY,
    body: { message: 'Please also add a Contributing section' }
  });
}
```

#### 3.6 Delete/Stop Agent — DELETE `/v0/agents/{id}`
Doc: [Delete Agent](https://docs.cursor.com/en/background-agent/api/delete-agent)

Exemple cURL:
```bash
curl --request DELETE \
  --url 'https://api.cursor.com/v0/agents/bc_abc123' \
  --header 'Authorization: Bearer ${API_KEY}'
```

Exemple fetch:
```javascript
await cursorApi('/v0/agents/bc_abc123', { method: 'DELETE', token: API_KEY });
```

#### 3.7 API Key Info — GET `/v0/me`
Doc: [API Key Info](https://docs.cursor.com/en/background-agent/api/api-key-info)

Exemple fetch:
```javascript
const info = await cursorApi('/v0/me', { token: API_KEY });
// { apiKeyName, createdAt, userEmail }
```

Remarque: si cet endpoint n’est pas disponible, utiliser `GET /v0/models` comme ping de validation.

#### 3.8 List Models — GET `/v0/models`
Doc: [List Models](https://docs.cursor.com/en/background-agent/api/list-models)

Exemple fetch:
```javascript
const models = await cursorApi('/v0/models', { token: API_KEY });
```

#### 3.9 List Repositories — GET `/v0/repositories`
Doc: [List Repositories](https://docs.cursor.com/en/background-agent/api/list-repositories)

Exemple fetch:
```javascript
const repos = await cursorApi('/v0/repositories', { token: API_KEY });
```

Note rate limit: endpoint fortement limité (1/min, 30/h). Mettre en cache côté client; prévoir un bouton « Refresh » pour forcer la mise à jour.


### 4) Webhooks (optionnel mais recommandé)

Doc: [Webhooks](https://docs.cursor.com/en/background-agent/api/webhooks)

Usage:
- Fournir `webhookUrl` à la création de l’agent
- Recevoir les events `statusChange` pour `ERROR` ou `FINISHED`
- Headers importants: `X-Webhook-Signature` (HMAC-SHA256), `X-Webhook-ID`, `X-Webhook-Event`

Vérification signature (Node.js):
```javascript
const crypto = require('crypto');

function verifyWebhook(secret, rawBody, signature) {
  const expectedSignature = 'sha256=' +
    crypto.createHmac('sha256', secret)
          .update(rawBody)
          .digest('hex');
  return signature === expectedSignature;
}
```

Payload type (exemple):
```json
{
  "event": "statusChange",
  "timestamp": "2024-01-15T10:30:00Z",
  "id": "bc_abc123",
  "status": "FINISHED",
  "source": { "repository": "https://github.com/your-org/your-repo", "ref": "main" },
  "target": {
    "url": "https://cursor.com/agents?id=bc_abc123",
    "branchName": "cursor/add-readme-1234",
    "prUrl": "https://github.com/your-org/your-repo/pull/1234"
  },
  "summary": "Added README.md with installation instructions"
}
```

Bonnes pratiques:
- Toujours vérifier la signature, retourner vite un 2xx, gérer les retries.

Exemple end-to-end (mini backend):
- Serveur Node d’exemple: `examples/webhook-server.js` (Express)
  - POST `/api/cursor-webhook`: valide la signature `X-Webhook-Signature` (HMAC‑SHA256) avec `CURSOR_WEBHOOK_SECRET` et enregistre les évènements en mémoire
  - GET `/api/cursor-events?agentId=...`: renvoie les évènements récents pour affichage dans l’extension
- L’UI inclut un champ « Events Server (HTTPS) »; si renseigné, les évènements sont rafraîchis périodiquement et affichés dans un panneau « Webhook Events »
- Démarrer le serveur localement: `PORT=3000 node examples/webhook-server.js` puis configurer `webhookUrl` sur `https://votre-hote/api/cursor-webhook`


### 5) Migration UI: supprimer onglets de mode, garder l’UI DOM, remplacer par API

Objectif: Unifier l’interface (plus d’onglets « mode »). Conserver la structure et l’ergonomie actuelle du mode DOM, mais substituer toute la logique DOM (sélecteurs/clicks auto) par des appels aux endpoints API Background Agents.

Plan d’action:
1. Retirer les onglets de sélection de mode. Garder un seul espace de travail (Mode API unique).
2. Si aucune clé API n’est présente: afficher l’onboarding. Sinon, afficher l’interface principale.
3. Repenser l’interface d’accueil: choix explicite « Utiliser un agent existant » vs « Créer un nouvel agent ».
   - « Agent existant »: liste avec pagination (GET `/v0/agents` + `nextCursor`), sélection d’un agent → panneau détail + conversation + follow‑up + stop/delete.
   - « Nouvel agent »: formulaire repo/ref/model (inclure option « Auto »), autoCreatePr, prompt initial; bouton « Launch Agent » (POST `/v0/agents`).
   - Une fois un agent créé, le sélectionner automatiquement dans le panneau « Agent existant ».
4. Option d’exécution de la « file de prompts »:
   - Si un agent existant est sélectionné: chaque prompt devient un follow‑up (POST `/v0/agents/{id}/followup`).
   - Si « Nouvel agent »: chaque prompt déclenche la création d’un nouvel agent (POST `/v0/agents`).
5. Panneau « Agents »: liste des agents (GET `/v0/agents`), détail (GET `/v0/agents/{id}`), conversation (GET `/v0/agents/{id}/conversation`), follow‑up et delete.
6. Gestion des erreurs dans l’UI (401/403/429/5xx) avec messages clairs et retry/backoff; cache côté client pour `/v0/repositories`.
7. Persistance: clé API, préférences (repo/ref/model/autoPR), agent sélectionné, derniers curseurs.
8. Webhooks backend (optionnel) pour synchro temps réel; sinon: polling adaptatif (ex: 2 s en RUNNING, 10–30 s sinon).

Mapping ancien → nouveau (conceptuel):
- « Sélecteur DOM » → « Instructions agent »
- « Cliques auto » → « Actions effectuées par l’agent via Cursor sur le repo »
- « Journal DOM » → « Conversation/summary de l’agent »

Décisions UX:
- Modèle « Auto »: option par défaut pour laisser Cursor choisir le modèle.
- Sélection de dépôt: mise en cache et « Refresh » manuel pour respecter les limites de `/v0/repositories`.
- Pagination agents: bouton « Charger plus » basé sur `nextCursor`.


### 6) TODO d’implémentation (checklist)

- [x] Onboarding clé API (input, Start, persistance, validation via `/v0/models` ou `/v0/agents`)
- [x] Créer client `cursorApi` (headers, erreurs, retry basique)
- [x] Supprimer les onglets de mode et unifier l’interface
- [x] Remplacer le champ sélecteur par un champ « Instructions » + options repo
- [x] Intégrer POST `/v0/agents` (Launch Agent)
- [x] Lister agents (GET `/v0/agents`) (pagination ultérieure)
- [x] Détail et statut agent (GET `/v0/agents/{id}`)
- [x] Conversation/logs (GET `/v0/agents/{id}/conversation`)
- [x] Follow-up (POST `/v0/agents/{id}/followup`)
- [x] Stop/Delete (DELETE `/v0/agents/{id}`)
- [x] Lister modèles et dépôts (GET `/v0/models`, `/v0/repositories`) pour alimenter l’UI
- [x] Gestion des erreurs et feedback utilisateur
- [ ] (Optionnel) Webhooks + vérification signature

Évolutions à ajouter / état d'avancement:
- [x] Validation clé via `/v0/me` et affichage `apiKeyName`/`userEmail` dans l’UI.
- [x] Compatibilité schémas: `prompt.text` (nouveau) vs `instructions` (ancien) pour création; `prompt.text` vs `message` pour follow‑up (fallback automatique).
- [x] Repenser l’accueil: choix « Agent existant » vs « Nouvel agent »; si existant → la file de prompts envoie des follow‑ups; sinon → création d’agents successifs.
- [x] Pagination liste d’agents avec `nextCursor` + bouton « Charger plus ».
- [x] Caching `/v0/repositories` (TTL ~3 min) + bouton « Refresh » pour invalider le cache.
- [x] Modèle: ajouter « Auto (recommandé) » par défaut et laisser le champ vide pour confier le choix à Cursor.
- [ ] Pièces jointes (images) pour création et follow‑up (base64 + dimensions) dans l’UI.
- [x] Polling adaptatif: 2–3 s sur RUNNING, 10–12 s sur états stables; backoff sur erreurs/transitoires.
- [ ] États et filtres: filtre par `status` (RUNNING/FINISHED/ERROR), recherche par nom.
- [ ] Bouton « Stop All » pour supprimer tous les agents RUNNING (sélectif, confirmation).
- [x] Option de webhook (saisie `webhookUrl`).
- [x] Webhook end‑to‑end: backend d’exemple + affichage temps réel via GET `/api/cursor-events`.

Filtres & gestion:
- [x] Filtres (status RUNNING/FINISHED/ERROR), recherche par nom et tri (date, nom, statut)
- [x] Stop All (confirmation, supprime tous les RUNNING)

Enchaînement prompts (mode existing):
- [x] Option « attendre la fin » entre prompts (polling statut jusqu’à FINISHED/ERROR)


### 7) Notes et considérations

- Auth: limiter l’exposition de la clé (ne jamais logger en clair). Prévoir un bouton « Reset API Key ».
- Polling: backoff progressif si l’agent est RUNNING; arrêter le polling si `status` passe à `FINISHED`/`ERROR`.
- UX: conserver le look & feel DOM (barres/panneaux), mais renommer les libellés pour refléter le Mode API.
- Sécurité: utiliser HTTPS pour les webhooks et vérifier la signature.
