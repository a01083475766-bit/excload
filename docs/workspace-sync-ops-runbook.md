# 공통 작업공간 동기화 — 운영 적용 런북 (실행 전 준비)

이 문서는 절차만 정리한다. 운영 DB·환경변수·cron·배포·키 생성은 별도 승인 전까지 실행하지 않는다.
인코딩: UTF-8

## 1. 보관·용량 (코드 기본값과 일치)

| 항목 | 기준 | 환경변수 |
| --- | --- | --- |
| 작업 중 주문 | 최초 서버 저장 시각부터 7일 | `ORDER_WORKSPACE_RETENTION_DAYS` |
| 다운로드 히스토리 | 다운로드 완료 시각부터 20일 | `ORDER_EXPORT_RETENTION_DAYS` |
| 등록 양식·매핑표 | 이용자 삭제 또는 회원 탈퇴까지 | 설정 동기화 |
| 최대 작업 중 주문 | 2,500행 | `ORDER_WORKSPACE_MAX_ROWS` |
| 최대 작업공간 용량 | 8,000,000바이트 | `ORDER_WORKSPACE_MAX_BYTES` |
| 히스토리 건수 제한 | 현 단계 없음 | 공개 전 검토 |
| 동기화·재변환·히스토리 재조회 | 추가 포인트 없음 | 최초 공통 다운로드 1회 차감 |
| FREE·PRO·결제 | 기존 정책 유지 | |

## 2. 환경변수

### 신규(동기화) — 최초 배포 시 off

| 변수 | 권장 초기값 |
| --- | --- |
| `WORKSPACE_SETTINGS_SYNC_ENABLED` / `NEXT_PUBLIC_…` | `false` |
| `ORDER_WORKSPACE_SYNC_ENABLED` / `NEXT_PUBLIC_…` | `false` |
| `ORDER_EXPORT_ENABLED` / `NEXT_PUBLIC_…` | `false` |
| `EXCLOAD_SYNC_AUDIENCE` | `disabled` |
| `EXCLOAD_SYNC_PILOT_USER_IDS` / `EXCLOAD_SYNC_PILOT_EMAILS` | 비움 |
| `EXCLOAD_WORKSPACE_SETTINGS_KEY` | 등록정보용 32바이트 base64 (별도) |
| `EXCLOAD_ORDER_WORKSPACE_KEY` | 주문·히스토리용 32바이트 base64 (별도) |

선택: `ORDER_WORKSPACE_RETENTION_DAYS`, `ORDER_EXPORT_RETENTION_DAYS`, `ORDER_WORKSPACE_MAX_ROWS`, `ORDER_WORKSPACE_MAX_BYTES`, `ORDER_WORKSPACE_PURGE_BATCH`, `ORDER_WORKSPACE_PURGE_DEADLINE_MS`

### 운영자가 확인한 기존 변수 (값 출력 금지)

`DATABASE_URL`, `DIRECT_URL`, `CRON_SECRET`, `OPENAI_API_KEY`, `AI_MODEL`, `NEXT_PUBLIC_AI_ENABLED`, 결제·인증 관련 변수.

`CRON_SECRET`은 기존 cron과 신규 `/api/cron/purge-order-workspace`가 동일하게 재사용한다.

환경변수 저장만으로는 배포에 자동 반영되지 않으며 **재배포**가 필요하다.

## 3. 암호화 키 (생성·등록은 승인 후)

1. CSPRNG 32바이트 → Base64, **등록정보용·주문용 별도**
2. Vercel Production만 등록 (Preview 분리)
3. 비밀번호 관리자 등 별도 백업
4. 분실 시 복호화 불가 / 암호문 존재 시 임의 교체 금지

## 4. Vercel Hobby 요금제 (공식 정책 요약)

출처: [Vercel Terms — Hobby Plan](https://vercel.com/legal/terms), [Fair Use Guidelines](https://vercel.com/docs/limits/fair-use-guidelines), [Cron usage & pricing](https://vercel.com/docs/cron-jobs/usage-and-pricing)

- Hobby는 **개인·비상업(non-commercial) 사용**으로 제한된다. 상업적 이용(금전적 이득을 목적으로 하는 배포)은 Pro 이상이 필요할 수 있다.
- 엑클로드가 유료 구독·결제 서비스를 운영하는 경우, **Hobby 유지가 약관상 적합한지 별도 검토·승인**이 필요하다. 이번 단계에서 요금제를 변경하지 않는다.
- Cron: Hobby는 **프로젝트당 cron 가능**, 다만 **하루 1회를 넘는 주기 표현은 배포 실패**. 시각 정밀도는 약 **±59분**일 수 있다.
- Cron은 Function을 호출하므로 Function 사용량·Fair Use 한도가 적용된다.

긴급 비활성: env를 off/`disabled`로 저장 → **즉시 Production 재배포** → 옛 Production·Preview URL Unassign/롤백.

## 5. 만료 삭제 cron (아직 등록하지 않음)

| 항목 | 값 |
| --- | --- |
| 경로 | `/api/cron/purge-order-workspace` |
| 인증 | Bearer `CRON_SECRET` |
| 권장 schedule | `0 21 * * *` (기존 18:00 / 19:30 / 20:00과 분리, Hobby 일 1회 충족) |

기존 `vercel.json`: toss 갱신 `0 18`, 탈퇴 purge `30 19`, 스냅샷 purge `0 20`.

Hobby에서는 `ORDER_WORKSPACE_PURGE_DEADLINE_MS`를 Function 한도보다 짧게 두는 것을 권장. 로그는 건수·`incomplete`만.

## 6. Supabase Free — 수동 백업·복구 절차 (실행 금지, 계획만)

운영 확인: Free, 서울(ap-northeast-2), 정기 자동 백업 없음. 마이그레이션 전 **수동 백업 + 격리 DB 복구 검증** 필수.
이번 단계에서는 **운영 DB 접속·dump·복원을 실행하지 않는다**. 아래는 승인 후 실행용 계획이다.

### 6.1 백업 도구 (현재 운영자 PC, 2026-12-15 점검)

| 항목 | 상태 |
| --- | --- |
| `pg_dump` | PostgreSQL **16.16** (`C:\Program Files\PostgreSQL\16\bin\pg_dump.exe`) — PATH 미등록이므로 전체 경로 사용 |
| `pg_restore` | 16.16 (동일 bin) |
| `psql` | 16.16 (동일 bin) |
| Docker | **미설치** → Supabase CLI의 Docker 의존 dump는 사용하지 않음. **네이티브 pg_dump/psql만** 사용 |
| 서버 PG 버전 확인 | 승인 후 `psql "<CONNECTION>" -c "SHOW server_version;"` (접속 결과는 로그에 버전만, URL·비밀번호 출력 금지) |
| 호환성 | 클라이언트 메이저 ≥ 서버 메이저 권장. 서버가 15이면 16 클라이언트로 dump 가능. 서버가 17 이상이면 동일·상위 클라이언트 필요 |

### 6.2 연결 방식

| 방식 | 용도 | 비고 |
| --- | --- | --- |
| Direct (db.*.supabase.co:5432) | schema/data dump, 마이그레이션 | IPv6·방화벽 이슈 시 실패할 수 있음 |
| Session Pooler (포트·호스트는 Dashboard Connect) | 위 Direct 실패 시 대안 | transaction pooler는 DDL/일부 dump에 부적합할 수 있어 **Session** 우선 |
| 연결 문자열 | Dashboard → Connect. 값은 환경변수·비밀번호 관리자에만. 채팅·보고서·git 금지 |

### 6.3 백업 범위

**일반 dump에 포함되도록 계획**

1. public 스키마 테이블 구조(CREATE TABLE, 인덱스, 시퀀스, 제약·FK)
2. 회원·인증 관련 데이터
3. 포인트·플랜·구독·결제·환불 기록
4. 주문연동·동기화 관련 저장정보(암호문 포함)
5. `_prisma_migrations` (Prisma 적용 이력)
6. RLS ENABLE·POLICY, GRANT/REVOKE(스키마 dump에 포함 여부 확인)
7. public(및 앱이 쓰는) 함수·트리거

**일반 PostgreSQL dump만으로는 완전 이전이 어려운 Supabase 관리형 항목 (별도 구분)**

- `auth` / `storage` / `realtime` 등 관리 스키마의 내부 역할·확장
- Dashboard에서만 보이는 API 키·Auth 설정·Storage 버킷 정책의 일부
- 프로젝트 단위 네트워크·요금제 설정
- → 복구 목표는 “앱 Prisma 스키마 + public 데이터 + RLS/권한” 검증. 완전 신규 Supabase 프로젝트 이전은 별도 마이그레이션 계획.

**Storage 객체 파일**

- Supabase Storage의 실제 파일은 **DB dump에 포함되지 않음**.
- 운영에서 Storage 버킷에 회원·주문 원본을 두는지 승인 전 조사. 쓰는 경우 `supabase storage` CLI 또는 Dashboard 다운로드로 **별도 백업** 필요.
- 공통 작업공간은 원본 엑셀·스크린샷을 DB에 영구 보관하지 않는 설계이나, 다른 기능의 Storage 사용 여부는 별도 확인.

### 6.4 권장 명령 골격 (실행 금지 · 비밀번호·URL 출력 금지)

작업 디렉터리: Git 밖 전용 폴더(아래 6.5). plain SQL은 작업 직후 암호화하고 평문 삭제.

```text
set PGDUMP=C:\Program Files\PostgreSQL\16\bin\pg_dump.exe
set PSQL=C:\Program Files\PostgreSQL\16\bin\psql.exe

"%PGDUMP%" --dbname="<CONNECTION>" --format=custom --no-owner --no-acl -f excload-prod-YYYYMMDD.custom
"%PGDUMP%" --dbname="<CONNECTION>" --format=plain --schema-only --no-owner -f excload-prod-YYYYMMDD-schema.sql
"%PGDUMP%" --dbname="<CONNECTION>" --format=plain --data-only --use-copy --no-owner -f excload-prod-YYYYMMDD-data.sql
```

- custom 포맷: 압축·선택 복원에 유리 (`pg_restore`).
- plain schema/data: 사람이 구조 확인·diff용. **평문 장기 방치 금지**.
- roles만 따로 필요하면 `--roles-only`(슈퍼유저 권한·대상 호환성 주의). Supabase 역할명은 로컬 복원 시 매핑이 필요할 수 있음.

### 6.5 안전한 백업 보관

| 조건 | 계획 |
| --- | --- |
| 위치 | Git 저장소·프로젝트 폴더 **밖** 전용 경로 (예: 로컬 디스크 `D:\Excload-Backups\prod\` — 실제 경로는 운영자 확정) |
| 동기화 제외 | OneDrive/Dropbox/Google Drive 등 **자동 동기화 폴더 사용 금지** |
| 암호화 | 7-Zip AES-256 또는 `openssl enc -aes-256-cbc -pbkdf2`. 암호·키는 비밀번호 관리자에 **별도** 보관(백업 파일과 같은 폴더 금지) |
| 무결성 | 암호화 전·후 각각 `Get-FileHash -Algorithm SHA256`. 해시 목록은 암호와 분리된 메모에 보관 |
| 이중 보관 | 암호화본을 승인된 외장 HDD/오프사이트에 1부 추가 |
| 보관·파기(제안) | 마이그레이션 직전 백업: 적용·안정화 확인 후 **90일** 보관 후 안전 삭제. 정기 수동 백업 주기가 생기면 방침에 확정 일수 반영(현재 방침에는 숫자 단정 금지) |
| 로그·보고서 | 연결 문자열·행 내용·개인정보·결제키 **출력 금지**. 건수·테이블명·성공/실패만 |

### 6.6 격리 DB 복구 검증 (운영·기존 테스트 DB에 복원하지 않음)

1. **별도 빈 DB** 생성 (로컬 Postgres 또는 신규 격리 인스턴스). 기존 smoke/테스트 DB 덮어쓰기 금지.
2. 외부 네트워크·결제·메일·AI·쇼핑몰 API 호출 금지. 복구 검증용 `.env`는 DB URL만, 외부 키 비움.
3. 개발 웹서버(Next.js)를 이 DB에 **연결하지 않음**. `psql`/`pg_restore`로만 검증.
4. schema → data 복원 (`--no-owner` 등). 역할 충돌 시 public 객체·데이터 중심으로 조정.
5. 확인 항목(개인정보 **내용** 조회·출력 금지):
   - 테이블별 `COUNT(*)`만
   - `_prisma_migrations` 건수·최신 name
   - 주요 FK·UNIQUE 존재, RLS ENABLE 샘플
   - 회원·결제 관련 테이블 **건수**만으로 복구 여부 판단
6. 검증 종료 후: DB drop, 평문 dump 삭제, 임시 파일 shred/완전 삭제. 암호화본만 정책에 따라 보관.

이번 작업에서는 **운영 DB에 접속·dump를 실행하지 않는다**.

## 7. 마이그레이션 순서

1. `20261214180000_user_workspace_setting`
2. `20261215100000_user_order_workspace`
3. `20261215120000_user_order_export`

기존 마이그레이션·결제 테이블 수정 금지. 승인 플래그 사용 후 해제. 적용 후 RLS·앱 역할 GRANT 확인.

## 8. 최초 비활성 배포 → pilot

1. 방침·약관 승인 및 페이지 반영 승인
2. 문서 인코딩·AI 로그 수정분 커밋·push 승인
3. Hobby 상업 이용 적합성 검토(필요 시 Pro)
4. 수동 백업·격리 복구 검증
5. 운영 키 준비
6. 마이그레이션·권한
7. 스위치·audience off 배포·기존 서비스 확인
8. purge cron 등록(승인 후)·건수 확인
9. pilot ID → audience=pilot + 스위치 on → 재배포
10. 폰·PC 검증 / `all`은 별도 승인

## 9. 회원 탈퇴와 로컬 정리

- 서버: 기존 결제기록 보존 정책 유지
- 클라이언트: 탈퇴 성공 시 현재 브라우저 `history-sessions:{userId}` 삭제
