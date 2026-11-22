# Réparation des titres — synthèse du rapport

Base : copie de `~/Library/Application Support/com.darksoulseek.rebuild/app.db` (15:41). Rapport complet :
[2026-11-22-title-repair-report.md](2026-11-22-title-repair-report.md).

## Ce qui a tourné

Une requête Discogs par release (les versions de master ont été désactivées : sur cette bibliothèque les
tracklists stockées sont celles du release lui-même). 1 367 releases examinés, 6 988 pistes fichier.

## Résultat

| | Releases | Titres |
|---|---|---|
| Propositions | 355 | 1 344 |
| dont dossiers incomplets | 310 | 1 181 |
| dont dossiers complets, alignement partiel | 29 | 111 |
| dont dossiers complets, alignement complet et ordonné | 16 | 52 |
| Refusés (aucun nom ne correspond) | 318 | — |
| Non interrogés | 1 | — |

## Le problème que le rapport a révélé

Les fichiers ne sont pas toujours à la place que la base leur donne. Sur un dossier incomplet, les noms se
décalent d'une piste : `A1 Everything Is Changing (Swag Dub)` est proposé en `Jay's Naked Edit` parce que le
fichier `01.Jay's Naked Edit.flac` est rangé sur la ligne A1. Le titre suit alors le fichier, mais la ligne garde sa
position — et le titre de la piste manquante se retrouve en double sur la dernière ligne. Même sur des dossiers
complets, l'ordre peut être permuté (faces A/B inversées), donc un alignement parfait ne suffit pas toujours :
`Sugarhill Gang — Rapper's Delight` propose d'échanger les versions courte et longue entre A et B.

Conclusion : **rien n'a été appliqué**. Écrire ces 1 181 titres propagerait le décalage dans les tags, puis
dans les noms de fichiers au renommage. C'est exactement le « a wrong title is worse than a number » du legacy.

## Le sous-ensemble sûr (à relire)

Seize releases ont un dossier complet et un alignement complet dans l'ordre :

- 345771 — Sugarhill Gang — Rapper's Delight — 2 titre(s)
- 1252793 — Karma (9) — Celebration — 1 titre(s)
- 2519591 — Theo Parrish — Sketches Pt 2 — 3 titre(s)
- 2527953 — Isolée — The Fantastic Researches Of Yushin Maru — 1 titre(s)
- 2703325 — Rahaan — Edits Vol 3 — 3 titre(s)
- 2963729 — Tania Maria — Taurus — 7 titre(s)
- 2998113 — Unknown Artist — Distant Planet (Star Trek Remix) — 1 titre(s)
- 3058849 — Floorplan — Sanctified EP — 3 titre(s)
- 3060950 — Fudge Fingas — What Works EP — 3 titre(s)
- 4313423 — Juan Atkins / Audio Tech — I Love You / Techno City '95 (Archiv #07) — 2 titre(s)
- 4352146 — Bonnie Banane — Muscles — 1 titre(s)
- 4370215 — F.S. Blumm & Nils Frahm — Music For Lovers Music Versus Time / Music For Wobbling Music Versus Gravity — 8 titre(s)
- 4529335 — Various — Südstadt — 4 titre(s)
- 4574336 — D'Marc Cantu — Some Fantasies Are Good — 4 titre(s)
- 4725930 — Vik'In (Very International Kadence In) — Very International Kadence' In — 1 titre(s)
- 4763372 — Dazzle (12) — Layin' In The Shade — 8 titre(s)

Le rapport les détaille en tête de fichier. Certains demandent un coup d'œil (Rapper's Delight, Karma
`Amani → Piano Intro.`).

## Ce qui est en place pour la suite

- `master_id` et `/masters/{id}/versions` dans le client Discogs (U4), avec tests de contrat.
- `title_repair` : rapport markdown, options `--all`, `--limit`, `--complete-only`, `--versions`, `--apply`,
  `--out`.
- `--apply` n'écrit que les releases dont le dossier est complet **et** dont toutes les pistes sont appariées ; les
autres restent dans le rapport.
- **La trace** : chaque titre écrit laisse une ligne dans `title_repairs` — `release_id`, `discogs_id`, `position`,
  `old_title`, `new_title`, `old_path`, `new_path` (vide jusqu'au renommage), `source_release_id`, `applied_at`,
  `run`. C'est la table que le renommage remplira et que le remap Rekordbox lira pour savoir où chaque ancien
  chemin pointait.

## Prochaines étapes proposées

1. Relire le sous-ensemble sûr et l'appliquer (`--apply`), ce qui remplit `title_repairs`.
2. Réparer le mapping fichier ↔ piste des 310 dossiers incomplets (décalage), avant de toucher à leurs titres.
3. Renommer, puis remplir `new_path` et remapper les chemins Rekordbox.


## Application (soirée du 22/11)

Trois passes ont écrit dans la base live, chacune après une sauvegarde `VACUUM INTO` :

| Passe | Décideur | Titres écrits |
|---|---|---|
| 1 | nom de fichier (nettoyage seul) | 49 |
| 2 | Jev, noms + positions | 919 |
| 3 | Jev, durées réelles + noms | 113 puis 142 |

`title_repairs` contient **1 234 lignes** : `decided_by` = `filename` (49) ou `jev` (1 185), avec la confiance
du modèle, l'ancien titre, le nouveau et l'ancien chemin. `pragma integrity_check` : `ok`.

**Résultat : 1 342 → 497 titres encore en forme de nom de fichier** (une quatrième passe, sur les autres pressages du master, en a corrigé 19). Les 497 restants :

- 384 ont un fichier dont ni le nom ni la durée ne soutient un titre Discogs (Jev sans confiance, ou nom trop
  pauvre) ;
- 113 sont des pistes sans fichier : aucune preuve, donc rien d'écrit ;
- répartis sur 166 releases.

La passe « autres pressages » (`--only-suspects --versions`) a examiné 145 releases, en a corrigé 17 (22 titres) et en a
refusé 45 : pour elles, aucun pressage ne nomme les fichiers.

Le garde-fou a refusé plus de propositions qu'il n'en a accepté : une décision Jev n'est écrite que si elle est
confiante (≥ 0,6), qu'une position Discogs n'est revendiquée que par un fichier, **et** que le nom du fichier ou sa
durée réelle la soutient. C'est ce qui distingue cette passe d'une réécriture en aveugle.

## Consolidation des fichiers réparés (22/11, soirée)

Le renommage, volontairement absent de la réparation de titres, a été fait après coup, sur les seuls fichiers
réparés :

- **1 254 fichiers renommés** sur le volume, au format `Titre.ext` (numéro de piste conservé dans les tags) ;
- `tracks.filed_path` mis à jour, `title_repairs.new_path` rempli : c'est le pont vers Rekordbox ;
- **2 fichiers non renommés** parce que le chemin enregistré n'existe plus sur le volume (Golden Donna - CGI001,
  pistes 3 et 4) ; rien n'a été inventé ;
- **aucune suppression, aucun déplacement de dossier** ;
- les tags des fichiers renommés sont réécrits depuis la base (titre, artiste, album, album artist, année,
  genre/styles, piste, label, catalogue), avec `retagged_at` comme marqueur.

Le fichier `master.db` de Rekordbox a été sauvegardé avant toute opération dans
`~/code/backups/rekordbox-20261122-1903/`. Le remap des chemins Rekordbox se fait à partir de
`title_repairs.old_path → new_path`.

## Rekordbox (22/11, 20:03)

`master.db` est chiffré en SQLCipher. Ouvert avec la clé publique du format, il a été mis à jour pour les fichiers
renommés : `djmdContent.FolderPath`, `FileNameL` et `Title` suivent `title_repairs.old_path → new_path`.

- Rekordbox était fermé (aucun process ni agent) avant l'opération ;
- **1 178 lignes** mises à jour ; 76 fichiers de l'audit ne sont pas dans la collection Rekordbox ;
- sauvegardes : `~/code/backups/rekordbox-20261122-1903/` (avant lecture) et
  `~/code/backups/rekordbox-20261122-2003/` (juste avant remplacement) ;
- `PRAGMA integrity_check` : `ok` après remplacement.

Le mapping complet reste dans `2026-11-22-rekordbox-paths.csv`.
