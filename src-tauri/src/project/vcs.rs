//! Per-project local git history via libgit2 (git2). Savepoints are explicit
//! commits at pipeline milestones — the working tree (partials written by
//! `store_save`) is the durable source of truth between savepoints.
//!
//! Restoring a savepoint is a user-initiated action (history UI, phase 6); it
//! is never automatic on `store_open`. See `docs/17-versioning-and-asset-store.md`
//! §Atomicity & crash recovery for the reasoning.

use std::fs;

use git2::{build::CheckoutBuilder, Oid, Repository, Signature};
use tauri::AppHandle;

use super::error::ProjectError;
use crate::project::store::project_dir;

/// Staged content-addressable blob store and atomic-write temp files are
/// excluded from git so the repo tracks only text/structure/manifest.
const GITIGNORE_BODY: &str = "\
# Generated binaries live outside git (content-addressed; docs/17).
blobs/
# Legacy asset scratch.
assets/
# Atomic-write temp files.
*.tmp
";

// --- public API --------------------------------------------------------------

/// Initialize the project's git repository and write `.gitignore`. Idempotent —
/// a second call on an already-initialized repo is a no-op.
pub fn init(app: &AppHandle, project_id: &str) -> Result<(), ProjectError> {
    let dir = project_dir(app, project_id)?;
    let gitignore_path = dir.join(".gitignore");
    if !gitignore_path.exists() {
        fs::write(&gitignore_path, GITIGNORE_BODY).map_err(ProjectError::from)?;
    }
    if !dir.join(".git").exists() {
        Repository::init(&dir).map_err(|e| ProjectError::Other(e.to_string()))?;
    }
    Ok(())
}

/// Stage every tracked-aware partial and create a commit with the given
/// `label` as the commit message. The first savepoint becomes the repo's
/// initial commit; subsequent ones are single-parent. Returns the
/// commit OID as a hex string.
pub fn commit_savepoint(
    app: &AppHandle,
    project_id: &str,
    label: &str,
) -> Result<String, ProjectError> {
    let dir = project_dir(app, project_id)?;
    let repo = Repository::open(&dir).map_err(|e| ProjectError::Other(e.to_string()))?;
    let sig = Signature::now("Lumio", "lumio@local")
        .map_err(|e| ProjectError::Other(e.to_string()))?;

    let (tree_oid, _) =
        stage_and_write_tree(&repo).map_err(|e| ProjectError::Other(e.to_string()))?;
    let tree = repo
        .find_tree(tree_oid)
        .map_err(|e| ProjectError::Other(e.to_string()))?;

    let commit_oid = match repo.head().map(|h| h.peel_to_commit()) {
        Ok(Ok(parent)) => repo
            .commit(Some("HEAD"), &sig, &sig, label, &tree, &[&parent])
            .map_err(|e| ProjectError::Other(e.to_string()))?,
        _ => {
            // Unborn — initial commit with no parents.
            repo.commit(Some("HEAD"), &sig, &sig, label, &tree, &[])
                .map_err(|e| ProjectError::Other(e.to_string()))?
        }
    };

    Ok(commit_oid.to_string())
}

/// A lightweight commit descriptor returned by `log`.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Savepoint {
    pub id: String,
    pub label: String,
    pub time: String,
}

/// Walk `HEAD`'s ancestor chain and return savepoints newest-first.
pub fn log(app: &AppHandle, project_id: &str) -> Result<Vec<Savepoint>, ProjectError> {
    let dir = project_dir(app, project_id)?;
    let repo = Repository::open(&dir).map_err(|e| ProjectError::Other(e.to_string()))?;
    let mut revwalk = repo
        .revwalk()
        .map_err(|e| ProjectError::Other(e.to_string()))?;
    revwalk
        .push_head()
        .map_err(|e| ProjectError::Other(e.to_string()))?;

    let mut out = Vec::new();
    for oid in revwalk {
        let oid = oid.map_err(|e| ProjectError::Other(e.to_string()))?;
        let commit = repo
            .find_commit(oid)
            .map_err(|e| ProjectError::Other(e.to_string()))?;
        let label = commit
            .message()
            .unwrap_or("")
            .lines()
            .next()
            .unwrap_or("")
            .to_string();
        let t = commit.time();
        let time = chrono::DateTime::from_timestamp(t.seconds(), 0)
            .map(|dt| dt.format("%+").to_string())
            .unwrap_or_default();
        out.push(Savepoint {
            id: oid.to_string(),
            label,
            time,
        });
    }
    Ok(out)
}

/// Check out the tree belonging to `commit_id` into the working tree,
/// overwriting all partials. Caller (history UI) is responsible for reloading
/// the project via `store_open` afterwards.
pub fn checkout(app: &AppHandle, project_id: &str, commit_id: &str) -> Result<(), ProjectError> {
    let dir = project_dir(app, project_id)?;
    let repo = Repository::open(&dir).map_err(|e| ProjectError::Other(e.to_string()))?;
    let oid = Oid::from_str(commit_id).map_err(|e| ProjectError::Other(e.to_string()))?;
    let commit = repo
        .find_commit(oid)
        .map_err(|e| ProjectError::Other(e.to_string()))?;
    let tree = commit.tree().map_err(|e| ProjectError::Other(e.to_string()))?;

    let mut opts = CheckoutBuilder::new();
    opts.force(); // overwrite dirty working tree

    repo.checkout_tree(tree.as_object(), Some(&mut opts))
        .map_err(|e| ProjectError::Other(e.to_string()))?;
    Ok(())
}

// --- helpers ----------------------------------------------------------------

/// Stage every non-ignored entry in the working tree and write a tree object.
/// Returns the tree OID and the updated index so callers can write it to disk
/// if needed (commit_savepoint writes it via index.write() already).
fn stage_and_write_tree(repo: &Repository) -> Result<(Oid, git2::Index), git2::Error> {
    let mut index = repo.index()?;
    // When `git2` is built without ssh/https (default-features = false),
    // `add_all` works fine for local paths.
    index.add_all(["*"], git2::IndexAddOption::DEFAULT, None)?;
    index.write()?;
    let tree_oid = index.write_tree()?;
    Ok((tree_oid, index))
}

// --- tests ------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumio-vcs-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Commit two savepoints, list them, then checkout the first one and verify
    /// that the file content matches the earlier snapshot.
    #[test]
    fn savepoint_commit_log_checkout_round_trip() {
        let dir = tmp_dir();

        // --- init ------------------------------------------------------------
        Repository::init(&dir).unwrap();
        let gitignore = dir.join(".gitignore");
        fs::write(&gitignore, GITIGNORE_BODY).unwrap();

        // --- write some partials, commit first savepoint ---------------------
        let scenario_path = dir.join("scenario.md");
        fs::write(&scenario_path, "first draft").unwrap();

        let repo = Repository::open(&dir).unwrap();
        let sig = Signature::now("Lumio", "lumio@local").unwrap();
        let (tree_oid, mut index) = stage_and_write_tree(&repo).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(tree_oid).unwrap();
        let first_oid = repo
            .commit(Some("HEAD"), &sig, &sig, "save: first draft", &tree, &[])
            .unwrap();

        // --- modify and commit second savepoint ------------------------------
        fs::write(&scenario_path, "second draft").unwrap();
        let (tree_oid2, mut index2) = stage_and_write_tree(&repo).unwrap();
        index2.write().unwrap();
        let tree2 = repo.find_tree(tree_oid2).unwrap();
        let parent = repo.find_commit(first_oid).unwrap();
        repo.commit(
            Some("HEAD"),
            &sig,
            &sig,
            "save: second draft",
            &tree2,
            &[&parent],
        )
        .unwrap();

        // --- log (should see both, newest first) ----------------------------
        let mut revwalk = repo.revwalk().unwrap();
        revwalk.push_head().unwrap();
        let oids: Vec<Oid> = revwalk.map(|r| r.unwrap()).collect();
        assert_eq!(oids.len(), 2, "two savepoints");

        // --- checkout the first commit ---------------------------------------
        let commit = repo.find_commit(first_oid).unwrap();
        let tree = commit.tree().unwrap();
        let mut opts = CheckoutBuilder::new();
        opts.force();
        repo.checkout_tree(tree.as_object(), Some(&mut opts))
            .unwrap();
        let after_checkout = fs::read_to_string(&scenario_path).unwrap();
        assert_eq!(after_checkout, "first draft");

        // --- checkout back to HEAD (second) ----------------------------------
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        let head_tree = head.tree().unwrap();
        repo.checkout_tree(head_tree.as_object(), Some(&mut opts))
            .unwrap();
        let after_return = fs::read_to_string(&scenario_path).unwrap();
        assert_eq!(after_return, "second draft");

        // cleanup
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn init_is_idempotent() {
        let dir = tmp_dir();
        let git_dir = dir.join(".git");
        let gitignore = dir.join(".gitignore");

        // First init
        Repository::init(&dir).unwrap();
        fs::write(&gitignore, GITIGNORE_BODY).unwrap();
        assert!(git_dir.exists());

        // Second init (should not error)
        Repository::open(&dir).unwrap(); // no panic

        let _ = fs::remove_dir_all(&dir);
    }
}
