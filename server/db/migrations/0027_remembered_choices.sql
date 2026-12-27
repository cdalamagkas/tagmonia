-- Conflict decisions outlive individual proposals, but never their release or file.
CREATE TABLE remembered_choice (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id  INTEGER NOT NULL REFERENCES candidate(id) ON DELETE CASCADE,
  file_id       INTEGER NOT NULL REFERENCES library_file(id) ON DELETE CASCADE,
  edition       TEXT    NOT NULL,
  field         TEXT    NOT NULL,
  evidence      TEXT    NOT NULL,
  decision      TEXT    NOT NULL CHECK (decision IN ('accepted', 'edited', 'kept_current')),
  value         TEXT    NOT NULL,
  source        TEXT,
  UNIQUE (candidate_id, file_id, edition, field)
);
ALTER TABLE field_proposal ADD COLUMN remembered_choice_id INTEGER REFERENCES remembered_choice(id) ON DELETE SET NULL;
CREATE INDEX field_proposal_remembered_choice ON field_proposal(remembered_choice_id);
