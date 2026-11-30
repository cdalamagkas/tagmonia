-- The user's track mapping (ARCHITECTURE.md §8.3, D89): for one release of a candidate, every release
-- track with the file on it, or none. It replaces the automatic mapping in the Match tab and in proposals.
-- Kept across identify runs, which replace the candidate's matches but not the user's choice.
CREATE TABLE mapping_override (
  candidate_id INTEGER NOT NULL REFERENCES candidate(id) ON DELETE CASCADE,
  release_mbid TEXT    NOT NULL,
  pairs        TEXT    NOT NULL,  -- JSON [{trackId, fileId | null}]
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (candidate_id, release_mbid)
);
