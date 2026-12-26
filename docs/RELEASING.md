# Releasing Tagmonia

[GitHub Releases](https://github.com/cdalamagkas/tagmonia/releases) is the published changelog. Each release starts
with a short explanation for people using Tagmonia and ends with a technical summary linked to the code.

## 1. Confirm the scope

Use a `vMAJOR.MINOR.PATCH` Git tag. During initial development, follow the existing `0.x.y` series for incremental
features and fixes. Discuss compatibility changes before choosing the version. Docker image tags omit the `v`.

Start from a full checkout. Use GitHub's published releases to choose the previous version on the same release line.
Local tags can point to unpublished work. For a release from main, these commands show the latest published release,
the candidate commit and work that is still outside it.

```sh
git fetch origin --tags
gh release view --json tagName,publishedAt
git rev-parse origin/main
git branch -a --no-merged origin/main
gh pr list --base main --state open
```

Check potentially overlooked branches with `git cherry -v origin/main BRANCH` and review the corresponding PRs.
Squash merges can leave branches listed as unmerged. Ask about missing work before finalizing scope. Only describe
changes present in the candidate. Opening a feature PR alone does not start a release.

## 2. Collect the evidence

Run `scripts/release_notes.sh PREVIOUS_TAG TARGET_REF`. Use the exact candidate SHA for a new release. The target
defaults to `HEAD`. To try the workflow on a published release, run the following from the repository root.

```sh
scripts/release_notes.sh v0.1.3 v0.1.4
git diff --stat v0.1.3 v0.1.4
```

The script uses Bash and local Git history. It prints a comparison link, PR references, non-merge commit subjects
and migration file changes. It never writes a draft, creates a tag or publishes anything.

PR numbers come from GitHub merge subjects and squash subjects ending in `(#123)` on the first-parent history.
Cross-check [merged PRs](https://github.com/cdalamagkas/tagmonia/pulls?q=is%3Apr+is%3Amerged) for rebases or edited
subjects. For a specific commit, use `gh api repos/cdalamagkas/tagmonia/commits/SHA/pulls --jq '.[].html_url'`.
Review the actual diffs, including merge resolutions, tests, configuration and dependency updates. Check migration
SQL and startup behavior before giving upgrade advice.

## 3. Write the notes

Copy the [Markdown template](../.github/RELEASE_TEMPLATE.md) into a working document outside the checkout.
Replace placeholders, remove instructions and omit empty sections. Keep the final notes in GitHub Releases.

- **Overview.** Keep it under 30 seconds to read. Lead with the change that matters most and the task it affects.
  Put breaking changes immediately afterwards if readers must act before upgrading.
- **Features, improvements and fixes.** Describe the outcome in plain language. Use the actual UI labels, explain
  when a fix applies and avoid marketing claims. Give each change one home in these sections.
- **Upgrading.** State whether startup migrates the database. For migrations, identify the schema change, explain
  how to stop Tagmonia and back up the entire `/config` volume, and state what rollback requires. Check the image
  version and Compose commands against the [update instructions](../README.md#updating).
- **Under the hood.** Explain significant dependency, performance, architecture or infrastructure changes. Include
  version numbers where they help operators.
- **Changelog.** Group related commits into one technical entry per outcome. Link the PR and representative commits.
  Include direct commits too. Fold follow-up fixes into their parent change and omit merge noise. Reconcile every
  commit with the final diff, including reverts. End with a comparison between the previous and new tags.

For example, the same change in v0.1.4 can be described at two levels.

> **For users** — When you return from a release, the library restores your filters and scrolls back to the album
> you opened.

| Change | References |
| --- | --- |
| Restore the library history entry and anchor scrolling to the release row after the list loads | [#89](https://github.com/cdalamagkas/tagmonia/pull/89) · [fd13049](https://github.com/cdalamagkas/tagmonia/commit/fd13049aec8daf413df7001f891504f65986b745) |

## 4. Review and publish

1. Present the proposed version, candidate SHA and full notes for review. Wait for explicit release approval.
   If the candidate changes, regenerate the evidence and review the changes again.
2. Confirm [CI](../.github/workflows/ci.yml) passed for that SHA, including the AMD64 and ARM64 image checks.
   Check for existing local and remote tags and GitHub drafts. Never move a published tag.
3. Create an annotated tag at the approved SHA and push only that tag. **Pushing the tag publishes container
   images**, including `latest`, through the [release workflow](../.github/workflows/release.yml).
4. Verify the workflow succeeded, both architectures reported the intended version, and GHCR received the version
   and floating tags. If it fails, inspect the logs and keep the GitHub release unpublished while resolving it.
5. Publish the approved GitHub notes against the existing tag. Verify the release page, image reference and
   comparison link. Confirm that GitHub shows the expected latest stable release.
