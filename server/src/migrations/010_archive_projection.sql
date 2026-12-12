-- 360° videos: mesh for the player, read from the archived file
ALTER TABLE archive_files ADD COLUMN projection bytea;
