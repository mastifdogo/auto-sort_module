-- 0.41.0: an email's file whose document lost its file (a server moved without its data share, a
-- restore from an uploaded dump) is fetched again from the mailbox. file_missing_since says since
-- when the file has been missing (NULL: it is there, or was never checked); refetch_note says what
-- the last try found; refetch_tried_at when that was.
ALTER TABLE inbox_files ADD COLUMN file_missing_since timestamptz;
ALTER TABLE inbox_files ADD COLUMN refetch_tried_at timestamptz;
ALTER TABLE inbox_files ADD COLUMN refetch_note text NOT NULL DEFAULT '';
CREATE INDEX inbox_files_missing ON inbox_files (id) WHERE file_missing_since IS NOT NULL;
