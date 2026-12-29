INSERT INTO tv_auth.permissions (name, description, permission_group, description_locales)
VALUES
    ('comment_can_post_external', 'Post task comments to the linked git issue', 10,
     '{
        "en": "Post comments to the git provider. Send own comments to the linked GitHub, GitLab or Gitea issue.",
        "ru": "Отправка комментариев в git-провайдер. Отправлять свои комментарии в связанную issue GitHub, GitLab или Gitea.",
        "de": "Kommentare an den Git-Anbieter senden. Eigene Kommentare an das verknüpfte Issue in GitHub, GitLab oder Gitea senden.",
        "es": "Publicar comentarios en el proveedor git. Enviar los comentarios propios a la issue vinculada de GitHub, GitLab o Gitea.",
        "pt-BR": "Publicar comentários no provedor git. Enviar os próprios comentários para a issue vinculada do GitHub, GitLab ou Gitea."
     }'::jsonb)
ON CONFLICT (name) DO NOTHING;

-- Not granted to any role: the project owner holds it implicitly, other roles get it in the role editor.
