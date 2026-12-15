-- 격리 테스트 클러스터의 현재 데이터베이스에서만 실행한다.
-- 기존 클러스터의 역할은 만들지 않는다. 이 역할은 로그인할 수 없다.

DO $$
BEGIN
  IF current_database() NOT IN ('excload_workspace_sync_test', 'excload_payment_test') THEN
    RAISE EXCEPTION 'refusing roles outside the isolated test database';
  END IF;
  IF inet_server_port() <> 54329 THEN
    RAISE EXCEPTION 'refusing roles outside the isolated test port';
  END IF;
  IF inet_server_addr() <> '127.0.0.1'::inet AND inet_server_addr() <> '::1'::inet THEN
    RAISE EXCEPTION 'refusing roles outside loopback';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'excload_ws_anon') THEN
    CREATE ROLE excload_ws_anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'excload_ws_authenticated') THEN
    CREATE ROLE excload_ws_authenticated NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'excload_ws_nopriv') THEN
    CREATE ROLE excload_ws_nopriv NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'excload_ws_bypass') THEN
    CREATE ROLE excload_ws_bypass NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'excload_ws_app') THEN
    CREATE ROLE excload_ws_app NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
END $$;

ALTER ROLE excload_ws_anon NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER;
ALTER ROLE excload_ws_authenticated NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER;
ALTER ROLE excload_ws_nopriv NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER;
ALTER ROLE excload_ws_bypass NOLOGIN NOINHERIT BYPASSRLS NOSUPERUSER;
ALTER ROLE excload_ws_app NOLOGIN NOINHERIT BYPASSRLS NOSUPERUSER;

GRANT USAGE ON SCHEMA public TO excload_ws_anon, excload_ws_authenticated, excload_ws_nopriv, excload_ws_bypass, excload_ws_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserWorkspaceSetting" TO excload_ws_anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserWorkspaceSetting" TO excload_ws_authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserWorkspaceSetting" TO excload_ws_bypass;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserWorkspaceSetting" TO excload_ws_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderWorkspace" TO excload_ws_anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderWorkspace" TO excload_ws_authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderWorkspace" TO excload_ws_bypass;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderWorkspace" TO excload_ws_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderRequest" TO excload_ws_anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderRequest" TO excload_ws_authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderRequest" TO excload_ws_bypass;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderRequest" TO excload_ws_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderRow" TO excload_ws_anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderRow" TO excload_ws_authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderRow" TO excload_ws_bypass;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderRow" TO excload_ws_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderDisposition" TO excload_ws_anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderDisposition" TO excload_ws_authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderDisposition" TO excload_ws_bypass;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderDisposition" TO excload_ws_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderExport" TO excload_ws_anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderExport" TO excload_ws_authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderExport" TO excload_ws_bypass;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderExport" TO excload_ws_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderExportItem" TO excload_ws_anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderExportItem" TO excload_ws_authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderExportItem" TO excload_ws_bypass;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserOrderExportItem" TO excload_ws_app;
