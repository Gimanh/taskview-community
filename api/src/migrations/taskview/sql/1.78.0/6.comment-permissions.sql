-- Permission group 10 = comments (shown in the role editor and the API token picker)
INSERT INTO tv_auth.permissions_group (id, name)
VALUES (10, 'comments')
ON CONFLICT (id) DO NOTHING;

INSERT INTO tv_auth.permissions (name, description, permission_group, description_locales)
VALUES
    ('comment_can_view', 'Read task comments', 10,
     '{
        "en": "View comments. Read the comments of tasks.",
        "ru": "Просмотр комментариев. Читать комментарии к задачам.",
        "de": "Kommentare ansehen. Die Kommentare zu Aufgaben lesen.",
        "es": "Ver comentarios. Leer los comentarios de las tareas.",
        "pt-BR": "Ver comentários. Ler os comentários das tarefas."
     }'::jsonb),
    ('comment_can_add', 'Write task comments, edit and delete own comments', 10,
     '{
        "en": "Write comments. Comment on tasks and reply, edit and delete own comments.",
        "ru": "Написание комментариев. Комментировать задачи и отвечать, изменять и удалять свои комментарии.",
        "de": "Kommentare schreiben. Aufgaben kommentieren und antworten, eigene Kommentare bearbeiten und löschen.",
        "es": "Escribir comentarios. Comentar tareas y responder, editar y eliminar los comentarios propios.",
        "pt-BR": "Escrever comentários. Comentar tarefas e responder, editar e excluir os próprios comentários."
     }'::jsonb),
    ('comment_can_manage', 'Delete comments of other users', 10,
     '{
        "en": "Moderate comments. Delete comments written by other people.",
        "ru": "Модерация комментариев. Удалять комментарии других участников.",
        "de": "Kommentare moderieren. Kommentare anderer Personen löschen.",
        "es": "Moderar comentarios. Eliminar los comentarios de otras personas.",
        "pt-BR": "Moderar comentários. Excluir comentários de outras pessoas."
     }'::jsonb)
ON CONFLICT (name) DO NOTHING;

-- Existing projects are NOT backfilled on purpose: roles were shaped by their owners, and the owner
-- decides who may read and write comments. New projects get the permissions through
-- tasks.add_roles_and_permissions() (see all-triggers.sql); existing ones grant them in the role editor.
