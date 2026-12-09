CREATE TABLE avatar_chunks (
  user_id TEXT NOT NULL REFERENCES avatars(user_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK(sequence >= 0),
  contents BLOB NOT NULL CHECK(length(contents) <= 1500000),
  PRIMARY KEY(user_id,sequence)
) STRICT;
