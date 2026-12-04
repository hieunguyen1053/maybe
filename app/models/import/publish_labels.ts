import { sql } from '../application_record'

export type ImportTag = {id:string} | {name:string}

export function stageImportLabels(db:D1Database,entryId:string,categoryName:string|null,tags:ImportTag[]) {
  return sql(db,`INSERT INTO import_entry_labels(entry_id,category_name,tags) VALUES (?,?,?)
    ON CONFLICT(entry_id) DO UPDATE SET category_name=excluded.category_name,tags=excluded.tags`,
  entryId,categoryName,JSON.stringify(tags))
}

export function publishImportLabels(db:D1Database,importId:string,familyId:string,exactNames:boolean) {
  const collation = exactNames?'BINARY':'NOCASE'
  const labelId = (kind:'category'|'tag') =>
    `CASE WHEN ? THEN lower(hex(randomblob(16))) ELSE ?||':${kind}:'||lower(hex(lower(candidate.label_name))) END`
  const staged = `FROM import_entry_labels s JOIN entries e ON e.id=s.entry_id`
  const names = `SELECT json_extract(tag.value,'$.name') AS label_name ${staged} CROSS JOIN json_each(s.tags) tag
    WHERE e.import_id=? AND json_extract(tag.value,'$.name') IS NOT NULL GROUP BY label_name COLLATE ${collation}`
  const timestamp = new Date().toISOString()
  return [
    sql(db,`INSERT INTO categories(id,name,classification,color,icon,family_id,created_at,updated_at)
      SELECT ${labelId('category')},candidate.label_name,'expense','#6172F3','shapes',?,?,?
      FROM (SELECT s.category_name AS label_name ${staged} WHERE e.import_id=? AND s.category_name IS NOT NULL
        GROUP BY label_name COLLATE ${collation}) candidate
      WHERE NOT EXISTS(SELECT 1 FROM categories c WHERE c.family_id=? AND c.name=candidate.label_name COLLATE ${collation})
      ON CONFLICT DO NOTHING`,Number(exactNames),importId,familyId,timestamp,timestamp,importId,familyId),
    sql(db,`INSERT INTO tags(id,name,color,family_id,created_at,updated_at)
      SELECT ${labelId('tag')},candidate.label_name,'#e99537',?,?,?
      FROM (${names}) candidate WHERE NOT EXISTS(SELECT 1 FROM tags t WHERE t.family_id=? AND t.name=candidate.label_name COLLATE ${collation})
      ON CONFLICT DO NOTHING`,Number(exactNames),importId,familyId,timestamp,timestamp,importId,familyId),
    sql(db,`UPDATE entries SET category_id=(SELECT c.id FROM import_entry_labels s JOIN categories c
      ON c.name=s.category_name COLLATE ${collation} AND c.family_id=?
      WHERE s.entry_id=entries.id ORDER BY c.id LIMIT 1)
      WHERE entries.import_id=? AND EXISTS(SELECT 1 FROM import_entry_labels s WHERE s.entry_id=entries.id AND s.category_name IS NOT NULL)`,
    familyId,importId),
    sql(db,`INSERT OR IGNORE INTO entry_tags(entry_id,tag_id)
      SELECT id,tag_id FROM (
        SELECT id,tag_id,MIN(tag_position) AS first_position FROM (
        SELECT e.id,tag.key AS tag_position,COALESCE(mapped.id,(
          SELECT t.id FROM tags t WHERE t.family_id=? AND t.name=json_extract(tag.value,'$.name') COLLATE ${collation} ORDER BY t.id LIMIT 1
        )) AS tag_id ${staged} CROSS JOIN json_each(s.tags) tag
        LEFT JOIN tags mapped ON mapped.id=json_extract(tag.value,'$.id') AND mapped.family_id=?
        WHERE e.import_id=?
        ) WHERE tag_id IS NOT NULL GROUP BY id,tag_id
      ) ORDER BY id,first_position`,familyId,familyId,importId),
    sql(db,'DELETE FROM import_entry_labels WHERE entry_id IN (SELECT id FROM entries WHERE import_id=?)',importId),
  ]
}
