-- Fingerprints submitted to AcoustID (D81): one row per file sent, with the MusicBrainz recording ID it was sent
-- with. fingerprint_sha256 identifies the audio sent, so the same fingerprint is not sent twice for a recording,
-- while a file whose audio changed can be sent again. AcoustID imports submissions in the background: status is
-- its answer ("pending", then "imported" with the AcoustID ID in acoustid_id), or "failed" when sending failed.
CREATE TABLE acoustid_submission (
  id                 INTEGER PRIMARY KEY,
  candidate_id       INTEGER NOT NULL REFERENCES candidate(id) ON DELETE CASCADE,
  file_id            INTEGER NOT NULL REFERENCES library_file(id) ON DELETE CASCADE,
  recording_mbid     TEXT    NOT NULL,
  fingerprint_sha256 TEXT    NOT NULL,
  submission_id      INTEGER,
  status             TEXT    NOT NULL,
  acoustid_id        TEXT,
  error              TEXT,
  submitted_at       INTEGER NOT NULL,
  checked_at         INTEGER
);
CREATE INDEX acoustid_submission_candidate ON acoustid_submission (candidate_id);
CREATE INDEX acoustid_submission_file ON acoustid_submission (file_id, recording_mbid, fingerprint_sha256);
