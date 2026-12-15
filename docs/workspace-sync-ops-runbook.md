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

### Production 등록 상태 (2026-12-15 운영자 직접 완료 · Redeploy 미실행)

Vercel 프로젝트 **excload** Production에 아래 **9개**가 등록됨. **실제 키 값은 이 문서·채팅·Git에 적지 않는다.**

| 유형 | 변수 | Production 값(의도) | 상태 |
| --- | --- | --- | --- |
| Config | `WORKSPACE_SETTINGS_SYNC_ENABLED` | `false` | 등록됨 |
| Config | `NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED` | `false` | 등록됨 |
| Config | `ORDER_WORKSPACE_SYNC_ENABLED` | `false` | 등록됨 |
| Config | `NEXT_PUBLIC_ORDER_WORKSPACE_SYNC_ENABLED` | `false` | 등록됨 |
| Config | `ORDER_EXPORT_ENABLED` | `false` | 등록됨 |
| Config | `NEXT_PUBLIC_ORDER_EXPORT_ENABLED` | `false` | 등록됨 |
| Config | `EXCLOAD_SYNC_AUDIENCE` | `disabled` | 등록됨 |
| Secret | `EXCLOAD_WORKSPACE_SETTINGS_KEY` | (운영자 생성·보관) | 등록됨 |
| Secret | `EXCLOAD_ORDER_WORKSPACE_KEY` | (운영자 생성·보관) | 등록됨 |

- 키는 운영자 PC에서 `crypto.randomBytes(32)` → base64로 **각각** 생성 후 Vercel Secret으로만 저장.
- `CRON_SECRET`·결제·인증·쇼핑몰 연동 키는 **변경하지 않음**.
- **저장만으로는 런타임에 반영되지 않음. Redeploy는 아직 하지 않음.** 다음 배포(승인 후) 시 반영.
- Preview에는 동일 운영 키를 넣지 않는다(분리).

아직 비움(필요 시 이후): `EXCLOAD_SYNC_PILOT_USER_IDS` / `EXCLOAD_SYNC_PILOT_EMAILS`

선택: `ORDER_WORKSPACE_RETENTION_DAYS`, `ORDER_EXPORT_RETENTION_DAYS`, `ORDER_WORKSPACE_MAX_ROWS`, `ORDER_WORKSPACE_MAX_BYTES`, `ORDER_WORKSPACE_PURGE_BATCH`, `ORDER_WORKSPACE_PURGE_DEADLINE_MS`

### 운영자가 확인한 기존 변수 (값 출력 금지)

`DATABASE_URL`, `DIRECT_URL`, `CRON_SECRET`, `OPENAI_API_KEY`, `AI_MODEL`, `NEXT_PUBLIC_AI_ENABLED`, 결제·인증 관련 변수.

`CRON_SECRET`은 기존 cron과 신규 `/api/cron/purge-order-workspace`가 동일하게 재사용한다.

## 3. 암호화 키 (생성·Production 등록 완료 · 재생성 금지)

1. ~~CSPRNG 32바이트 → Base64~~ → **완료(운영자)**
2. Vercel Production만 등록 → **완료**. Preview 분리 유지
3. 비밀번호 관리자 등 별도 백업 → 운영자 보관
4. 분실 시 복호화 불가 / 암호문 존재 시 임의 교체 금지
5. 에이전트·보고서는 키 **조회·다운로드·로컬 env 복사 금지**

## 4. Vercel Hobby 요금제 (공식 정책 요약)

출처: [Vercel Terms — Hobby Plan](https://vercel.com/legal/terms), [Fair Use Guidelines](https://vercel.com/docs/limits/fair-use-guidelines), [Cron usage & pricing](https://vercel.com/docs/cron-jobs/usage-and-pricing)

- Hobby는 **개인·비상업(non-commercial) 사용**으로 제한된다. 상업적 이용(금전적 이득을 목적으로 하는 배포)은 Pro 이상이 필요할 수 있다.
- 엑클로드가 유료 구독·결제 서비스를 운영하는 경우, **Hobby 유지가 약관상 적합한지 별도 검토·승인**이 필요하다. 운영자는 현재 **Vercel Pro 전환을 보류**하였으며, 요금제 적합성은 **운영 공개 전 검토 사항**으로 남긴다. 이번 단계에서 요금제를 변경하지 않는다.
- Cron: Hobby는 **프로젝트당 cron 가능**, 다만 **하루 1회를 넘는 주기 표현은 배포 실패**. 시각 정밀도는 약 **±59분**일 수 있다.
- Cron은 Function을 호출하므로 Function 사용량·Fair Use 한도가 적용된다.

긴급 비활성: env를 off/`disabled`로 저장 → **즉시 Production 재배포** → 옛 Production·Preview URL Unassign/롤백.

## 5. 만료 삭제 cron (아직 `vercel.json`에 등록하지 않음 · 실행 금지)

| 항목 | 값 |
| --- | --- |
| 경로 | `/api/cron/purge-order-workspace` |
| 인증 | Bearer `CRON_SECRET` (기존 재사용 · 변경 금지) |
| 권장 schedule | `0 21 * * *` (기존과 **시각 충돌 없음**) |

기존 `vercel.json` cron (유지):

| schedule | 경로 |
| --- | --- |
| `0 18 * * *` | `/api/cron/toss-subscription-renew` |
| `30 19 * * *` | `/api/cron/purge-withdrawn-accounts` |
| `0 20 * * *` | `/api/cron/purge-order-sync-snapshots` |

Hobby는 프로젝트당 cron은 가능하나 **하루 1회를 넘는 주기 표현은 배포 실패**. 위는 각각 일 1회·서로 다른 시각.

등록 시점: 스위치 off 배포·기존 서비스 확인 **이후**, 별도 승인 시 `vercel.json`에 한 줄 추가 후 배포. 등록 전·직후 실제 호출로 건수·`incomplete`만 확인(본문·PII 로그 금지).

Hobby에서는 `ORDER_WORKSPACE_PURGE_DEADLINE_MS`를 Function 한도보다 짧게 두는 것을 권장.

## 6. Supabase Free — 수동 백업·복구 절차 (실행 금지, 계획만)

운영 확인: Free, 서울(ap-northeast-2), 정기 자동 백업 없음. 마이그레이션 전 **수동 백업 + 격리 DB 복구 검증** 필수.
이번 단계에서는 **운영 DB 접속·dump·복원을 실행하지 않는다**. 아래는 승인 후 실행용 계획이다.

### 6.1 백업 도구 (현재 운영자 PC, 2026-12-15 점검)

| 항목 | 상태 |
| --- | --- |
| `pg_dump` / `pg_restore` / `psql` | PostgreSQL **17.12** (`C:\Program Files\PostgreSQL\17\bin\`) — 운영 서버 17.6과 호환. (16.16도 남아 있으나 운영 dump에는 17 사용) |
| 로컬 PG17 서비스 | `postgresql-x64-17` 포트 **5433**, `listen_addresses=127.0.0.1`, `pg_hba`는 루프백만 허용 |
| Docker | **미설치** → Supabase CLI의 Docker 의존 dump는 사용하지 않음. **네이티브 pg_dump/psql만** 사용 |
| 서버 PG 버전 | 확인됨: **17.6** (서울 Free). 접속 결과는 로그에 버전만, URL·비밀번호 출력 금지 |
| 호환성 | 클라이언트 메이저 ≥ 서버 메이저. 운영 dump는 **17.x 클라이언트** 사용 |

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
set PGDUMP=C:\Program Files\PostgreSQL\17\bin\pg_dump.exe
set PSQL=C:\Program Files\PostgreSQL\17\bin\psql.exe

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

## 7. 마이그레이션 (실행은 별도 승인)

### 7.1 적용 순서 (한 번의 `migrate deploy`에 순차 적용)

1. `20261214180000_user_workspace_setting` — `UserWorkspaceSetting` 신규 + RLS ENABLE  
2. `20261215100000_user_order_workspace` — `UserOrderWorkspace` / `UserOrderRequest` / `UserOrderRow` 신규 + RLS  
3. `20261215120000_user_order_export` — 위 작업공간에 `generation`·`retainedCursor` 컬럼 추가 + `UserOrderDisposition` / `UserOrderExport` / `UserOrderExportItem` 신규 + RLS  

- **기존 결제·포인트·회원 테이블 DDL 변경 없음.** User에 대한 FK만 추가(ON DELETE CASCADE).  
- 기존 마이그레이션 파일은 수정하지 않음(동기화 3종은 `ee00deb`에만 추가됨).  
- RLS: 신규 테이블 전부 `ENABLE ROW LEVEL SECURITY`. CREATE POLICY는 없음 → Data API 역할은 기본 거부. 앱은 **postgres 역할로 RLS 우회**하는 기존 패턴.  
- 별도 GRANT가 마이그레이션 SQL에 없으면, 적용 후 앱 역할로 신규 테이블 접근이 기존 패턴과 같은지 스모크(읽기 실패/성공만).

### 7.2 직전 최신 백업

1. 20차 백업(`D:\Excload-Backups\prod\20261215-202113\`) 이후 운영 변동이 있으면 **새 스탬프**로 재 dump·암호화  
2. 기존 암호본은 삭제하지 않음  
3. 격리 복구 스모크(건수만) 후 복구 DB 삭제  
4. 통과 후에만 마이그레이션 승인

### 7.3 main 반영 · Vercel 빌드 · migrate 플래그

- Build: `npm run build:vercel` → `prisma generate` → `scripts/migrate-if-approved.mjs` → `next build`  
- `PRISMA_MIGRATE_DEPLOY`가 `yes`가 아니면 **migrate 생략** 후 빌드만 진행  
- DATABASE_URL/DIRECT_URL에 운영 project ref가 있으면 `CONFIRM_PRODUCTION_MIGRATE=yes`가 **추가**로 있어야 함. 없으면 빌드 실패(안전 장치)

**권장 순서 (승인 후)**

1. 방침·약관·코드 push/main 반영 승인  
2. **마이그레이션 플래그 없이** 먼저 Production Redeploy(이미 등록된 스위치 off·키 반영, migrate skip) → 기존 서비스 확인  
   - 또는: 최신 백업 직후, 플래그를 켠 **한 번의** 배포로 migrate+빌드  
3. 마이그레이션을 배포에 포함할 때: Production에만 잠시  
   - `PRISMA_MIGRATE_DEPLOY=yes`  
   - `CONFIRM_PRODUCTION_MIGRATE=yes`  
4. Redeploy 성공·`_prisma_migrations`에 3종 기록 확인(건수·name만)  
5. **즉시** 위 두 플래그를 Production에서 **삭제** (남기면 이후 자동 배포마다 migrate 재시도)  
6. 스위치·audience는 `false` / `disabled` 유지

### 7.4 중간 실패 시 중단·복구

1. 빌드/ migrate 로그에서 실패한 migration name 확인(URL·비밀번호 출력 금지)  
2. **추가 DDL·데이터 수정으로 “고치려” 하지 않음** — 중단  
3. 운영 서비스: 스위치 off이므로 동기화 API는 비활성. 기존 결제·회원 경로 우선 확인  
4. 백업 암호본으로 **격리 DB**에서만 원인 재현(운영에 복원하지 않음)  
5. 부분 적용된 경우 Prisma 이력과 실제 테이블 존재 여부를 DBA/승인 하에 점검. 임의 `migrate resolve`·수동 DROP 금지  
6. 수정 마이그레이션이 필요하면 **새 migration**으로만(기존 파일 amend 금지) · 재승인

## 8. 최초 비활성 배포 → pilot (남은 순서)

1. 방침·약관 문구 **공개 승인**(AI 국외이전·위탁 상세는 별도 대기)  
2. 정책·런북 로컬 커밋 **push / main 반영** 승인  
3. Hobby 상업 이용 적합성 **재검토**(Pro는 운영자 보류 유지 — 해결됨으로 표시 금지)  
4. 마이그레이션 직전 **최신** 수동 백업·격리 검증  
5. ~~운영 키 준비~~ → **Production 등록 완료**(Redeploy 대기)  
6. 마이그레이션 플래그 배포 → 확인 → **플래그 제거**  
7. 스위치·audience off 상태 재확인 · 기존 서비스 확인  
8. purge cron `vercel.json` 등록(승인 후)·건수 확인  
9. pilot ID → audience=pilot + 스위치 on → 재배포  
10. 폰·PC 검증 / `all`은 별도 승인

## 9. 회원 탈퇴와 로컬 정리

- 서버: 기존 결제기록 보존 정책 유지
- 클라이언트: 탈퇴 성공 시 현재 브라우저 `history-sessions:{userId}` 삭제
