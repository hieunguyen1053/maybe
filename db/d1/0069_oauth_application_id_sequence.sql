DROP TRIGGER oauth_clients_generate_rails_id;

CREATE TABLE oauth_client_rails_id_sequence (
  id INTEGER PRIMARY KEY CHECK(id=1),
  next_id INTEGER NOT NULL
) STRICT;

INSERT INTO oauth_client_rails_id_sequence(id,next_id)
  SELECT 1,COALESCE(MAX(rails_id),0)+1 FROM oauth_clients;

CREATE TRIGGER oauth_clients_generate_rails_id AFTER INSERT ON oauth_clients
WHEN NEW.rails_id IS NULL
BEGIN
  UPDATE oauth_clients SET rails_id=(SELECT next_id FROM oauth_client_rails_id_sequence WHERE id=1)
    WHERE id=NEW.id;
  UPDATE oauth_client_rails_id_sequence SET next_id=next_id+1 WHERE id=1;
END;
