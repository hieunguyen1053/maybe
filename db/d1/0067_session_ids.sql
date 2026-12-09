ALTER TABLE sessions ADD COLUMN id TEXT;

UPDATE sessions SET id = lower(
  hex(randomblob(4)) || '-' ||
  hex(randomblob(2)) || '-4' ||
  substr(hex(randomblob(2)), 2) || '-' ||
  substr('89ab', 1 + (random() & 3), 1) ||
  substr(hex(randomblob(2)), 2) || '-' ||
  hex(randomblob(6))
) WHERE id IS NULL;

CREATE UNIQUE INDEX sessions_id ON sessions(id);

CREATE TRIGGER sessions_generate_id AFTER INSERT ON sessions
WHEN NEW.id IS NULL
BEGIN
  UPDATE sessions SET id = lower(
    hex(randomblob(4)) || '-' ||
    hex(randomblob(2)) || '-4' ||
    substr(hex(randomblob(2)), 2) || '-' ||
    substr('89ab', 1 + (random() & 3), 1) ||
    substr(hex(randomblob(2)), 2) || '-' ||
    hex(randomblob(6))
  ) WHERE digest = NEW.digest;
END;
