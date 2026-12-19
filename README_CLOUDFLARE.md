# Guide de déploiement Cloudflare — Dr Eyame Reda

> **Note importante (Loi marocaine 09-08 / CNDP)** : Avant d'héberger des données de santé réelles de patients sur Cloudflare, vérifiez la localisation du stockage D1/R2, les transferts internationaux de données, l'accord de sous-traitance (DPA) et les déclarations ou autorisations requises auprès de la CNDP.

## Architecture

- **Frontend (PWA)** : React + TypeScript + Vite + Tailwind CSS (`./dist`)
- **API Backend (Local / Preview / Node)** : Express + `better-sqlite3` (`server.ts`, `server/routes_*.ts`)
- **API Backend (Cloudflare Edge)** : `worker/index.ts` (Workers + D1 + R2 + Web Crypto API)
- **Base de données** : SQLite compatible Cloudflare D1 (`migrations/0001_initial_schema.sql`, `migrations/0002_seed_reference.sql`)
- **Stockage documents privés** : Répertoire privé local en développement / Cloudflare R2 en production

## 1. Installation locale

```bash
npm install
npm run dev
```

L'application démarre sur `http://localhost:3000`. Au premier lancement, un assistant sécurisé permet de créer le compte principal **Dr. Eyame Reda** (`DOCTOR`).

## 2. Création des ressources Cloudflare

```bash
npx wrangler login

# Créer la base de données D1
npx wrangler d1 create dr-eyame-reda-db

# Copier le database_id retourné dans wrangler.toml

# Appliquer les migrations D1
npx wrangler d1 migrations apply dr-eyame-reda-db --remote

# Créer le bucket privé R2 pour les documents médicaux
npx wrangler r2 bucket create dr-eyame-reda-documents
```

## 3. Configuration des secrets

```bash
npx wrangler secret put SESSION_SECRET
npx wrangler secret put BACKUP_ENCRYPTION_KEY
```

Ne placez **jamais** de clés privées ou de mots de passe dans le code frontend (`src/`).

## 4. Build et déploiement

```bash
npm run build
npx wrangler deploy
```

## 5. Domaine personnalisé

Dans `wrangler.toml`, décommentez et adaptez la ligne `routes` dans `[env.production]`, puis exécutez :

```bash
npx wrangler deploy --env production
```
