ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS body_text TEXT NOT NULL DEFAULT '';

UPDATE tv_comments.comments
SET body_text = btrim(regexp_replace(
    replace(replace(replace(replace(regexp_replace(body, '<[^>]+>', ' ', 'g'), '&lt;', '<'), '&gt;', '>'), '&quot;', '"'), '&amp;', '&'),
    '\s+', ' ', 'g'
))
WHERE body <> '' AND body_text = '';
