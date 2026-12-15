-- 只沿用原归档库，独立记录目标。飞书的后续配置不能改写私聊落点。
INSERT INTO system_setting (cfg_key, cfg_value, updated_at)
SELECT 'conversation.archive.kb-id', k.id, NOW()
FROM kb k JOIN system_setting s ON s.cfg_key = 'feishu.chat-sync.kb-id' AND k.id = TRIM(s.cfg_value)
WHERE k.deleted_at IS NULL AND COALESCE(k.notes, 0) = 0
  AND k.id NOT IN ('kb-notes', 'kb-idea-assets', 'kb-chat-reviews')
  AND k.owner_id IN ('wg', 'wd')
  AND EXISTS (SELECT 1 FROM member WHERE id = 'wg')
  AND EXISTS (SELECT 1 FROM member WHERE id = 'wd');

UPDATE kb
SET perm = CASE WHEN owner_id = 'wg' THEN '双人:wd' ELSE '双人:wg' END
WHERE id = (SELECT cfg_value FROM system_setting WHERE cfg_key = 'conversation.archive.kb-id');

-- 沿用原开关和下次运行时间，保留旧任务及运行记录。无有效目标时禁止自动启用。
INSERT INTO automation_job (id,name,icon,schedule_label,status,description,source,target,steps_json,handler,next_fire_at)
SELECT 'conversation-daily-archive','WAO 双人私聊备份','ri-archive-line','每天上海 00:00',
       CASE WHEN j.status='正常' AND s.cfg_value IS NOT NULL THEN '正常' ELSE '已暂停' END,
       '仅备份前一天的双人私聊','WAO 私聊','原归档知识库','[]','conversation-daily-archive',
       CASE WHEN j.status='正常' AND s.cfg_value IS NOT NULL THEN COALESCE(j.next_fire_at, CURRENT_DATE + INTERVAL '1' DAY) END
FROM automation_job j LEFT JOIN system_setting s ON s.cfg_key='conversation.archive.kb-id'
WHERE j.id='feishu-daily-archive';

UPDATE automation_job SET status='已暂停',next_fire_at=NULL
WHERE id='feishu-daily-archive' OR handler='feishu-daily-archive';
