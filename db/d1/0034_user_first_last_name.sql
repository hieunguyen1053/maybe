ALTER TABLE users ADD COLUMN first_name TEXT;
ALTER TABLE users ADD COLUMN last_name TEXT;

UPDATE users
SET first_name = CASE
      WHEN instr(trim(name),' ') = 0 THEN trim(name)
      ELSE substr(trim(name),1,instr(trim(name),' ')-1)
    END,
    last_name = CASE
      WHEN instr(trim(name),' ') = 0 THEN NULL
      ELSE NULLIF(trim(substr(trim(name),instr(trim(name),' ')+1)),'')
    END
WHERE first_name IS NULL AND last_name IS NULL;
