use crate::config::{expand_tilde, Config};
use crate::para::{Card, CardStatus};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub path: PathBuf,
    pub display: String,
    #[allow(dead_code)] // read once the picker groups by area
    pub card: Option<Card>,
}

pub fn basename(p: &Path) -> String {
    p.file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| p.display().to_string())
}

pub fn collapse_home(p: &Path) -> String {
    if let Some(home) = dirs::home_dir() {
        if let Ok(rest) = p.strip_prefix(&home) {
            if rest.as_os_str().is_empty() {
                return "~".to_string();
            }
            return format!("~/{}", rest.display());
        }
    }
    p.display().to_string()
}

fn cancelled(cancellation: &AtomicBool) -> bool {
    cancellation.load(Ordering::Relaxed)
}

fn git_repos_under_with_checkpoint<F>(
    root: &Path,
    cancellation: &AtomicBool,
    checkpoint: &mut F,
) -> Option<Vec<PathBuf>>
where
    F: FnMut(),
{
    if cancelled(cancellation) {
        return None;
    }
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(root) else {
        return Some(out);
    };
    for entry in entries {
        checkpoint();
        if cancelled(cancellation) {
            return None;
        }
        let Ok(entry) = entry else { continue };
        let p = entry.path();
        if is_project_root_with_cancellation(&p, cancellation)? {
            out.push(p);
        }
    }
    out.sort();
    Some(out)
}

/// A real git repo root worth suggesting: an existing dir whose basename is not
/// hidden and whose `.git` is a directory. Excludes hidden dirs (`.claude`,
/// `.git`), and linked worktrees / submodules (their `.git` is a *file*).
fn is_project_root_with_cancellation(p: &Path, cancellation: &AtomicBool) -> Option<bool> {
    if cancelled(cancellation) {
        return None;
    }
    if !p.is_dir() || basename(p).starts_with('.') {
        return Some(false);
    }
    if cancelled(cancellation) {
        return None;
    }
    Some(p.join(".git").is_dir())
}

#[allow(dead_code)]
pub fn is_project_root(p: &Path) -> bool {
    let cancellation = AtomicBool::new(false);
    is_project_root_with_cancellation(p, &cancellation).unwrap_or(false)
}

fn finalize(
    raw: Vec<PathBuf>,
    cards: &[Card],
    cancellation: &AtomicBool,
) -> Option<Vec<Candidate>> {
    let mut cards_by_path = BTreeMap::new();
    for card in cards {
        if cancelled(cancellation) {
            return None;
        }
        if let Ok(canon) = std::fs::canonicalize(&card.repo_path) {
            cards_by_path.entry(canon).or_insert(card);
        }
    }

    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for p in raw {
        if cancelled(cancellation) {
            return None;
        }
        let Ok(canon) = std::fs::canonicalize(&p) else {
            continue;
        };
        if cancelled(cancellation) {
            return None;
        }
        if !canon.is_dir() {
            continue;
        }
        if seen.insert(canon.clone()) {
            out.push(Candidate {
                // Display strings reach Ratatui raw, so strip terminal control
                // characters from directory names (a hostile checkout or
                // zoxide entry must not be able to inject escape sequences).
                // The path itself is preserved untouched for identity.
                display: crate::herdr::sanitize_text(&collapse_home(&canon)),
                card: cards_by_path.get(&canon).copied().cloned(),
                path: canon,
            });
        }
    }
    Some(out)
}

fn gather_with_checkpoint<F>(
    cfg: &Config,
    zoxide_lines: &[String],
    recent_paths: &[PathBuf],
    cancellation: &AtomicBool,
    checkpoint: &mut F,
) -> Option<Vec<Candidate>>
where
    F: FnMut(),
{
    let mut raw: Vec<PathBuf> = Vec::new();
    // Herdr-opened project history is independent of current workspace bindings
    // and remains eligible even when a project is not a git repository.
    for path in recent_paths {
        checkpoint();
        if cancelled(cancellation) {
            return None;
        }
        raw.push(path.clone());
    }
    // Explicit paths bypass the repo-root filter — user opted in by naming them.
    for p in &cfg.paths {
        checkpoint();
        if cancelled(cancellation) {
            return None;
        }
        raw.push(expand_tilde(p));
    }
    let kept_cards: Vec<_> = if let Some(dir) = cfg.para_cards_path() {
        // Skip reading the cards directory when the refresh is already stale.
        checkpoint();
        if cancelled(cancellation) {
            return None;
        }
        // Card loading warnings are currently discarded.
        let (cards, _) = crate::para::load_cards(&dir);
        checkpoint();
        if cancelled(cancellation) {
            return None;
        }
        cards
            .into_iter()
            .filter(|card| card.status != CardStatus::Archived)
            .collect()
    } else {
        Vec::new()
    };
    for card in &kept_cards {
        checkpoint();
        if cancelled(cancellation) {
            return None;
        }
        raw.push(card.repo_path.clone());
    }
    // roots + zoxide are noisy: keep only git repo roots.
    for r in &cfg.roots {
        checkpoint();
        if cancelled(cancellation) {
            return None;
        }
        raw.extend(git_repos_under_with_checkpoint(
            &expand_tilde(r),
            cancellation,
            checkpoint,
        )?);
    }
    if cfg.use_zoxide {
        for l in zoxide_lines {
            checkpoint();
            if cancelled(cancellation) {
                return None;
            }
            let p = PathBuf::from(l);
            if is_project_root_with_cancellation(&p, cancellation)? {
                raw.push(p);
            }
        }
    }
    finalize(raw, &kept_cards, cancellation)
}

/// Returns `None` when cancellation interrupts discovery, so callers do not
/// mistake a partial traversal for a complete project snapshot.
#[cfg(test)]
fn gather(
    cfg: &Config,
    zoxide_lines: &[String],
    cancellation: &AtomicBool,
) -> Option<Vec<Candidate>> {
    gather_with_recent(cfg, zoxide_lines, &[], cancellation)
}

pub fn gather_with_recent(
    cfg: &Config,
    zoxide_lines: &[String],
    recent_paths: &[PathBuf],
    cancellation: &AtomicBool,
) -> Option<Vec<Candidate>> {
    gather_with_checkpoint(cfg, zoxide_lines, recent_paths, cancellation, &mut || {})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::AtomicBool;
    use std::sync::{mpsc, Arc};
    use std::thread;
    use std::time::Duration;

    fn write_card(file: &Path, slug: &str, status: &str, repo_path: &Path) {
        assert!(repo_path.is_absolute());
        fs::write(
            file,
            format!(
                "---\nslug: {slug}\narea: tools\nstatus: {status}\nrepo_path: '{}'\n---\n",
                repo_path.display()
            ),
        )
        .unwrap();
    }

    fn card_config(dir: &Path) -> Config {
        Config {
            para_cards_dir: Some(dir.display().to_string()),
            use_zoxide: false,
            ..Config::default()
        }
    }

    #[test]
    fn gather_without_cards_preserves_existing_candidates() {
        let tmp = tempfile::tempdir().unwrap();
        let recent = tmp.path().join("alpha");
        let explicit = tmp.path().join("beta");
        let root = tmp.path().join("projects");
        let repo = root.join("gamma");
        let zoxide = tmp.path().join("delta");
        let plain = root.join("epsilon");
        for dir in [
            &recent,
            &explicit,
            &repo.join(".git"),
            &zoxide.join(".git"),
            &plain,
        ] {
            fs::create_dir_all(dir).unwrap();
        }
        write_card(&tmp.path().join("a.md"), "epsilon", "active", &plain);
        let cfg = Config {
            paths: vec![explicit.display().to_string()],
            roots: vec![root.display().to_string()],
            ..Config::default()
        };

        let got = gather_with_recent(
            &cfg,
            &[zoxide.display().to_string(), repo.display().to_string()],
            std::slice::from_ref(&recent),
            &AtomicBool::new(false),
        )
        .unwrap();

        let expected = [recent, explicit, repo, zoxide].map(|dir| {
            let path = fs::canonicalize(dir).unwrap();
            Candidate {
                display: crate::herdr::sanitize_text(&collapse_home(&path)),
                path,
                card: None,
            }
        });
        assert_eq!(got, expected);
    }

    #[test]
    fn gather_includes_plain_card_directories_between_paths_and_roots() {
        let tmp = tempfile::tempdir().unwrap();
        let recent = tmp.path().join("delta");
        fs::create_dir(&recent).unwrap();
        let explicit = tmp.path().join("alpha");
        let plain = tmp.path().join("beta");
        let root = tmp.path().join("projects");
        let repo = root.join("gamma");
        fs::create_dir(&explicit).unwrap();
        fs::create_dir(&plain).unwrap();
        fs::create_dir_all(repo.join(".git")).unwrap();
        write_card(&tmp.path().join("a.md"), "beta", "active", &plain);
        let cfg = Config {
            paths: vec![explicit.display().to_string()],
            roots: vec![root.display().to_string()],
            ..card_config(tmp.path())
        };

        let got = gather_with_recent(
            &cfg,
            &[],
            std::slice::from_ref(&recent),
            &AtomicBool::new(false),
        )
        .unwrap();

        let paths: Vec<_> = got.iter().map(|candidate| candidate.path.clone()).collect();
        assert_eq!(
            paths,
            [recent, explicit, plain, repo].map(|dir| fs::canonicalize(dir).unwrap())
        );
        assert_eq!(got[2].card.as_ref().unwrap().slug, "beta");
    }

    #[test]
    fn gather_excludes_archived_cards_and_keeps_other_statuses() {
        let tmp = tempfile::tempdir().unwrap();
        let archived = tmp.path().join("alpha");
        let parked = tmp.path().join("beta");
        let unknown = tmp.path().join("gamma");
        let empty = tmp.path().join("delta");
        for dir in [&archived, &parked, &unknown, &empty] {
            fs::create_dir(dir).unwrap();
        }
        for (file, slug, status, dir) in [
            ("a.md", "alpha", "archived", &archived),
            ("b.md", "epsilon", "archived", &parked),
            ("c.md", "beta", "parked", &parked),
            ("d.md", "gamma", "someday", &unknown),
            ("e.md", "delta", "", &empty),
        ] {
            write_card(&tmp.path().join(file), slug, status, dir);
        }
        let mut cfg = card_config(tmp.path());
        let cancellation = AtomicBool::new(false);

        let got = gather(&cfg, &[], &cancellation).unwrap();

        let paths: Vec<_> = got.iter().map(|candidate| candidate.path.clone()).collect();
        assert_eq!(
            paths,
            [parked, unknown, empty].map(|dir| fs::canonicalize(dir).unwrap())
        );
        assert_eq!(got[0].card.as_ref().unwrap().slug, "beta");
        assert_eq!(got[0].card.as_ref().unwrap().status, CardStatus::Parked);
        assert_eq!(
            got[1].card.as_ref().unwrap().status,
            CardStatus::Other("someday".into())
        );
        assert_eq!(
            got[2].card.as_ref().unwrap().status,
            CardStatus::Other(String::new())
        );

        cfg.paths.push(archived.display().to_string());
        let with_explicit = gather(&cfg, &[], &cancellation).unwrap();
        assert_eq!(with_explicit[0].path, fs::canonicalize(archived).unwrap());
        assert_eq!(with_explicit[0].card, None);
        assert_eq!(with_explicit[1..], got);
    }

    #[test]
    fn gather_drops_card_paths_that_are_missing_or_files() {
        let tmp = tempfile::tempdir().unwrap();
        let missing = tmp.path().join("alpha");
        let file = tmp.path().join("beta");
        let dir = tmp.path().join("gamma");
        fs::write(&file, "").unwrap();
        fs::create_dir(&dir).unwrap();
        write_card(&tmp.path().join("a.md"), "alpha", "active", &missing);
        write_card(&tmp.path().join("b.md"), "beta", "active", &file);
        write_card(&tmp.path().join("c.md"), "gamma", "active", &dir);

        let got = gather(&card_config(tmp.path()), &[], &AtomicBool::new(false)).unwrap();

        assert_eq!(got.len(), 1);
        assert_eq!(got[0].path, fs::canonicalize(dir).unwrap());
        assert_eq!(got[0].card.as_ref().unwrap().slug, "gamma");
    }

    #[test]
    fn gather_attaches_card_to_an_explicit_path() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("alpha");
        fs::create_dir(&dir).unwrap();
        write_card(&tmp.path().join("a.md"), "alpha", "active", &dir);
        let cfg = Config {
            paths: vec![dir.display().to_string()],
            ..card_config(tmp.path())
        };

        let got = gather(&cfg, &[], &AtomicBool::new(false)).unwrap();

        assert_eq!(got.len(), 1);
        assert_eq!(got[0].path, fs::canonicalize(dir).unwrap());
        assert_eq!(got[0].card.as_ref().unwrap().slug, "alpha");
    }

    #[test]
    fn gather_attaches_card_to_a_recent_path() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("alpha");
        fs::create_dir(&dir).unwrap();
        write_card(&tmp.path().join("a.md"), "alpha", "active", &dir);

        let got = gather_with_recent(
            &card_config(tmp.path()),
            &[],
            std::slice::from_ref(&dir),
            &AtomicBool::new(false),
        )
        .unwrap();

        assert_eq!(got.len(), 1);
        assert_eq!(got[0].path, fs::canonicalize(dir).unwrap());
        assert_eq!(got[0].card.as_ref().unwrap().slug, "alpha");
    }

    #[test]
    fn gather_prefers_the_first_card_by_filename_for_a_shared_path() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("beta");
        fs::create_dir(&dir).unwrap();
        write_card(&tmp.path().join("b.md"), "alpha", "active", &dir);
        write_card(&tmp.path().join("a.md"), "zeta", "active", &dir);

        let got = gather(&card_config(tmp.path()), &[], &AtomicBool::new(false)).unwrap();

        assert_eq!(got.len(), 1);
        assert_eq!(got[0].path, fs::canonicalize(dir).unwrap());
        assert_eq!(got[0].card.as_ref().unwrap().slug, "zeta");
    }

    #[cfg(unix)]
    #[test]
    fn gather_matches_a_symlinked_card_path_without_rewriting_it() {
        let tmp = tempfile::tempdir().unwrap();
        let real = tmp.path().join("alpha");
        let link = tmp.path().join("beta");
        fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        fs::write(
            tmp.path().join("a.md"),
            format!(
                "---\nslug: alpha\ntitle: Alpha\narea: tools\nrepo_path: '{}'\n---\n",
                link.display()
            ),
        )
        .unwrap();
        write_card(&tmp.path().join("b.md"), "gamma", "active", &real);
        let cfg = Config {
            paths: vec![real.display().to_string()],
            ..card_config(tmp.path())
        };

        let got = gather(&cfg, &[], &AtomicBool::new(false)).unwrap();

        assert_eq!(got.len(), 1);
        assert_eq!(got[0].path, fs::canonicalize(&real).unwrap());
        assert_eq!(
            got[0].card,
            Some(Card {
                slug: "alpha".into(),
                title: Some("Alpha".into()),
                area: "tools".into(),
                status: CardStatus::Other(String::new()),
                repo_path: link,
            })
        );
    }

    #[test]
    fn gather_returns_none_when_cancelled_with_only_cards() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("alpha");
        fs::create_dir(&dir).unwrap();
        write_card(&tmp.path().join("a.md"), "alpha", "active", &dir);

        assert_eq!(
            gather(&card_config(tmp.path()), &[], &AtomicBool::new(true)),
            None
        );
    }

    fn gather_counting_checkpoints(
        cfg: &Config,
        cancel_at: usize,
    ) -> (Option<Vec<Candidate>>, usize) {
        let cancellation = AtomicBool::new(false);
        let mut checkpoints = 0;
        let result = gather_with_checkpoint(cfg, &[], &[], &cancellation, &mut || {
            checkpoints += 1;
            if checkpoints == cancel_at {
                cancellation.store(true, Ordering::Relaxed);
            }
        });
        (result, checkpoints)
    }

    #[test]
    fn gather_stops_before_reading_cards_when_cancelled() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("alpha");
        fs::create_dir(&dir).unwrap();
        write_card(&tmp.path().join("a.md"), "alpha", "active", &dir);

        // Checkpoint 1 is before loading; 2 would be after loading.
        assert_eq!(
            gather_counting_checkpoints(&card_config(tmp.path()), 1),
            (None, 1)
        );
    }

    #[test]
    fn gather_stops_right_after_reading_cards_when_cancelled() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("alpha");
        fs::create_dir(&dir).unwrap();
        // Only archived cards, so no per-card checkpoint can catch it.
        write_card(&tmp.path().join("a.md"), "alpha", "archived", &dir);

        assert_eq!(
            gather_counting_checkpoints(&card_config(tmp.path()), 2),
            (None, 2)
        );
    }

    #[test]
    fn gather_stops_between_card_paths_when_cancelled() {
        let tmp = tempfile::tempdir().unwrap();
        for name in ["alpha", "beta"] {
            let dir = tmp.path().join(name);
            fs::create_dir(&dir).unwrap();
            write_card(&tmp.path().join(format!("{name}.md")), name, "active", &dir);
        }

        // 1 before loading, 2 after loading, 3 at the first card path.
        assert_eq!(
            gather_counting_checkpoints(&card_config(tmp.path()), 3),
            (None, 3)
        );
    }

    #[test]
    fn finalize_stops_while_indexing_cards_when_cancelled() {
        let tmp = tempfile::tempdir().unwrap();
        let card = Card {
            slug: "alpha".into(),
            title: None,
            area: "tools".into(),
            status: CardStatus::Active,
            repo_path: tmp.path().to_path_buf(),
        };

        assert_eq!(finalize(Vec::new(), &[card], &AtomicBool::new(true)), None);
    }

    #[test]
    fn git_repos_under_finds_only_repos() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("proj");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(tmp.path().join("plain")).unwrap();
        let cancellation = AtomicBool::new(false);
        assert_eq!(
            git_repos_under_with_checkpoint(tmp.path(), &cancellation, &mut || {}),
            Some(vec![repo])
        );
    }

    #[test]
    fn gather_dedups_and_drops_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a");
        fs::create_dir_all(&a).unwrap();
        let cfg = Config {
            paths: vec![
                a.to_string_lossy().to_string(),
                a.to_string_lossy().to_string(),
            ],
            roots: vec![],
            use_zoxide: true,
            para_cards_dir: None,
        };
        let z = vec![
            a.to_string_lossy().to_string(),
            tmp.path().join("ghost").to_string_lossy().to_string(),
        ];
        let cancellation = AtomicBool::new(false);
        let got = gather(&cfg, &z, &cancellation).unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].path, fs::canonicalize(&a).unwrap());
    }

    #[test]
    fn gather_includes_previously_opened_non_repo_directories() {
        let tmp = tempfile::tempdir().unwrap();
        let first = tmp.path().join("first-opened");
        let most_recent = tmp.path().join("most-recent");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&most_recent).unwrap();
        let cancellation = AtomicBool::new(false);

        let got = gather_with_recent(
            &Config {
                paths: Vec::new(),
                roots: Vec::new(),
                use_zoxide: false,
                para_cards_dir: None,
            },
            &[],
            &[most_recent.clone(), first.clone()],
            &cancellation,
        )
        .unwrap();

        assert_eq!(got.len(), 2);
        assert_eq!(got[0].path, fs::canonicalize(most_recent).unwrap());
        assert_eq!(got[1].path, fs::canonicalize(first).unwrap());
    }

    #[test]
    fn gather_stops_promptly_when_cancelled_mid_root_traversal() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("projects");
        fs::create_dir_all(root.join("repo/.git")).unwrap();
        fs::create_dir_all(root.join("plain")).unwrap();
        let cfg = Config {
            paths: vec![],
            roots: vec![root.to_string_lossy().to_string()],
            use_zoxide: false,
            para_cards_dir: None,
        };
        let cancellation = Arc::new(AtomicBool::new(false));
        let worker_cancellation = cancellation.clone();
        let (at_entry, entry_reached) = mpsc::sync_channel(1);
        let (resume, resume_worker) = mpsc::sync_channel(1);
        let (result_sender, result_receiver) = mpsc::sync_channel(1);

        let worker = thread::spawn(move || {
            let mut checkpoints = 0;
            let result = gather_with_checkpoint(&cfg, &[], &[], &worker_cancellation, &mut || {
                checkpoints += 1;
                // The first checkpoint is before the root traversal; the
                // second is after read_dir yielded its first filesystem entry.
                if checkpoints == 2 {
                    at_entry.send(()).unwrap();
                    resume_worker.recv().unwrap();
                }
            });
            result_sender.send(result).unwrap();
        });

        entry_reached.recv_timeout(Duration::from_secs(1)).unwrap();
        cancellation.store(true, Ordering::Relaxed);
        resume.send(()).unwrap();
        assert_eq!(
            result_receiver
                .recv_timeout(Duration::from_secs(1))
                .unwrap(),
            None
        );
        worker.join().unwrap();
    }

    #[test]
    fn is_project_root_rules() {
        let tmp = tempfile::tempdir().unwrap();
        // real repo root: .git is a dir
        let repo = tmp.path().join("proj");
        fs::create_dir_all(repo.join(".git")).unwrap();
        assert!(is_project_root(&repo));
        // hidden basename dropped
        let hidden = tmp.path().join(".claude");
        fs::create_dir_all(hidden.join(".git")).unwrap();
        assert!(!is_project_root(&hidden));
        // linked worktree: .git is a file, not a dir
        let wt = tmp.path().join("wt");
        fs::create_dir_all(&wt).unwrap();
        fs::write(wt.join(".git"), "gitdir: /somewhere\n").unwrap();
        assert!(!is_project_root(&wt));
        // plain dir with no .git
        let plain = tmp.path().join("plain");
        fs::create_dir_all(&plain).unwrap();
        assert!(!is_project_root(&plain));
    }

    #[test]
    fn basename_and_collapse() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(basename(Path::new("/x/y/proj")), "proj");
        assert_eq!(collapse_home(&home.join("dev")), "~/dev");
    }

    #[test]
    fn gather_sanitizes_display_but_keeps_the_real_path() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("api\u{1b}[2J");
        fs::create_dir_all(&dir).unwrap();
        let cfg = Config {
            paths: vec![dir.to_string_lossy().to_string()],
            roots: vec![],
            use_zoxide: false,
            para_cards_dir: None,
        };
        let cancellation = AtomicBool::new(false);
        let got = gather(&cfg, &[], &cancellation).unwrap();

        assert_eq!(got.len(), 1);
        assert!(
            !got[0].display.contains('\u{1b}'),
            "display escaped: {:?}",
            got[0].display
        );
        assert_eq!(got[0].path, fs::canonicalize(&dir).unwrap());
    }
}
