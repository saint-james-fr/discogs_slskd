//! Retag and rename the files whose title was repaired: the file takes the title the store now holds, its tags are
//! rewritten from the same data, and the old path is bound to the new one in `title_repairs.new_path`.
//!
//! This is the step the rename was deferred for. Renaming without the audit would lose the link between a Rekordbox
//! path and the file it points at; the `title_repairs` row is that link, and `new_path` is filled here.
//!
//! Dry run by default: it writes the plan as markdown and touches nothing. `--execute` writes the tags, renames the
//! file, and updates the store. A file whose name is already the title is still retagged, and its `new_path` is set to
//! the path it already had.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use domain::Catalog;
use dss_core::library::{
    FileTagWriter, TagWriter, library_track_file_name, patch_for_track, unique_file_name,
};
use rusqlite::Connection;

use super::say;

/// One file to consolidate: the store's row, and the title it should carry.
struct Row {
    id: i64,
    release_id: i64,
    position: String,
    old_title: String,
    new_title: String,
    path: String,
    artist: String,
    album: String,
    year: Option<u16>,
    genres: Vec<String>,
    styles: Vec<String>,
    label: Option<String>,
    catalog_number: Option<String>,
}

#[expect(
    clippy::disallowed_methods,
    reason = "an operator tool: it opens the store it was pointed at and plans the files it names"
)]
pub(super) fn run(
    db: &Path,
    report_path: &Path,
    execute: bool,
    limit: Option<usize>,
    retag: bool,
    tags_only: bool,
) -> Result<usize, Box<dyn std::error::Error>> {
    // A dry run only reads, and the live store's `-shm` may not be ours to create: read a snapshot instead. An
    // execution writes, so it opens the store itself.
    let snapshot = if execute {
        None
    } else {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs();
        let path = std::env::temp_dir().join(format!("dss-consolidate-{stamp}.db"));
        std::fs::copy(db, &path)?;
        Some(path)
    };
    let conn = match &snapshot {
        Some(path) => dss_core::store::open_read_only(path)?,
        None => Connection::open(db)?,
    };
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    if tags_only {
        // The column is created on first use: the table predates the tag pass.
        conn.execute(
            "ALTER TABLE title_repairs ADD COLUMN retagged_at INTEGER",
            [],
        )
        .ok();
    }
    let mut rows = load(&conn, tags_only)?;
    if let Some(limit) = limit {
        rows.truncate(limit);
    }

    let mut report = String::new();
    let _ = writeln!(report, "# Consolidation des fichiers réparés\n");
    let _ = writeln!(
        report,
        "{} fichier(s) {}.\n",
        rows.len(),
        if execute {
            "retaggués et renommés"
        } else {
            "à retaguer et renommer"
        }
    );
    let _ = writeln!(
        report,
        "| Release | Piste | Ancien titre | Ancien chemin | Nouveau chemin |"
    );
    let _ = writeln!(report, "|---|---|---|---|---|");

    let writer = FileTagWriter;
    let mut done = 0;
    for row in &rows {
        let current = PathBuf::from(&row.path);
        let Some(folder) = current.parent() else {
            continue;
        };
        let target = if tags_only {
            current.clone()
        } else {
            let name = library_track_file_name(&row.new_title, &row.path);
            unique_file_name(folder, &name, |candidate| {
                candidate.exists() && candidate != current
            })
        };
        let _ = writeln!(
            report,
            "| {} | {} | {} | `{}` | `{}` |",
            row.release_id,
            row.position,
            row.old_title,
            row.path,
            target.display()
        );

        if !execute {
            continue;
        }
        let patch = patch_for_track(
            &row.artist,
            &row.album,
            &row.catalog(),
            &row.position,
            &row.new_title,
        );
        if retag && let Err(error) = writer.apply(&current, &patch) {
            say(&format!("tags {}: {error}", row.path));
            continue;
        }
        if target != current
            && let Err(error) = std::fs::rename(&current, &target)
        {
            say(&format!("rename {}: {error}", row.path));
            continue;
        }
        conn.execute(
            "UPDATE tracks SET filed_path = ?1 WHERE release_id = ?2 AND position = ?3 AND filed_path = ?4",
            rusqlite::params![target.to_string_lossy(), row.release_id, row.position, row.path],
        )?;
        if tags_only {
            conn.execute(
                "UPDATE title_repairs SET retagged_at = strftime('%s','now') WHERE id = ?1",
                [row.id],
            )?;
        } else {
            conn.execute(
                "UPDATE title_repairs SET new_path = ?1 WHERE id = ?2",
                rusqlite::params![target.to_string_lossy(), row.id],
            )?;
        }
        done += 1;
        if done % 25 == 0 {
            say(&format!("{done}/{}", rows.len()));
        }
    }

    std::fs::write(report_path, report)?;
    if !execute {
        say(&format!(
            "plan: {} ({} fichiers, rien n'a été touché)",
            report_path.display(),
            rows.len()
        ));
    }
    Ok(done)
}

impl Row {
    fn catalog(&self) -> Catalog {
        Catalog {
            artist: self.artist.clone(),
            title: self.album.clone(),
            year: self.year,
            genres: self.genres.clone(),
            styles: self.styles.clone(),
            label: self.label.clone(),
            catalog_number: self.catalog_number.clone(),
            format: None,
            cover_url: None,
            thumb_url: None,
        }
    }
}

fn load(conn: &Connection, tags_only: bool) -> Result<Vec<Row>, rusqlite::Error> {
    let query = if tags_only {
        "SELECT tr.id, tr.release_id, tr.position, tr.old_title, tr.new_title, tr.new_path,
                r.artist, r.title, r.year, r.genres, r.styles, r.label, r.catalog_number
         FROM title_repairs tr
         JOIN releases r ON r.id = tr.release_id
         WHERE tr.new_path IS NOT NULL AND tr.retagged_at IS NULL
         ORDER BY tr.release_id, tr.position"
    } else {
        "SELECT tr.id, tr.release_id, tr.position, tr.old_title, tr.new_title, t.filed_path,
                r.artist, r.title, r.year, r.genres, r.styles, r.label, r.catalog_number
         FROM title_repairs tr
         JOIN tracks t ON t.release_id = tr.release_id AND t.position = tr.position
         JOIN releases r ON r.id = tr.release_id
         WHERE tr.new_path IS NULL AND t.filed_path IS NOT NULL
         ORDER BY tr.release_id, t.ordinal"
    };
    let mut statement = conn.prepare(query)?;
    let rows = statement
        .query_map([], |row| {
            Ok(Row {
                id: row.get(0)?,
                release_id: row.get(1)?,
                position: row.get(2)?,
                old_title: row.get(3)?,
                new_title: row.get(4)?,
                path: row.get(5)?,
                artist: row.get(6)?,
                album: row.get(7)?,
                year: u16::try_from(row.get::<_, Option<i64>>(8)?.unwrap_or(0))
                    .ok()
                    .filter(|year| *year > 0),
                genres: serde_json::from_str(&row.get::<_, String>(9)?).unwrap_or_default(),
                styles: serde_json::from_str(&row.get::<_, String>(10)?).unwrap_or_default(),
                label: row.get(11)?,
                catalog_number: row.get(12)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}
