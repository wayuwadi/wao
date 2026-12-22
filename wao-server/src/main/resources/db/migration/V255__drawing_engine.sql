-- 画板引擎类型：支持 Excalidraw 与内嵌 Draw.io，历史画板默认为 excalidraw。
ALTER TABLE drawing_file
    ADD COLUMN engine VARCHAR(16) NOT NULL DEFAULT 'excalidraw' AFTER title;
