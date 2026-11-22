---
title: Réparer les titres par nom de fichier - Plan
type: fix
date: 2026-11-22
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
origin: docs/brainstorms/2026-11-22-library-db-healthy-brainstorm.md
---

# Réparer les titres par nom de fichier - Plan

## Goal Capsule

**Objective :** Après ce travail, chaque piste de la base porte le titre que Discogs lui donne, et un titre qui n'a pas
pu être établi reste ce qu'il était plutôt que d'être deviné. Le renommage devient alors sûr, parce que le nom d'un
fichier ne peut plus propager un titre faux.

**Means :** Reprendre la stratégie de `src/discogs/tracklist-repair.ts` — comparer les noms de fichiers aux titres, et
emprunter les titres d'un autre pressage du même `master_id` — mais pour les titres qui sont des noms de fichiers
plutôt que pour les seuls placeholders numériques.

**Authority :** Le comportement est gouverné par les Requirements. Le mécanisme par les KTD.

**Stop :** Écrire un titre qu'aucun pressage ne confirme. Toucher aux 88 doublons. Renommer un fichier.

## Product Contract

### Summary

1 342 titres sur 291 releases sont des noms de fichiers stockés comme titres. Ce plan les répare en comparant les noms
de fichiers aux titres Discogs, en empruntant à un autre pressage quand celui du release n'a que des numéros, et en
laissant tel quel ce qui ne peut pas être établi.

### Problem Frame

L'import a écrit des noms de fichiers dans la colonne `titre` :

```
black - 01 make it hard
CD01 01. Landslide - Hear My People
Nubian Mindz - Urban Beats (Original)
IG Culture - Likwid Biskit Presents Anthology- then & now - 03 03 Complete Worries
```

Le renommage du pass écrit ce titre dans le nom du fichier. Activé aujourd'hui, il produirait
`black - 01 make it hard.mp3` à partir de `2000black - 01 make it hard.mp3` — une perte d'information.

La correspondance par **position** a été essayée et écartée : sur 199 releases mesurés, seuls 22 ont des positions qui
correspondent à Discogs. La base a `1`–`21` là où Discogs liste six pistes `A`, `B1`… d'une autre édition.

Le legacy avait déjà résolu ce problème, autrement : `src/discogs/tracklist-repair.ts` compare les **noms de
fichiers** aux titres, et emprunte les titres d'un autre pressage du même disque. Sa règle est explicite : *« a wrong
title is worse than a number »*.

### Requirements

**Reconnaissance**

- R1. Un titre est suspect quand il ne peut pas être confirmé par Discogs pour le fichier qu'il désigne. La
  reconnaissance par forme (extension, marqueur de disque, artiste répété, numéro entre séparateurs) sert à éviter des
  appels réseau inutiles, jamais à décider seule : un titre qui échappe à ces formes peut encore être faux.
- R2. Un titre n'est jamais tenu pour certain parce qu'il *paraît* propre. `Landslide - Hear My People` a la forme d'un
  titre `Artiste - Titre`, et Discogs dit `Hear My People` : la forme ne prouve rien.
- R2b. La réparation par retrait de préfixe est **abandonnée** comme stratégie. Mesuré : elle a rendu
  `CD01 01. Landslide - Hear My People` en `Landslide - Hear My People`, qui est encore faux et ne sera plus jamais
  reconnu comme suspect. Un titre ne vaut que ce que Discogs en dit.

**Correspondance**

- R3. Un titre suspect est remplacé par le titre du même disque que Discogs donne pour le fichier correspondant, en
  comparant les **noms de fichiers**, jamais les positions.
- R4. Quand le tracklist du release lui-même n'a que des numéros, les titres sont empruntés à un autre pressage du
  même `master_id`, à condition que la forme des faces corresponde (mêmes faces, même nombre de pistes par face).
- R5. Un vinyle est rangé dans l'ordre d'écoute alors que Discogs liste les faces à la suite : les deux sens sont
  essayés et celui qui fait correspondre les noms l'emporte.
- R6. Quand aucun pressage ne nomme les fichiers d'un release, rien n'est changé et le release apparaît dans le
  rapport avec sa raison.

**Rapport**

- R7. Un rapport markdown liste, par release : l'artiste, le titre, le `release_id` du pressage d'où viennent les
  titres, et pour chaque piste `titre actuel → titre proposé`.
- R8. Une section « non réparable » nomme chaque release restant et pourquoi.

**Exécution**

- R9. Le rapport est produit et relu avant toute écriture en base. La réparation ne s'applique qu'après.
- R10. Aucun fichier n'est renommé, déplacé ou supprimé par ce travail.
- R11. Chaque titre écrit laisse une ligne d'audit : release, piste, ancien titre, nouveau titre, ancien chemin,
  pressage source et date. Elle vit dans `title_repairs`, une table de travail à côté de `tracks`. Le renommage
  futur s'en servira pour remplir `new_path` et remapper les chemins Rekordbox : sans elle, l'ancien titre est perdu
  et rien ne dit plus où un chemin pointait avant.

### Scope Boundaries

**Deferred for later**

- Les 6 662 renommages. Ils se rouvriront dans une autre session, une fois les titres propres.
- Poser `tagged_at` pour les 7 371 fichiers déjà tagués. C'est un script séparé, décrit dans le brainstorm, qui ne
  touche aucun fichier.
- Les 88 doublons, déjà traités par la passe de tagging.

**Outside this product's identity**

- Deviner un titre. Pas de correspondance = pas de changement.
- Réimporter les releases depuis zéro. Plus destructeur que nécessaire pour un problème de titres.

### Success Criteria

- Le rapport nomme chaque release réparé et le pressage utilisé.
- Après application, aucun titre de la base n'a la forme d'un nom de fichier, sauf ceux listés comme non réparables.
- Un échantillon relu à la main donne des titres qui ressemblent à des titres de morceaux.

### Key Decisions

- **Correspondance par nom de fichier, jamais par position** (session-settled: user-directed — chosen over matching
  by position: only 22 of 199 releases have positions that agree, and writing across editions would attach the wrong
  titles). Governs R3.
- **Ne jamais deviner** (reprise du legacy: *a wrong title is worse than a number*). Governs R6.
- **Rapport avant écriture** (session-settled: user-directed — chosen over applying directly: the same pass already
  wrote a wrong title into a filename once). Governs R9.
- **La trace est écrite avec le titre** (session-settled: user-directed — chosen over keeping the report alone: the
  report is prose, and the rename pass needs a queryable old path per track). Governs R11.

## Planning Contract

### Key Technical Decisions

- KTD1. **Porter la stratégie du legacy, pas la réinventer.** `src/discogs/tracklist-repair.ts` résout le même
  problème pour les placeholders numériques. `sameSidesAs`, `orderedToFiles`, `matchPressings` se transposent tels
  quels. Choisi plutôt qu'une nouvelle heuristique : ces fonctions ont été écrites contre cette bibliothèque.

- KTD2. **Comparer les noms de fichiers avec `normalizeForMatch`.** Le legacy replie accents, casse et ponctuation
  avant de comparer (`fileKeyOf`). Sans ça, `São Paulo` ne correspond pas à `Sao Paulo`. La fonction existe déjà
  côté Node ; son équivalent Rust est à écrire avec le même comportement.

- KTD3. **La reconnaissance est plus large que celle du legacy.** Le legacy ne traite que des titres-placeholders
  (`01`, `Untitled`). Ici les titres sont des noms de fichiers, reconnus par les formes mesurées :
  `CD01 01. …`, `<artiste> - …`, `<titre du release>` au milieu, un numéro à deux chiffres entre séparateurs, un
  numéro répété. Choisi plutôt qu'une regex unique : chaque forme a été observée séparément sur cette bibliothèque.

- KTD4. **Un seul aller-retour Discogs par release plus une page de versions.** Le legacy demande le release puis
  `fetchMasterVersions` (25 par page). Le client Rust a déjà `release(token, id)`; il lui manque l'appel aux versions
  d'un master. Choisi plutôt que de balayer la recherche Discogs : le `master_id` est la bonne clé.

- KTD5. **Le rapport est le contrat.** Un `TitleRepairReport` en mémoire, rendu en markdown, écrit avant toute
  `UPDATE`. Choisi plutôt qu'un mode `--apply` implicite : le même rapport sert à relire et à appliquer.

### Assumptions

- Discogs expose `master_id` sur les releases de cette bibliothèque. Non vérifié : le rapport dira combien en ont un.
- Le format des positions d'un pressage (`A1`, `A2`, `B1`) reste comparable entre éditions du même master.
- Une release dont Discogs n'a que des numéros restera non réparable, et c'est accepté.

### Technical Design

```mermaid
flowchart TB
  A["tracks: titres suspects"] --> B["grouper par release"]
  B --> C["lister les fichiers du dossier"]
  C --> D["Discogs: release + versions du master"]
  D --> E{"forme des faces identique ?"}
  E -->|non| H["non réparable"]
  E -->|oui| F{"les noms correspondent ?"}
  F -->|oui| G["titres proposés"]
  F -->|non, sens inverse| F2{"correspond dans l'autre sens ?"}
  F2 -->|oui| G
  F2 -->|non| H
  G --> R["rapport markdown"]
  H --> R
  R --> W["relu, puis UPDATE"]
```

## Implementation Units

### U1. Lire ce que chaque titre devrait être

- **Goal :** Pour chaque piste, savoir si son titre actuel est celui que Discogs donne pour le fichier, et lequel
  sinon. Pas de reconnaissance par forme seule : la comparaison à Discogs est la seule autorité.
- **Requirements :** R1, R2, R2b
- **Dependencies :** U2, U3, U4
- **Files :** `rebuild/crates/core/src/library/track_title.rs`, `rebuild/crates/core/tests/library_tools.rs`
- **Approach :**
  1. La liste des fichiers du dossier donne les clés à apparier ; Discogs donne les titres candidats.
  2. Un titre actuel qui égale, une fois replié, le titre apparié est **confirmé** et n'apparaît pas au rapport.
  3. Un titre qui diffère est **proposé** au changement, quelle que soit sa forme — c'est ce qui rattrape
     `Landslide - Hear My People`.
  4. La reconnaissance par forme reste, mais seulement pour décider quels releases méritent une requête. Jamais pour
     déclarer un titre correct.
  5. `strip_filename_prefix` est supprimé : c'est une réparation par devinette, et elle produit des titres faux.
- **Patterns to follow :** la règle du legacy — *a wrong title is worse than a number* ; le rapport de
  `rebuild/crates/core/src/library/report.rs` pour la forme.
- **Test scenarios :**
  - Un titre qui égale le titre Discogs n'est pas proposé.
  - `Landslide - Hear My People` face à `Hear My People` est proposé.
  - Un titre qui n'a aucune forme suspecte mais diffère de Discogs est quand même proposé (R2).
  - Un release dont Discogs n'a que des numéros n'est pas modifié (R6).
- **Verification :** Sur un échantillon de dix releases, chaque proposition est un vrai titre de morceau, et aucun
  titre déjà correct n'est proposé.

### U2. Replier un nom pour la comparaison

- **Goal :** Deux noms qui ne diffèrent que par la casse, les accents ou la ponctuation comparent égal.
- **Requirements :** R3
- **Dependencies :** none
- **Files :** `rebuild/crates/core/src/library/track_title.rs`, `rebuild/crates/core/tests/library_tools.rs`
- **Approach :** Porter `normalizeForMatch` de `src/import/normalize.ts` et `fileKeyOf` de `tracklist-repair.ts` :
  retirer l'extension, le numéro de piste de tête, replier les accents, ne garder que les mots. La note après un
  tiret est conservée, parce que deux mixes d'un même morceau ne diffèrent que par elle.
- **Patterns to follow :** `src/import/normalize.ts`, `fileKeyOf` dans `tracklist-repair.ts`.
- **Test scenarios :**
  - `São Paulo.flac` et `Sao Paulo` donnent la même clé.
  - `02 - Body and Soul.flac` et `Body And Soul` donnent la même clé.
  - `Empty Faces (single version)` et `Empty Faces` donnent des clés différentes.
- **Verification :** Un échantillon de dossiers réels compare correctement.

### U3. Apparier un pressage aux fichiers du dossier

- **Goal :** Un tracklist Discogs et une liste de noms de fichiers se correspondent, dans l'ordre ou à l'envers.
- **Requirements :** R3, R4, R5
- **Dependencies :** U2
- **Files :** `rebuild/crates/core/src/library/track_title.rs`, `rebuild/crates/core/tests/library_tools.rs`
- **Approach :** Porter `sameSidesAs` (mêmes faces, même compte par face), `orderedToFiles` (essai dans les deux sens)
  et `matchPressings` (premier pressage qui nomme tous les fichiers). Ce sont des fonctions pures : ni I/O ni réseau.
- **Patterns to follow :** `sameSidesAs`, `orderedToFiles`, `matchPressings` dans `tracklist-repair.ts`.
- **Test scenarios :**
  - Un tracklist `A1,A2,B1,B2` et quatre fichiers correspondants s'apparient.
  - Le même tracklist avec les fichiers dans l'ordre inverse s'apparie aussi.
  - Deux pressages de formes différentes ne s'apparient pas.
  - Un pressage qui ne nomme que trois fichiers sur quatre ne s'apparie pas.
- **Verification :** Les cas réels de la bibliothèque s'apparient ou sont rejetés sans exception.

### U4. Interroger Discogs pour le release et ses pressages

- **Goal :** Obtenir le tracklist d'un release et les versions de son master.
- **Requirements :** R4
- **Dependencies :** none
- **Files :** `rebuild/crates/core/src/collection/http.rs`, `rebuild/crates/core/src/collection/mod.rs`
- **Approach :** Le client a déjà `release(token, id)`. Ajouter l'appel aux versions d'un master
  (`/masters/{id}/versions`, une page de 25), en réutilisant le même espacement de requêtes et le même typage d'erreur.
  Le payload doit exposer `master_id` sur un release, qui n'est pas encore lu.
- **Patterns to follow :** `HttpDiscogs::release` et `page` : même gestion 429, même `DiscogsError`.
- **Test scenarios :**
  - Un release renvoie son `master_id`.
  - Les versions d'un master renvoient des releases avec leur tracklist.
  - Un 429 est rapporté comme `RateLimited`, pas comme une erreur de parsing.
- **Verification :** Un appel réel sur un release de la bibliothèque renvoie le master et ses versions.

### U5. Produire le rapport, puis appliquer

- **Goal :** Un rapport markdown de chaque titre proposé, et une application séparée qui ne fait que des `UPDATE`.
- **Requirements :** R6, R7, R8, R9, R10, R11
- **Dependencies :** U1, U2, U3, U4
- **Files :** `rebuild/crates/core/src/library/track_title.rs`, `rebuild/crates/core/src/collection/sync.rs`
- **Approach :** Une passe lit les 291 releases, apparient, et rend un rapport. Le rapport liste chaque piste avec
  `actuel → proposé` et le `release_id` du pressage source. L'application relit le rapport et exécute un `UPDATE` par
  piste, dans une seule transaction.
- **Patterns to follow :** le rendu de `rebuild/crates/core/src/library/report.rs` (sections par release, tableaux).
- **Test scenarios :**
  - Un release réparable apparaît avec ses pistes et le `release_id` source.
  - Un release non réparable apparaît dans la section dédiée avec sa raison.
  - Aucun `UPDATE` n'est exécuté quand le rapport n'est pas demandé en application.
  - Après application, un titre suspect est devenu le titre Discogs.
- **Verification :** Le rapport relu à la main donne des titres plausibles sur un échantillon de dix releases.

## Verification Contract

| Gate | Command | Applies to |
|---|---|---|
| Tests core | `cd rebuild && cargo nextest run -p dss-core library::` | U1, U2, U3 |
| Tests collection | `cd rebuild && cargo nextest run -p dss-core collection::` | U4 |
| Gate complet | `cd rebuild && just check` | all |
| Relecture du rapport | le rapport produit sur la base réelle, lu par l'utilisateur | U5 |

## Definition of Done

- Chaque forme de titre mesurée est reconnue, et les titres propres ne le sont pas.
- Le rapport a été produit sur la base réelle et relu.
- Aucun titre n'est modifié sans qu'un pressage ne le confirme.
- Aucun fichier n'a été renommé, déplacé ou supprimé.
- Les tests passent sous `just check`.

## Appendix

Mesures du 2026-11-22, sur `~/Library/Application Support/com.darksoulseek.rebuild/app.db` :

- 1 342 titres suspects sur 19 508, répartis sur 291 releases, tous avec un `discogs_id`.
- Correspondance des positions sur 199 releases testés : 22 complètes, 158 partielles, 19 aucune.
- 88 doublons candidats ; 1 fichier corrompu supprimé (`Seawind 02 - Free.flac`, `invalid residual`).
- `12 - Seiji's Jam.flac` vérifié sain — le rapport d'audit qui le disait corrompu se trompait.
