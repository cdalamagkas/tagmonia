-- The Activity page (ARCHITECTURE.md §3.1, D91): when a running job last showed a sign of life (claimed, or
-- reported progress), so a job that has gone quiet for long can be flagged as possibly stuck.
ALTER TABLE job ADD COLUMN progress_at INTEGER;
-- The page lists jobs newest first, filtered by state; pruning looks for old finished ones.
CREATE INDEX job_state_id ON job(state, id);
