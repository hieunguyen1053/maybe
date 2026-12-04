ALTER TABLE oauth_clients ADD COLUMN rails_id INTEGER;

WITH ordered AS (
  SELECT id,ROW_NUMBER() OVER (ORDER BY COALESCE(created_at,0),id) AS rails_id
  FROM oauth_clients
)
UPDATE oauth_clients SET rails_id=(SELECT ordered.rails_id FROM ordered WHERE ordered.id=oauth_clients.id);

CREATE UNIQUE INDEX oauth_clients_rails_id ON oauth_clients(rails_id);

CREATE TRIGGER oauth_clients_generate_rails_id AFTER INSERT ON oauth_clients
WHEN NEW.rails_id IS NULL
BEGIN
  UPDATE oauth_clients SET rails_id=(SELECT COALESCE(MAX(rails_id),0)+1 FROM oauth_clients WHERE id<>NEW.id)
  WHERE id=NEW.id;
END;
