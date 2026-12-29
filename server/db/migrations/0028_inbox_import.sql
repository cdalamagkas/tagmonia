-- Restore manual grouping when reversing a transfer between two releases.
CREATE TABLE inbox_import (
  batch_id INTEGER PRIMARY KEY REFERENCES write_batch(id) ON DELETE CASCADE,
  inbox_merge_key TEXT,
  library_merge_key TEXT
);
