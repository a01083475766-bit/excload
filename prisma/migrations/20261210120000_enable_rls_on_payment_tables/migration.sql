-- 결제 시도 테이블은 20261021120000 RLS 적용 이후에 만들어진다.
-- 그 마이그레이션은 당시 존재하던 테이블만 보호하므로, 새 테이블에 같은 보호를 적용한다.
-- 앱은 postgres 역할로 접속하고 이 역할은 RLS를 우회한다. 정책은 만들지 않는다.

ALTER TABLE "PaymentAttempt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PaymentAlertDispatch" ENABLE ROW LEVEL SECURITY;
