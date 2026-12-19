use crate::config::expand_tilde;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    pub slug: String,
    pub title: Option<String>,
    pub area: String,
    pub status: CardStatus,
    pub repo_path: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CardStatus {
    Active,
    Parked,
    Archived,
    Other(String),
}

fn unquote(value: &str) -> &str {
    if value.len() >= 2
        && ((value.starts_with('"') && value.ends_with('"'))
            || (value.starts_with('\'') && value.ends_with('\'')))
    {
        return &value[1..value.len() - 1];
    }
    value
}

pub fn parse_card(text: &str) -> Result<Card, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line));
    let is_fence = |line: &str| line.trim_end() == "---";
    if !lines.next().is_some_and(is_fence) {
        return Err("no frontmatter".into());
    }
    let Some(frontmatter_len) = lines.clone().position(is_fence) else {
        return Err("unterminated frontmatter".into());
    };

    let mut slug = None;
    let mut title = None;
    let mut area = None;
    let mut status = None;
    let mut repo_path = None;
    for line in lines.take(frontmatter_len) {
        if line.starts_with([' ', '\t']) || line.trim_start().starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim();
        let field = match key {
            "slug" => &mut slug,
            "title" => &mut title,
            "area" => &mut area,
            "status" => &mut status,
            "repo_path" => &mut repo_path,
            _ => continue,
        };
        if field.is_some() {
            return Err(format!("duplicate key: {key}"));
        }
        let value = value.trim();
        if value.starts_with('[') {
            return Err(format!("list value for {key}"));
        }
        *field = Some(unquote(value));
    }

    let slug = slug
        .filter(|value| !value.is_empty())
        .ok_or("missing slug")?;
    let area = area
        .filter(|value| !value.is_empty())
        .ok_or("missing area")?;
    let repo_path = repo_path
        .filter(|value| !value.is_empty())
        .ok_or("missing repo_path")?;
    let status = status.unwrap_or_default().trim();
    let status = match status.to_lowercase().as_str() {
        "active" => CardStatus::Active,
        "parked" => CardStatus::Parked,
        "archived" => CardStatus::Archived,
        _ => CardStatus::Other(status.to_owned()),
    };
    Ok(Card {
        slug: slug.to_owned(),
        title: title.filter(|value| !value.is_empty()).map(str::to_owned),
        area: area.to_owned(),
        status,
        repo_path: expand_tilde(repo_path),
    })
}

pub fn load_cards(dir: &Path) -> (Vec<Card>, Vec<String>) {
    if !dir.is_dir() {
        return (vec![], vec![format!("{}: not a directory", dir.display())]);
    }
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) => return (vec![], vec![format!("{}: {err}", dir.display())]),
    };
    let mut files = Vec::new();
    let mut warnings = Vec::new();
    for entry in entries {
        match entry {
            Ok(entry) => {
                let name = entry.file_name();
                let display_name = name.to_string_lossy();
                // Leading underscores mark templates and other non-card files.
                if display_name.ends_with(".md")
                    && !display_name.starts_with('.')
                    && !display_name.starts_with('_')
                {
                    files.push((name, entry.path()));
                }
            }
            // A failed directory entry does not include a file name.
            Err(err) => warnings.push(format!("{}: {err}", dir.display())),
        }
    }
    files.sort_by(|(left, _), (right, _)| left.cmp(right));

    let mut cards = Vec::new();
    let mut slugs = HashSet::new();
    for (name, path) in files {
        if !path.is_file() {
            continue;
        }
        let name = name.to_string_lossy();
        let card = fs::read_to_string(path)
            .map_err(|err| err.to_string())
            .and_then(|text| parse_card(&text));
        match card {
            Ok(card) if slugs.insert(card.slug.clone()) => cards.push(card),
            Ok(card) => warnings.push(format!("{name}: duplicate slug {}", card.slug)),
            Err(err) => warnings.push(format!("{name}: {err}")),
        }
    }
    (cards, warnings)
}

#[cfg(test)]
mod tests {
    use super::*;

    const REQUIRED_FIELDS: &str = "slug: alpha\narea: tools\nrepo_path: repo\n";

    fn parse_with_fields(extra: &str) -> Result<Card, String> {
        parse_card(&format!("---\n{REQUIRED_FIELDS}{extra}\n---"))
    }

    fn card_text(slug: &str, repo_path: &Path) -> String {
        format!(
            "---\nslug: {slug}\narea: tools\nrepo_path: '{}'\n---\n",
            repo_path.display()
        )
    }

    #[test]
    fn parses_bom_crlf_and_fences_with_trailing_whitespace() {
        let text = "\u{feff}--- \t\r\nslug: alpha\r\narea: tools\r\nrepo_path: repo\r\n---\t\r\nslug: ignored";
        assert_eq!(
            parse_card(text).unwrap(),
            Card {
                slug: "alpha".into(),
                title: None,
                area: "tools".into(),
                status: CardStatus::Other(String::new()),
                repo_path: PathBuf::from("repo"),
            }
        );
    }

    #[test]
    fn requires_an_opening_fence_on_line_one() {
        for text in [
            "",
            "\n---\nslug: alpha\n---",
            "Body\n---\nslug: alpha\n---",
            " ---\nslug: alpha\n---",
            "\u{feff}\u{feff}---\nslug: alpha\n---",
        ] {
            assert_eq!(parse_card(text).unwrap_err(), "no frontmatter");
        }
    }

    #[test]
    fn requires_an_unindented_closing_fence() {
        for text in ["---\nslug: alpha", "---\nslug: [alpha]\n ---"] {
            assert_eq!(parse_card(text).unwrap_err(), "unterminated frontmatter");
        }
    }

    #[test]
    fn ignores_comments_indentation_and_unread_keys() {
        let extra = "\n\t \n# title: ignored\n  # area: ignored\n area: ignored\n\tstatus: ignored\n  - repo_path: ignored\ncolonless\nTitle: ignored\ntags: [one]\ntags: [two]";
        let card = parse_with_fields(extra).unwrap();
        assert_eq!(card.area, "tools");
        assert_eq!(card.title, None);
        assert_eq!(card.status, CardStatus::Other(String::new()));
        assert_eq!(card.repo_path, PathBuf::from("repo"));
    }

    #[test]
    fn trims_fields_and_splits_on_the_first_colon() {
        let card = parse_with_fields("title  :  Alpha: tools # note  ").unwrap();
        assert_eq!(card.title.as_deref(), Some("Alpha: tools # note"));
    }

    #[test]
    fn removes_one_matching_quote_pair_without_processing_escapes() {
        for (value, expected) in [
            (r#""Alpha\nBeta""#, r"Alpha\nBeta"),
            (r#"' "[alpha]" '"#, r#" "[alpha]" "#),
            (r#""[alpha]""#, "[alpha]"),
            (r#""alpha'"#, r#""alpha'"#),
            ("'", "'"),
        ] {
            let card = parse_with_fields(&format!("title: {value}")).unwrap();
            assert_eq!(card.title.as_deref(), Some(expected));
        }
    }

    #[test]
    fn rejects_duplicate_keys_and_raw_lists_for_read_fields() {
        for key in ["slug", "title", "area", "status", "repo_path"] {
            let text = format!("---\n{key}: value\n{key} : [value]\n---");
            assert_eq!(
                parse_card(&text).unwrap_err(),
                format!("duplicate key: {key}")
            );
            let text = format!("---\n{key}:  [value]\n---");
            assert_eq!(
                parse_card(&text).unwrap_err(),
                format!("list value for {key}")
            );
        }

        // A plain duplicate in otherwise valid frontmatter, and an unclosed list.
        let valid = "slug: alpha\narea: tools\nrepo_path: repo\n";
        let text = format!("---\n{valid}title: First\ntitle: Second\n---");
        assert_eq!(parse_card(&text).unwrap_err(), "duplicate key: title");
        let text = format!("---\n{valid}title: [unfinished\n---");
        assert_eq!(parse_card(&text).unwrap_err(), "list value for title");
    }

    #[test]
    fn requires_nonempty_slug_area_and_repo_path() {
        for (key, remaining_fields) in [
            ("slug", "area: tools\nrepo_path: repo\n"),
            ("area", "slug: alpha\nrepo_path: repo\n"),
            ("repo_path", "slug: alpha\narea: tools\n"),
        ] {
            for extra in [
                String::new(),
                format!("{key}:   \n"),
                format!("{key}: ''\n"),
            ] {
                let text = format!("---\n{remaining_fields}{extra}---");
                assert_eq!(parse_card(&text).unwrap_err(), format!("missing {key}"));
            }
        }
    }

    #[test]
    fn treats_absent_and_empty_titles_as_none() {
        for extra in ["", "title: ", "title: \"\""] {
            assert_eq!(parse_with_fields(extra).unwrap().title, None);
        }
    }

    #[test]
    fn normalizes_known_statuses_and_preserves_other_statuses() {
        for (extra, expected) in [
            ("status: AcTiVe", CardStatus::Active),
            ("status: '  PARKED  '", CardStatus::Parked),
            ("status: archived", CardStatus::Archived),
            (
                "status: '  In Progress  '",
                CardStatus::Other("In Progress".into()),
            ),
            (
                "status: active # note",
                CardStatus::Other("active # note".into()),
            ),
            ("status: ''", CardStatus::Other(String::new())),
            ("", CardStatus::Other(String::new())),
        ] {
            assert_eq!(parse_with_fields(extra).unwrap().status, expected);
        }
    }

    #[test]
    fn expands_tilde_in_repo_path() {
        let text = "---\nslug: alpha\narea: tools\nrepo_path: '~/x'\n---";
        assert_eq!(
            parse_card(text).unwrap().repo_path,
            dirs::home_dir().unwrap().join("x")
        );
    }

    #[test]
    fn warns_when_card_directory_is_missing_or_a_file() {
        let directory = tempfile::tempdir().unwrap();
        let missing = directory.path().join("missing");
        let file = directory.path().join("file.md");
        fs::write(&file, "").unwrap();

        for path in [&missing, &file] {
            assert_eq!(
                load_cards(path),
                (vec![], vec![format!("{}: not a directory", path.display())])
            );
        }
    }

    #[test]
    fn empty_card_directory_has_no_cards_or_warnings() {
        let directory = tempfile::tempdir().unwrap();
        assert_eq!(load_cards(directory.path()), (vec![], vec![]));
    }

    #[test]
    fn skips_underscore_prefixed_files() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::write(root.join("_template.md"), card_text("template", root)).unwrap();
        fs::write(root.join("alpha.md"), card_text("alpha", root)).unwrap();

        let (cards, warnings) = load_cards(root);

        assert_eq!(
            cards
                .iter()
                .map(|card| card.slug.as_str())
                .collect::<Vec<_>>(),
            ["alpha"]
        );
        assert_eq!(warnings, Vec::<String>::new());
    }

    #[test]
    fn loads_cards_in_filename_order_and_warns_on_bad_files() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let alpha = root.join("alpha");
        let beta = root.join("beta");
        fs::write(root.join("50-alpha.md"), card_text("alpha", &alpha)).unwrap();
        fs::write(
            root.join("40-duplicate.md"),
            card_text("beta", &root.join("duplicate")),
        )
        .unwrap();
        fs::write(root.join("30-invalid.md"), [0xff]).unwrap();
        fs::write(root.join("20-beta.md"), card_text("beta", &beta)).unwrap();
        fs::write(root.join("10-malformed.md"), "---\nslug: alpha\n---").unwrap();
        fs::write(root.join(".hidden.md"), "ignored").unwrap();
        fs::write(root.join("uppercase.MD"), "ignored").unwrap();
        let nested = root.join("x.md");
        fs::create_dir(&nested).unwrap();
        fs::write(nested.join("nested.md"), "ignored").unwrap();

        let (cards, warnings) = load_cards(root);
        assert_eq!(
            cards
                .iter()
                .map(|card| card.slug.as_str())
                .collect::<Vec<_>>(),
            ["beta", "alpha"]
        );
        assert_eq!(cards[0].repo_path, beta);
        assert_eq!(cards[1].repo_path, alpha);
        assert_eq!(
            warnings,
            [
                "10-malformed.md: missing area",
                "30-invalid.md: stream did not contain valid UTF-8",
                "40-duplicate.md: duplicate slug beta",
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn follows_symlinks_to_regular_card_files() {
        use std::os::unix::fs::symlink;

        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let file = root.join("card.txt");
        fs::write(&file, card_text("alpha", &root.join("alpha"))).unwrap();
        symlink(file, root.join("alpha.md")).unwrap();
        symlink(root, root.join("directory.md")).unwrap();

        let (cards, warnings) = load_cards(root);
        assert!(warnings.is_empty());
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].slug, "alpha");
    }
}
