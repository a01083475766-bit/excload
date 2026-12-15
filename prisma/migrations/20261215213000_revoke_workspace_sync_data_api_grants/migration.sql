-- 동기화 테이블은 Next.js Prisma(postgres) 경로만 사용한다.
-- Supabase Data API(anon/authenticated) 및 service_role 직접 접근은 불필요하므로
-- default ACL로 부여된 테이블 권한을 제거한다. RLS는 유지한다.
-- 기존 회원·결제 등 다른 public 테이블 및 default ACL 자체는 변경하지 않는다.
BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE ALL ON TABLE "UserWorkspaceSetting" FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE "UserOrderWorkspace" FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE "UserOrderRequest" FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE "UserOrderRow" FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE "UserOrderDisposition" FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE "UserOrderExport" FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE "UserOrderExportItem" FROM anon, authenticated, service_role, PUBLIC;

COMMIT;
