WITH ranked_keys AS (
  SELECT id,ROW_NUMBER() OVER(PARTITION BY user_id ORDER BY created_at DESC,id DESC) AS rank
  FROM api_keys WHERE revoked_at IS NULL
)
UPDATE api_keys SET revoked_at=created_at
WHERE id IN (SELECT id FROM ranked_keys WHERE rank>1);

CREATE UNIQUE INDEX api_keys_single_active_user ON api_keys(user_id) WHERE revoked_at IS NULL;
