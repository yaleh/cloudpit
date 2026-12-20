<!-- cloudpit-translation-banner -->
> **Synchronisation de la traduction** — Cette traduction suit le [README anglais](../README.md) (`source-commit: 9d70b0b48`, `source-date: 2026-12-16`). Les commandes d'installation, le tableau des agents et les références de captures d'écran suivent la version anglaise.

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>Une interface web auto-hébergée pour sept agents de codage IA.</b><br>
  Exécutez-la sur la machine où travaillent vos agents, puis utilisez vos projets, vos sessions et
  la configuration de vos agents depuis un navigateur de bureau ou un téléphone.</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">Versions</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">Problèmes</a> ·
    <a href="./README.md">Documentation</a> ·
    <a href="../CONTRIBUTING.md">Contribuer</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <a href="./README.de.md">Deutsch</a> · <a href="./README.ko.md">한국어</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.tr.md">Türkçe</a> · <a href="./README.es.md">Español</a> · <b>Français</b> · <a href="./README.id.md">Bahasa Indonesia</a> · <a href="./README.it.md">Italiano</a></sub></p>
</div>

## Capture d'écran principale

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="Une conversation Cloudpit avec les lignes de raisonnement, les lignes d'outils et le compositeur" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="La même conversation sur un téléphone" width="260">
</p>

Toutes les images de cette page et des guides proviennent d'une instance de démonstration isolée en cours d'exécution. L'ensemble complet, avec la route et le thème de chaque capture, se trouve dans la [galerie de captures d'écran](./user/screenshots.md).

## Pourquoi Cloudpit

Cloudpit place une seule interface web au-dessus des agents de codage que vous utilisez déjà. Elle découvre les projets et les conversations déjà présents sur la machine, conserve les paramètres et les identifiants propres à chaque agent, et ajoute ce qu'un terminal ne vous donne pas :

- **Sept agents, un seul espace de travail.** Claude Code, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek et Antigravity partagent la même liste de sessions, le même sélecteur de modèles et la même transcription.
- **Sessions résidentes.** Gardez un processus d'agent vivant entre les tours au lieu de payer le démarrage à chaque message, avec une barre d'état, un plafond d'inactivité et une entrée qui atteint le processus.
- **Des vues au-delà du chat.** Fichiers et gestion de versions, sessions de navigateur, tableaux de tâches, graphe d'architecture et diagnostics sont des onglets de la même session.
- **Utilisable de partout.** La mise en page s'adapte au téléphone, et le serveur peut se placer derrière votre propre proxy inverse et TLS.
- **Auto-hébergée par conception.** Les fichiers du projet, les identifiants des agents et les transcriptions restent là où les agents les gardent déjà ; Cloudpit les indexe au lieu de les posséder.

## Démarrage rapide

Nécessite **Node.js 22 ou plus récent**, ainsi qu'au moins une CLI d'agent de codage installée et connectée.

```bash
npx @yalehwang/cloudpit
```

Ou installez-la globalement pour la garder :

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

Ouvrez `http://localhost:3001`. Le premier lancement crée le compte unique, puis exécute un court assistant de configuration initiale pour votre identité git et les connexions facultatives des agents. Les projets et sessions existants sont découverts automatiquement : il n'y a rien à importer.

Deux modes de distribution facultatifs partent de ce dépôt : le lanceur expérimental de bac à sable Docker (`npx @yalehwang/cloudpit sandbox ~/my-project`, voir [docker/](../docker/)) et l'application de bureau Windows dans la barre d'état système, depuis [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

Pour une installation persistante, suivez [Déploiement](./admin/deployment.md), [Configuration](./reference/configuration.md) et [Données et sauvegarde](./admin/data-and-backup.md).

## Agents pris en charge

Cloudpit fournit sept runtimes de fournisseur. Une session appartient à l'agent qui l'a démarrée, et la CLI de chaque agent conserve ses propres identifiants, sa configuration et son répertoire de transcriptions.

| Agent | Identifiant du runtime | Cycle de vie | Remarques |
| --- | --- | --- | --- |
| Claude | `claude` | par exécution ou résident | CLI Claude Code ; l'agent par défaut |
| Codex | `codex` | par exécution ou résident | CLI OpenAI Codex |
| Cursor | `cursor` | par exécution uniquement | CLI Cursor |
| OpenCode | `opencode` | par exécution uniquement | CLI OpenCode |
| CodeBuddy | `codebuddy` | résident uniquement | surface en lecture seule et un hôte ACP résident |
| DeepSeek | `dsh` | résident uniquement | un unique hôte DSH partagé |
| Antigravity | `agy` | résident uniquement | catalogue de la CLI Antigravity |

Les niveaux de raisonnement, les modes d'autorisation, les catalogues de modèles et le processus de connexion diffèrent selon l'agent ; le [guide des fournisseurs et des modèles](./user/providers-and-models.md) contient la matrice complète des capacités et la [référence des fournisseurs](./reference/providers.md) en garde la copie stable.

## Visite des fonctionnalités

| Domaine | Ce que vous obtenez | Guide |
| --- | --- | --- |
| Chat et compositeur | Transcriptions en flux avec lignes de raisonnement et d'outils, pièces jointes, suggestions de réponse et un compositeur attentif aux autorisations | [Chat et compositeur](./user/chat-and-composer.md) |
| Sessions résidentes | Un processus d'agent durable par session, avec une barre d'état et un plafond d'inactivité | [Sessions résidentes](./user/resident-sessions.md) |
| Voix | Dictée via un moteur de reconnaissance configurable, y compris le chemin de capture en temps réel | [Voix](./user/voice.md) |
| Fichiers et gestion de versions | Arborescence du projet, éditeur de code, état git, branches, historique et worktrees | [Onglets de l'espace de travail](./user/workspace-tabs.md) |
| Navigateur | Sessions de navigateur pilotées par les agents, avec vue en direct et contrôles | [Onglets de l'espace de travail](./user/workspace-tabs.md) |
| Tâches | L'intégration facultative TaskMaster | [Onglets de l'espace de travail](./user/workspace-tabs.md) |
| Plugins | Onglets, services backend et intégrations tiers | [Paramètres et diagnostics](./user/settings-and-diagnostics.md) |
| Inférence | Un point de terminaison partagé et deux profils fixes pour les fonctions basées sur un LLM qui ne sont pas des sessions de codage | [Fournisseurs et modèles](./user/providers-and-models.md) |
| Cockpit | La vue d'attention à l'échelle de la flotte pour le travail en cours | [Cockpit](./user/cockpit.md) |
| Quay | Le tableau des tâches d'un projet et les états par lesquels passe le travail | [Quay](./user/quay.md) |
| Architecture | Un graphe de fichiers et d'entités pour la session | [Architecture](./user/architecture.md) |
| Diagnostics | Santé des fonctionnalités, journaux et échecs récents | [Paramètres et diagnostics](./user/settings-and-diagnostics.md) |

## Surfaces de l'espace de travail

Dans une session, la barre d'onglets affiche ces vues :

| Surface | Ce qu'elle montre | Apparaît quand |
| --- | --- | --- |
| Chat | La conversation ; toujours en premier | Toujours |
| Quay | Le tableau des tâches du projet | Le projet possède `.quay/config.yml` |
| Architecture | Le graphe de fichiers et d'entités | Le projet possède un index d'analyse ArchGuard |
| Fichiers | L'arborescence du projet et l'éditeur de code | Toujours |
| Gestion de versions | État git, branches, historique et worktrees | Toujours |
| Navigateur | Sessions de navigateur ouvertes par les agents | Le navigateur est activé dans les paramètres |
| Tâches | Tâches TaskMaster | TaskMaster est activé dans les paramètres |
| Shell | Un terminal dans le répertoire du projet | Toujours ; désactivé pour les sessions résidentes |
| Onglets de plugins | La vue propre à chaque plugin activé | Le plugin est installé et activé |

Les paramètres comptent 14 sections : Agents, Apparence, Cet appareil, Git, API et jetons, Voix, Tâches, Inférence, Cockpit, Navigateur, Plugins, Notifications, À propos et Diagnostics. [Paramètres et diagnostics](./user/settings-and-diagnostics.md) couvre chacune d'elles.

## Configuration et données

Le serveur lit `SERVER_PORT` (par défaut `3001`), `HOST` (par défaut `0.0.0.0` ; utilisez `127.0.0.1` pour rester en local), `DATABASE_PATH`, `CLOUDPIT_HOME` et les répertoires personnels propres à chaque fournisseur. La [référence de configuration](./reference/configuration.md) liste l'ensemble complet, ses valeurs par défaut et les règles de priorité.

L'état durable vit sous `~/.cloudpit`, ou dans `$CLOUDPIT_HOME` lorsqu'il est défini. `auth.db` contient le compte, l'index des projets et des sessions, les paramètres, les jetons OAuth et l'état d'observation, à côté des pièces jointes et des données vocales. La politique du serveur est un fichier distinct dans `~/.config/cloudpit/server.settings.json`.

Les fichiers du projet et les transcriptions des agents ne sont **pas** la propriété de Cloudpit : ils restent dans les répertoires propres aux agents, et l'index des sessions ne fait que pointer vers eux. Voir [Données et sauvegarde](./admin/data-and-backup.md) pour l'agencement complet, ce qu'il faut sauvegarder et le fonctionnement d'une restauration.

## Sécurité

Cloudpit est une application **mono-utilisateur et auto-hébergée**. La première inscription crée l'unique compte ; toute requête ultérieure est limitée au jeton de ce compte.

- **Écoute et authentification.** `HOST=0.0.0.0` est la valeur par défaut pour qu'un téléphone de votre réseau puisse se connecter. Utilisez `HOST=127.0.0.1` lorsque vous n'en avez pas besoin, et placez un proxy inverse avec TLS devant le port avant de l'exposer. Voir [Authentification et accès](./admin/auth-and-access.md) et [Déploiement](./admin/deployment.md).
- **Les identifiants des agents restent chez les agents.** Les connexions sont écrites dans le magasin d'identifiants propre à chaque fournisseur ; Cloudpit ne sert pas de proxy pour le compte. Les clés d'API et jetons d'accès personnels de Cloudpit se trouvent dans **Paramètres → API et jetons**.
- **Les sessions résidentes partagent la frontière de confiance du serveur.** Un processus d'agent résident s'exécute avec l'utilisateur système du serveur. N'activez le mode résident que pour des projets et des machines de confiance.
- **Gardez la racine de données privée.** `auth.db` contient le compte, les clés d'API et les jetons OAuth ; sauvegardez-la et protégez-la comme tout autre magasin d'identifiants.

Voir [Données et sauvegarde](./admin/data-and-backup.md) pour l'agencement de l'état et [Déploiement](./admin/deployment.md) pour une installation durcie.

## Développement

```bash
npm install
npm run dev        # serveur sur :3001 plus le serveur de développement Vite
npm run build      # bundle client et compilation du serveur
npm test           # suites de tests du serveur et des scripts
npm run typecheck  # projets TypeScript racine, serveur et scripts
```

Le serveur et les scripts sont en TypeScript (ou en JavaScript à vérification stricte dans `scripts/`) avec un client React/Vite. Le travail de développement est suivi sous forme de tâches, d'objectifs et de décisions dans `tasks/`, `goals/` et `adr/`. Commencez par [CONTRIBUTING.md](../CONTRIBUTING.md), puis l'[index de la documentation](./README.md) et l'[architecture du runtime de chat](./architecture/README.md).

Les contrôles de documentation sont de simples scripts Node, par exemple `node scripts/docs-check.mjs --scope readme` et `node scripts/docs-check.mjs --scope screenshots`.

## Publication des versions

Les versions sont produites depuis `develop` par deux workflows déclenchés manuellement dans `.github/workflows/` :

1. **Release** — incrémente la version avec release-it, met à jour [CHANGELOG.md](../CHANGELOG.md), crée l'étiquette `vX.Y.Z`, crée la Release GitHub et publie `@yalehwang/cloudpit` sur npm.
2. **Desktop Release** — construit l'application Windows dans la barre d'état système et le runtime de serveur local pour cette étiquette, puis les joint à la release.

L'historique des versions se trouve dans [CHANGELOG.md](../CHANGELOG.md) et sur [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

## FAQ

<details>
<summary>Faut-il aussi un abonnement à une IA ?</summary>

Oui. Cloudpit est l'interface, pas le modèle. Vous apportez votre propre compte d'agent ou votre accès API pour Claude, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek ou Antigravity.

</details>

<details>
<summary>Puis-je l'utiliser sur mon téléphone ?</summary>

Oui. Exécutez le serveur sur votre machine et ouvrez `http://<votre-ip>:3001` depuis le téléphone. La mise en page passe à un en-tête compact, un sélecteur de vues en bas et un compositeur adapté au téléphone.

</details>

<details>
<summary>Cloudpit garde-t-il sa propre copie de mes conversations ?</summary>

Il garde un index, pas une seconde transcription. Les projets et sessions sont découverts dans les répertoires propres aux agents ; supprimer la base de données de Cloudpit ne supprime pas ces transcriptions.

</details>

<details>
<summary>Les modifications faites dans l'interface affectent-elles la configuration de mes agents ?</summary>

Oui. Les serveurs MCP, les autorisations et les paramètres de fournisseur que vous modifiez dans l'interface sont écrits dans la même configuration que les agents lisent nativement, et l'inverse est vrai aussi.

</details>

<details>
<summary>Où signaler un bug ?</summary>

Ouvrez une issue sur [github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues). Indiquez la version de la release, le fournisseur concerné et les lignes pertinentes du journal du serveur.

</details>

## Relation avec le projet d'origine

Cloudpit est un fork de [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui), publié sur npm sous le nom [`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit). Le fork s'est séparé du projet d'origine à `v1.37.3` et a depuis développé ses propres fournisseurs, son runtime de sessions et ses surfaces d'espace de travail. Le travail du projet d'origine après la séparation n'est pas fusionné automatiquement, et la portée npm `@cloudcli-ai` ainsi que les images Docker construites à partir d'elle appartiennent au projet d'origine, pas à ce dépôt. L'historique propre au fork se trouve dans [CHANGELOG.md](../CHANGELOG.md) et sur [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

---

GNU Affero General Public License v3.0 ou ultérieure (AGPL-3.0-or-later) — voir [LICENSE](../LICENSE) pour le texte complet, y compris les conditions supplémentaires de la Section 7.

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
