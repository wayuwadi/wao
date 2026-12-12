-- A user can explicitly bookmark a whole translation. Keep the existing unique binary key.
ALTER TABLE lookup_word MODIFY COLUMN term VARCHAR(4000) NOT NULL;
ALTER TABLE lookup_word MODIFY COLUMN meaning TEXT NOT NULL;
