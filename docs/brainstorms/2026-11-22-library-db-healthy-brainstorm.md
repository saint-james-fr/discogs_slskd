---
date: 2026-11-22
topic: library-db-healthy
---

# Une bibliothèque et une base saines

## Le problème, mesuré

Après la passe de tagging, la bibliothèque est taguée mais la base ne décrit pas ce qui est sur le disque.

| Symptôme | Mesure |
|---|---|
| Titres qui sont des noms de fichier | **1 342** sur 19 508, sur **291 releases** |
| Tous ont un `discogs_id` | 291 / 291 |
| Fichiers en double, candidats à la suppression | 88 |
| Fichiers dont les tags sont écrits mais la base l'ignore | ~7 371 (`tagged_at` jamais posé) |
| Renommages en attente | 6 662, désactivés |

Trois causes distinctes, à traiter séparément.

**1. Les titres.** L'import a stocké des noms de fichiers comme titres : `black - 01 make it hard`,
`CD01 01. Landslide - Hear My People`, `Nubian Mindz - Urban Beats (Original)`.

**2. Le marqueur perdu.** La passe a tourné sur mele, où la bibliothèque est montée sur `/mnt/storage` alors que la
base stocke `/Volumes/storage`. Les tags sont sur les fichiers, mais `settle_rows` n'a trouvé aucune ligne à marquer.
Le prochain passage relira donc 7 371 fichiers pour rien.

**3. Le renommage.** Il écrit le titre de la base dans le nom du fichier. Tant que les titres sont faux, il propage
l'erreur — `2000black - 01 make it hard.mp3` deviendrait `black - 01 make it hard.mp3`.

## Pourquoi la correspondance par position échoue

C'était ma première tentative et elle est fausse. Mesuré sur 199 releases :

| Positions identiques | Releases |
|---|---|
| Toutes | 22 |
| Partielles | 158 |
| Aucune | 19 |

Exemple : la base a `Inner City presents Need Your Love` en positions `1`–`21`, Discogs renvoie six pistes `A`, `B1`,
`B2`… d'une **autre édition**. Écrire par position aurait donné `Your Love (Serial Diva Club Mix)` sur `Intro`.

## L'approche : celle du legacy, qui marchait

`src/discogs/tracklist-repair.ts` fait autre chose, et c'est la bonne idée : **il compare les noms de fichiers aux
titres, jamais les positions aux positions**. Et il emprunte les titres d'un **autre pressage du même disque**.

Le raisonnement, en trois temps :

1. **Un même disque, pressé plusieurs fois, garde ses pistes.** Discogs relie ces éditions par un `master_id`. Une
   édition peut avoir des titres propres là où la nôtre n'a que des numéros.
2. **La forme des faces est le contrat.** Deux pressages du même vinyle ont les mêmes faces et le même nombre de
   pistes par face (`A1, A2, B1, B2`). C'est ce qu'on compare, pas les positions exactes.
3. **Les fichiers décident de l'ordre.** Un vinyle est classé dans l'ordre d'écoute, Discogs stocke les faces l'une
   après l'autre. On essaie les deux sens et on garde celui qui fait correspondre les noms.

Ce qui rend ça sûr : **on ne devine jamais**. Si aucun pressage ne nomme les fichiers, le release est laissé tel quel
et signalé. Le legacy l'écrit noir sur blanc : « a wrong title is worse than a number ».

## Ce qui change dans notre cas

Le legacy ne traitait que les tracklists en **placeholder** (titres `01`, `02`, `Untitled`). Nos 1 342 titres sont
différents : ce sont des **noms de fichiers**, pas des numéros. La reconnaissance est donc plus large, mais la
stratégie de correspondance reste identique :

```mermaid
flowchart TB
  A["1 342 titres suspects"] --> B{"Ressemble à un nom de fichier ?"}
  B -->|non| C["laissé tel quel"]
  B -->|oui| D["noms de fichiers du dossier"]
  D --> E["Discogs : le release + ses autres pressages"]
  E --> F{"un pressage nomme tous les fichiers ?"}
  F -->|oui| G["écrire les vrais titres"]
  F -->|non| H["signalé, rien changé"]
```

## Décisions

- **Correspondance par nom de fichier, jamais par position** : c'est ce que les chiffres imposent (22/199 seulement).
- **Emprunter à un autre pressage** via `master_id` : c'est ce que le legacy fait et ce qui règle les éditions dont
  Discogs n'a que des numéros.
- **Ne jamais deviner** : pas de correspondance = pas de changement, et le release apparaît dans le rapport.
- **Marquer la base après coup** plutôt que re-taguer : les 7 371 tags sont déjà sur les fichiers. Un script qui
  compare la taille des fichiers pose `tagged_at` sans réécrire un octet.
- **Le renommage reste une case décochée**, activée à la main quand le rapport est propre. Il ne fait pas partie de
  cette santé-là ; on l'ouvrira dans une autre session.

## Ordre d'exécution

1. **Marquer les tags déjà écrits** (rapide, aucun accès fichier en écriture) — sans ça, la prochaine passe relit tout.
2. **Réparer les titres** par nom de fichier + pressages. Rapport avant application, comme pour les suppressions.
3. **Relire le rapport de renommage** avec les titres réparés. Ce qui restera sera listé, pas appliqué.

## Rapport attendu

Un fichier markdown listant, par release : l'artiste, le titre, les fichiers du dossier, le pressage Discogs d'où
viennent les titres (avec son `release_id` pour vérifier à l'œil), et pour chaque piste `ancien titre → nouveau`.
Plus une section « non réparable » avec la raison.

## Questions laissées ouvertes

- Combien de nos 291 releases ont un `master_id` exploitable ? Inconnu avant d'interroger Discogs ; le rapport le dira.
- Les 88 doublons : leur suppression n'est pas dans ce périmètre, elle est déjà faite ou en cours.
