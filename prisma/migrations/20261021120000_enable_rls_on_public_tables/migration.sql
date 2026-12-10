-- Data API의 anon, authenticated 역할은 public 테이블 권한을 이미 갖고 있다.
-- RLS가 꺼진 테이블은 그 역할로 행을 읽고 수정하고 삭제할 수 있다.
-- 앱은 postgres 역할로 접속하고 이 역할은 RLS를 우회하므로, 정책을 만들지 않는다.
-- 정책이 없으면 RLS가 적용되는 역할은 기본 거부된다.

DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND NOT c.relrowsecurity
  LOOP
    EXECUTE format(
      'ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',
      target.relname
    );
  END LOOP;
END $$;
