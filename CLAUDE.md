# Notes pour Claude Code

<!-- deploiement:auto -->
## Déploiement — à lire avant de mettre en ligne (mis à jour le 01/12/2026)

- **Hébergeur : Cloudflare Workers** (assets statiques), worker `beyond-the-mekong`, compte Cloudflare NeuraWeb.
- URL : https://beyond-the-mekong.san3neb.workers.dev
- **Déployer depuis la CLI** : `npm run build && npx wrangler deploy` (config `wrangler.jsonc`, dossier publié `dist/`).
- Le dépôt GitHub `KushiTdm/travel` sert d'**historique seulement** : un `git push` ne déploie rien (aucun build Cloudflare relié au dépôt).
- Sécurité des dépendances : `CHECK_ONLY=1 ONLY='<dossier>' ./fix-vulnerabilites.sh` depuis `Projets Dev/` (seuils dans `scripts/security-floors.cjs`, failles de la veille Supabase).
