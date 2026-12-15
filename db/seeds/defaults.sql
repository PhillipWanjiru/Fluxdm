-- FluxDM — seeds/defaults.sql
-- The categories are the ones the daemon makes on a first start with none (service/CategoryService.DEFAULTS;
-- CategoryServiceTest compares the two). Only the first three name a folder: the others follow the default folder
-- in Settings. The one with no extensions takes the files that fit no other.
INSERT OR IGNORE INTO categories(name,save_path,extensions)
VALUES
  ('Video',      '~/Videos',    '.mp4,.mkv,.webm,.avi,.mov,.m4v,.wmv,.flv,.mpg,.mpeg'),
  ('Audio',      '~/Music',     '.mp3,.flac,.wav,.aac,.m4a,.ogg,.opus,.wma'),
  ('Documents',  '~/Documents', '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.epub,.txt'),
  ('Compressed', NULL,          '.zip,.rar,.7z,.tar,.gz,.tar.gz,.tgz,.bz2,.tar.bz2,.xz,.tar.xz,.zst'),
  ('Software',   NULL,          '.deb,.rpm,.appimage,.exe,.msi,.dmg,.apk,.iso,.img'),
  ('General',    NULL,          NULL);

INSERT OR IGNORE INTO settings(key,value) VALUES
  ('theme',           'dark'),
  ('default_segs',    '8'),
  ('global_limit',    '0'),
  ('progress_ms',     '250');
