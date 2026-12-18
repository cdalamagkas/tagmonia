ALTER TABLE candidate ADD COLUMN ignored INTEGER NOT NULL DEFAULT 0;
-- Keep overrides on the indexed files so a tag refresh cannot split a manual group.
ALTER TABLE library_file ADD COLUMN merge_key TEXT;
