# 토스 결제 프록시 운영 절차

이 문서는 구현 브랜치의 배포 계획이다. 운영 DB 마이그레이션, DNS, Lightsail 변경, 라이브 결제, 키 재발급, main 병합은 별도 승인 전에 하지 않는다.

## 현재 기준

- 운영 커밋: `91f1dfd`
- 함수 지역: `iad1` 유지. 이번 작업에서 바꾸지 않는다.
- 결제 출구 IP: Lightsail `54.180.45.46`
- 도메인: `pay-proxy.excload.com` → 위 IP
- 프로세스: `excload-toss-proxy` (포트 8788). 주문연동 프록시(8787)와 분리.

## AWS 설정

1. DNS A 레코드 `pay-proxy.excload.com` → `54.180.45.46`. 기존 `coupang-proxy` 레코드는 수정하지 않는다.
2. 서버에서 저장소를 받은 뒤, 값을 채우기 전에는 서비스를 시작하지 않는다.

```bash
CONFIRM_TOSS_PROXY_INSTALL=yes sudo -E bash scripts/toss-proxy/install.sh
sudo nano /etc/excload-toss-proxy.env
```

3. Caddyfile에 `services/toss-proxy/Caddyfile.snippet` 블록만 추가하고 reload 한다. 쿠팡 사이트 블록은 그대로 둔다.
4. `TOSS_PROXY_ALLOW_LIVE=false` 인 상태에서 `systemctl enable --now excload-toss-proxy`.
5. `systemctl is-active excload-coupang-proxy` 가 active 인지 확인한다.
6. `curl -s https://pay-proxy.excload.com/healthz` 는 `service: toss-proxy` 와 키 설정 여부만 보여야 한다. 시크릿 값은 나오면 안 된다.

롤백:

```bash
CONFIRM_TOSS_PROXY_ROLLBACK=yes sudo -E bash scripts/toss-proxy/rollback.sh
```

Caddy에서 `pay-proxy` 블록만 제거한다. 주문연동 유닛은 중지하지 않는다.

## 토스 IP 등록

개발자센터 → API 키 접근 정책. 테스트와 라이브를 각각 연다.

- 허용 범위: IP 주소
- 값: `54.180.45.46`
- 테스트 정책은 테스트 시크릿 키, 라이브 정책은 라이브 시크릿 키에 연결한다.

미국 `iad1` 주소는 등록하지 않는다. 프록시가 죽으면 Vercel이 토스를 직접 호출하지 않으므로, IP가 달라도 우회 결제되지 않는다.

## 환경변수

Lightsail `/etc/excload-toss-proxy.env`

- `TOSS_PROXY_HMAC_TEST`, `TOSS_SECRET_KEY_TEST`
- 라이브 전환 후에만 `TOSS_PROXY_ALLOW_LIVE=true`, `TOSS_PROXY_HMAC_LIVE`, `TOSS_SECRET_KEY`

Vercel Preview / Development

- `TOSS_PROXY_BASE_URL=https://pay-proxy.excload.com`
- `TOSS_PROXY_HMAC_TEST`
- `NEXT_PUBLIC_TOSS_CLIENT_KEY` 는 테스트 클라이언트 키만 둔다.
- `TOSS_PAYMENTS_MODE` 는 `test` 이거나 비운다.
- `TOSS_SECRET_KEY`, `TOSS_PROXY_HMAC_LIVE`, 운영 DB URL, 운영 빌링키 암호화 키를 넣지 않는다. 코드가 Production이 아니면 live 모드를 만들지 않는다.

Vercel Production

- `NEXT_PUBLIC_TOSS_CLIENT_KEY`: 라이브 클라이언트 키. 테스트 클라이언트 키를 넣지 않는다.
- `TOSS_PROXY_BASE_URL`: `https://pay-proxy.excload.com`
- `TOSS_PROXY_HMAC_LIVE`: 테스트 HMAC과 다른 새 값
- `TOSS_PAYMENTS_MODE=live`
- `TOSS_BILLING_KEY_ENCRYPTION_KEY`: 운영용으로 새로 만든 base64 32바이트. 로컬 테스트 키를 복사하지 않는다.
- `VERCEL_ENV=production`만으로는 라이브 모드가 되지 않는다.
- `TOSS_SECRET_KEY` 와 `TOSS_SECRET_KEY_TEST` 는 넣지 않는다. 라이브 시크릿은 Lightsail `/etc/excload-toss-proxy.env` 에만 둔다.
- 이전 배포에 `TOSS_SECRET_KEY` 가 남아 있으면 재배포 전에 제거한다. 롤백할 때도 그 값을 되돌리지 않는다.

## 키 재발급 순서

1. 테스트 키로 프록시 발급·조회가 되는지 확인한다.
2. 토스에서 라이브 시크릿을 재발급한다. 이전 키와 새 키가 잠시 함께 유효하다.
3. 새 키를 Lightsail env에만 넣고 서비스를 재시작한다.
4. 운영에서 카드 등록 한 건이 프록시 IP로 통과하는지 확인한다.
5. Vercel Production에서 `TOSS_SECRET_KEY` 를 삭제하고 재배포한다.
6. 이전 라이브 키를 폐기한다. Preview에 남아 있는 이전 키도 폐기한다.

## DB

마이그레이션 `20261208230000_payment_attempt` 는 파일만 있다. 운영 적용 전 확인:

```sql
SELECT "tossOrderId", COUNT(*) FROM "Payment"
WHERE "tossOrderId" IS NOT NULL
GROUP BY 1 HAVING COUNT(*) > 1;
```

결과가 있으면 고유 인덱스를 만들기 전에 정리한다. `npm run build:vercel` 은 `PRISMA_MIGRATE_DEPLOY=yes` 일 때만 `prisma migrate deploy` 를 실행한다. 대상 주소가 운영 DB이면 `CONFIRM_PRODUCTION_MIGRATE=yes` 가 더 있어야 한다. 두 값이 없으면 마이그레이션을 건너뛴다.

## 결제일과 포인트 예정일

`nextPointDate`는 월간 사용량 예정일이다. `nextBillingDate`는 유료 청구일이다.

- 월간 PRO 청구 금액은 4,000원이고 다음 청구일은 1개월 뒤다. 결제 성공 시 사용량을 100,000으로 맞춘다.
- 연간 청구 금액은 40,000원이고 다음 청구일은 1년 뒤다. 이용 기간 중 사용량은 매월 100,000으로 맞춘다. 이 리셋은 토스 승인을 호출하지 않는다.
- 포인트 예정일이 지나도 `nextBillingDate`가 미래이거나 없으면 청구하지 않는다.
- 연간 갱신일에 월간 리셋이 이미 반영되어 있으면 결제 성공은 청구일만 미루고 사용량을 다시 쓰지 않는다.
- 해지 예약 회원은 `nextBillingDate`가 남아 있는 동안 월간 리셋을 받는다. 그 시각이 지나면 멈춘다.
- 무료 회원과 청구일이 없는 기존 PRO 회원은 정기결제 대상이 아니다.
- 청구일이 없는 관리자 수동 YEARLY, Stripe 구독, 이용권 회원은 이 연간 리셋 대상이 아니다. 기존 권한과 이용 기간을 바꾸지 않는다.

## 이전 배포로 되돌릴 때

운영 커밋 `91f1dfd`의 결제 코드는 Vercel에서 토스를 직접 호출한다. 그 배포로 되돌리더라도 아래를 유지한다.

- Vercel의 `TOSS_SECRET_KEY`를 다시 넣지 않는다. 이전 코드는 시크릿이 없으면 승인 호출을 시작하지 않는다.
- 토스 IP 정책에는 `54.180.45.46`만 둔다. 미국 함수 IP는 허용 목록에 없으므로 직접 호출이 살아나도 토스가 거절한다.
- 결제 프록시는 끄지 않는다. 결과 확인이 필요한 주문은 프록시 조회로만 맞춘다.

신규 결제를 잠시 멈추려면 프록시의 `TOSS_PROXY_ALLOW_LIVE`를 끄고 서비스를 재시작한다. 쿠팡 프록시는 재시작하지 않는다. 재개할 때 같은 값을 다시 켜고, 확인 중인 주문은 새 주문번호를 만들지 않고 조회 API로 복구한다.

## 배포와 롤백 절차

아래 순서는 운영 승인 이후에만 실행한다. 백업 전에는 이 브랜치를 운영에 배포하지 않는다. 운영 마이그레이션은 `PRISMA_MIGRATE_DEPLOY=yes` 와 `CONFIRM_PRODUCTION_MIGRATE=yes` 가 함께 있을 때만 실행된다.

1. 운영 DB 백업. Supabase 또는 호스팅 콘솔에서 복구 가능한 스냅샷을 만들고, 가능하면 `pg_dump` 를 별도로 보관한다. 백업 완료 시각을 기록한다.
2. 배포 전에 위 중복 `tossOrderId` 조회를 실행한다. 중복이 있으면 마이그레이션을 멈추고 정리한다.
3. 테스트 프록시 활성화. Lightsail에 테스트 HMAC과 테스트 시크릿만 넣고 `TOSS_PROXY_ALLOW_LIVE=false` 로 `excload-toss-proxy` 를 시작한다. `healthz` 의 `liveEnabled` 는 false 여야 한다. 쿠팡 프록시 유닛은 재시작하지 않는다.
4. Preview와 Development에는 테스트 프록시 HMAC, 테스트 클라이언트 키만 둔다. 운영 시크릿, 운영 클라이언트 키, 운영 HMAC, 운영 DB, 실제 회원 메일 발송 설정을 넣지 않는다.
5. 결제 코드 배포. Vercel Production에 `TOSS_SECRET_KEY` 가 없는 것을 확인한 뒤 이 브랜치를 배포한다. 마이그레이션을 이 배포에 포함하려면 백업 후에만 `PRISMA_MIGRATE_DEPLOY=yes` 와 `CONFIRM_PRODUCTION_MIGRATE=yes` 를 Production에 잠시 넣는다. 배포가 끝나면 두 값을 Production에서 삭제한다. 남겨 두면 이후 자동 배포가 운영 DB 마이그레이션을 다시 실행한다. 운영 DB에는 이미 `20261021120000_enable_rls_on_public_tables` 가 적용되어 있고, 결제 브랜치에는 그 폴더가 없다. 배포에 쓰는 마이그레이션 폴더는 운영에 적용된 그 파일과 같은 내용으로 포함해야 한다. 데이터베이스를 초기화해 순서를 맞추지 않는다. 배포 직후 기존 결제 성공 내역과 관리자 회원 화면이 열리는지 본다.
6. 시크릿 교체. 테스트 결제가 프록시 IP로 통과한 뒤에만 라이브 시크릿을 재발급한다. 새 키는 Lightsail env에만 넣고, `TOSS_PROXY_ALLOW_LIVE=true` 와 `TOSS_PROXY_HMAC_LIVE` 를 채운 다음 결제 프록시만 재시작한다. Vercel에는 `TOSS_PAYMENTS_MODE=live` 와 라이브 프록시 HMAC만 두고 시크릿 키는 두지 않는다. 이전 라이브 키는 새 키 확인 후 폐기한다.
7. 신규 결제 일시 중단. `TOSS_PROXY_ALLOW_LIVE=false` 로 결제 프록시만 재시작한다. 코드 배포를 되돌리거나 쿠팡 프록시를 끄지 않는다. 재개는 같은 값을 `true` 로 되돌리고 결제 프록시만 재시작한다.
8. 배포 실패 시 롤백. 먼저 결제 프록시의 `TOSS_PROXY_ALLOW_LIVE` 를 꺼 신규 승인을 멈춘다. Vercel에서 직전 결제 배포로 되돌리더라도 `TOSS_SECRET_KEY` 는 복구하지 않는다. 운영 커밋 `91f1dfd` 로 돌아가면 그 코드는 회원 행의 암호문을 빌링키로 착각하므로, 그 배포로는 갱신을 재개하지 않는다. 토스 IP 허용 목록은 `54.180.45.46`만 유지한다. 추가된 컬럼과 `PaymentAttempt` 테이블은 삭제하지 않는다. 이전 코드는 그 테이블이 있어도 동작하고, 암호문 컬럼은 읽지 않는다.
9. 결과 확인 중인 거래. `NEEDS_REVIEW` 주문은 기존 `orderId` 로 프록시 조회만 한다. 조회가 성공이면 그 결과로 DB를 맞추고, 조회가 불확실하면 새 주문번호를 만들지 않는다. 멱등키 15일이 지난 뒤 조회 결과가 없음으로 확인된 경우에만 코드가 해당 주기 키를 해제하고 다음 주문번호를 만든다.
10. 함수 지역 `icn1` 변경은 이 절차가 끝난 뒤의 별도 작업이다.

## 포인트 정책

운영 커밋 `91f1dfd` 와 같다. 금액을 바꾸지 않는다.

- FREE는 0원이고 월간 리셋은 5,000이다. 가입 기본값도 5,000이다.
- PRO는 월 4,000원, 결제 성공 시 100,000이다. YEARLY는 연 40,000원, 이용 기간 중 매월 100,000이다.
- 고객에게 보이는 결제 금액은 4,000원과 40,000원이다. VAT 별도 문구는 쓰지 않는다. 연간 안내는 2개월분 할인이다.
- 사용량은 잔여분에 더하지 않고 100,000으로 맞춘다. 이력의 변화량은 `100000 - 당시 잔액`이다.
- 여러 달을 쉬어도 놓친 달의 사용량을 누적하지 않고, 같은 달에는 한 번만 맞춘다.
- PRO와 YEARLY는 무료 월간 지급 대상이 아니다.
- 환불로 FREE가 되면 5,000으로 맞춘다. 이 동작은 Stripe 웹훅의 기존 처리다.

## 빌링키 암호화

회원 행 `tossBillingKey` 와 복구용 `billingKeyForRecovery` 는 같은 AES-256-GCM 형식 `v1.` 을 쓴다. 키는 Vercel Production의 `TOSS_BILLING_KEY_ENCRYPTION_KEY` 이며, base64로 인코딩한 32바이트다. 주문연동 암호화 키, 로컬 테스트 키와 따로 둔다. 결제 요청 직전에 서버가 열고, 토스에는 열린 값만 보낸다. 키가 없거나 암호문을 열지 못하면 승인을 호출하지 않고 시스템 오류로 남긴다.

- 새 카드 등록과 카드 변경은 암호문만 저장한다. 암호화 키가 없으면 평문을 회원 행에 쓰지 않는다.
- 카드 삭제는 암호문을 null로 지우고 토스를 호출하지 않는다.
- 전환 전 평문이 남아 있으면 다음 결제 요청에서 현재 키로 다시 암호화한 뒤 승인한다. 운영 적용 직후에는 평문 행을 한 번 암호화하는 백필을 로컬에서 검증한 절차로만 실행한다.
- 키를 바꿀 때는 새 값을 `TOSS_BILLING_KEY_ENCRYPTION_KEY` 에, 기존 값을 `TOSS_BILLING_KEY_ENCRYPTION_KEY_PREVIOUS` 에 둔다. 읽기는 현재 키 다음 이전 키를 시도하고, 저장은 현재 키만 쓴다. 회원 행이 모두 현재 키로 다시 저장된 뒤에 이전 키를 지운다.
- 암호화 키 백업은 비밀번호 관리자에 둔다. 키를 잃으면 저장된 빌링키는 열 수 없고 토스도 다시 알려 주지 않는다. 그 경우 고객이 카드를 다시 등록한다.
- 관리자 회원 API와 결제 API 응답에서는 비밀번호 해시, 빌링키, 결제키를 제거한다. 로그에는 키 원문을 남기지 않는다.
- 관리자 결제 시도 API의 select에는 복구용 빌링키가 없다.
- 복구에 성공하면 암호문 컬럼을 비운다.
- 복구용 암호문은 발급 시각부터 7일만 보관한다. 기간이 지나면 암호문만 비우고 `BILLING_KEY_RECOVERY_EXPIRED` 를 남긴다. 결제 시도 원장은 삭제하지 않는다.
- 회원 탈퇴로 User가 삭제되면 결제 시도 기록은 함께 삭제된다. 시도 행의 복구용 빌링키도 그때 없어진다. 결제 원장, 취소 원장, 환불 신청은 삭제하지 않고 `userId` 만 끊는다. 이메일·이름은 `CommerceRetentionSubject` 암호문으로만 남긴다. 계약 스냅샷에는 빌링키를 넣지 않는다. 불만·분쟁 문구는 3년, 계약·결제·청약철회 기록은 5년 뒤 `purge-withdrawn-accounts` 크론이 지운다. 보존 기한이 없는 기존 회원 원장은 이 삭제 대상이 아니다. 재가입은 새 계정이므로 이전 구독과 자동결제를 되돌리지 않는다.
- 암호화 키가 없으면 평문을 저장하지 않고 `BILLING_KEY_NOT_STORED` 로 남긴다.
- DB 연결 자체가 실패하면 암호문도 남길 수 없다. 토스는 발급된 빌링키를 다시 조회하지 않으므로 그 키는 복구하지 못한다. 로그에는 오류 이름만 남기고 빌링키는 남기지 않는다.

## 해지와 환불

해지 예약은 다음 결제일까지 유료 권한을 유지한다. 그 시각이 지나면 추가 결제 없이 FREE로 바꾸고, 유료 사용량은 무료 회원 기준 5,000에 맞춘다. 관리자 직접 지급과 구매 사용량은 그 전환에서 빼지 않는다. Stripe 구독이 남아 있으면 이 전환을 건너뛰고 Stripe 이벤트가 기간을 관리한다. 결제일 없는 관리자 부여와 이용권은 대상이 아니다.

토스 취소는 프록시의 `cancel`, `lookup_payment`, `delete_billing_key`만 사용한다. 최초 승인 원장의 금액은 덮어쓰지 않고 `PaymentCancellation`에 취소 금액을 쌓는다. 취소 멱등키는 환불 신청 ID 하나당 하나다. 같은 신청의 재시도는 그 키를 다시 쓴다. 추가 부분 환불은 새 환불 신청이다.

부분 환불 금액은 관리자가 입력한다. 이용을 유지하면 플랜과 기간을 두고 보류 사용량을 한 번만 복구한다. 정기결제는 중단하거나, 고객 동의를 확인한 뒤에만 유지한다. 이용을 종료하거나 전액 환불하면, 그 결제가 현재 구독을 만든 경우에만 FREE와 무료 사용량으로 바꾼다. 더 최근의 정상 결제나 Stripe 구독은 종료하지 않는다.

## 카드 등록 콜백 주소

성공·실패 화면은 `authKey`, `customerKey`, 오류 원문을 읽은 뒤 주소에서 지운다. 이후 화면 이동의 Referer와 애플리케이션 로그에는 그 값을 남기지 않는다.

최초 콜백 요청의 주소는 브라우저가 서버에 도착하는 순간 플랫폼 접근 로그에 남는다. 애플리케이션 코드는 그 기록을 지울 수 없다. 토스 카드 인증이 GET 쿼리로 돌아오는 한 이 첫 줄은 남는다.

## 격리 DB

결제 기능 개발 중에는 운영 DB와 주문연동용 테스트 DB를 변경하지 않는다. 배포 직전 현황 확인은 대상을 확인한 읽기 전용 조회만 허용한다. 운영 마이그레이션은 백업과 별도 승인 후에만 적용한다.

로컬 PostgreSQL:

1. PostgreSQL 16을 설치한다.
2. `createdb excload_payment_test`
3. 운영 덤프를 넣지 않는다. 결제 브랜치에서 `DATABASE_URL` 과 `DIRECT_URL` 을 `postgresql://localhost:5432/excload_payment_test` 로 두고 `npx prisma migrate deploy` 를 실행한다.

별도 Supabase 프로젝트:

1. https://supabase.com/dashboard 에서 New project를 만든다. 기존 운영 프로젝트와 주문연동 테스트 프로젝트를 고르지 않는다.
2. Project Settings → Database → Connection string에서 URI를 복사한다.
3. 결제 브랜치의 로컬 환경에만 그 주소를 넣는다. Vercel Preview에 넣기 전에는 이 문서의 배포 확인을 끝낸다.

## Vercel 배포와 마이그레이션

저장소에는 GitHub Actions 배포 워크플로가 없다. `vercel.json` 에는 Cron만 있다. Preview 배포는 Vercel이 GitHub에 연결되어 있으면 브랜치 push 때 대시보드 설정대로 시작된다. 이 단계에서는 push하지 않는다.

push 전에 확인할 곳:

1. Vercel → excload → Settings → Git. Production Branch와 Preview가 어떤 브랜치를 빌드하는지 본다.
2. Settings → Build and Deployment → Build Command. `npm run build:vercel` 또는 `prisma migrate deploy` 가 있으면, 그 환경의 `DATABASE_URL` 로 마이그레이션이 나갈 수 있다.
3. Settings → Environment Variables. Production, Preview, Development 각각에서 `DATABASE_URL`, `DIRECT_URL` 을 연다. 세 환경의 호스트가 같으면 Preview 빌드가 운영 DB를 볼 수 있다. 값은 이 문서에 적지 않는다.
4. 결제 브랜치를 push하기 전에 Preview의 DB 주소를 새 테스트 프로젝트로 바꾸거나, Ignored Build Step으로 이 브랜치 빌드를 건너뛴다.
5. 운영 마이그레이션은 백업 뒤 Production에만 `PRISMA_MIGRATE_DEPLOY=yes` 와 `CONFIRM_PRODUCTION_MIGRATE=yes` 를 넣고 배포한다. 배포가 끝나면 두 값을 지운다.

## Lightsail 설치 순서

대상은 `54.180.45.46` 이다. 아래는 승인 후에 실행할 명령이다. 이번 단계에서는 실행하지 않는다.

```bash
ssh ubuntu@54.180.45.46
systemctl is-active excload-coupang-proxy
sudo ss -ltnp | awk 'NR==1 || /:8787|:8788/'
sudo cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-$(date +%Y%m%d%H%M%S)
sudo cp /etc/excload-coupang-proxy.env /etc/excload-coupang-proxy.env.bak-$(date +%Y%m%d%H%M%S) 2>/dev/null || true
```

8788이 비어 있고 쿠팡 프록시가 active인 것만 확인하고 저장소를 받는다.

```bash
CONFIRM_TOSS_PROXY_INSTALL=yes sudo -E bash scripts/toss-proxy/install.sh
sudo chown root:ubuntu /etc/excload-toss-proxy.env
sudo chmod 600 /etc/excload-toss-proxy.env
sudo nano /etc/excload-toss-proxy.env
```

환경 파일에는 테스트 HMAC과 테스트 시크릿만 넣는다. `TOSS_PROXY_ALLOW_LIVE=false` 로 둔다. 라이브 키는 넣지 않는다.

```bash
sudo install -d -m 700 -o ubuntu -g ubuntu /var/lib/excload-toss-proxy
sudo touch /var/lib/excload-toss-proxy/nonces.json
sudo chown ubuntu:ubuntu /var/lib/excload-toss-proxy/nonces.json
sudo chmod 600 /var/lib/excload-toss-proxy/nonces.json
stat -c '%a %U %n' /etc/excload-toss-proxy.env /var/lib/excload-toss-proxy /var/lib/excload-toss-proxy/nonces.json
```

Caddyfile 끝에 `services/toss-proxy/Caddyfile.snippet` 의 `pay-proxy.excload.com` 블록만 붙인다. 쿠팡 블록은 수정하지 않는다.

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo systemctl enable --now excload-toss-proxy
systemctl is-active excload-toss-proxy excload-coupang-proxy
curl -sS http://127.0.0.1:8788/healthz
```

DNS는 도메인 관리 화면에서 A 레코드 `pay-proxy.excload.com` → `54.180.45.46` 을 추가한다. 기존 `coupang-proxy` 레코드는 수정하지 않는다. 인증서는 Caddy가 해당 호스트로 HTTP-01을 끝내면 발급된다. 외부 확인은 `curl -sS https://pay-proxy.excload.com/healthz` 이며 `service` 가 `toss-proxy`, `liveEnabled` 가 false 여야 한다.

주문연동 확인은 쿠팡 프록시가 active이고 8787이 그대로인지, 그리고 기존 주문 조회가 프록시를 통해 열리는지로 본다.

롤백:

```bash
CONFIRM_TOSS_PROXY_ROLLBACK=yes sudo -E bash scripts/toss-proxy/rollback.sh
sudo cp /etc/caddy/Caddyfile.bak-시각 /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
systemctl is-active excload-coupang-proxy
```

## 시크릿 키 교체

현재 라이브 시크릿이 있을 수 있는 위치는 Vercel Production의 `TOSS_SECRET_KEY`, 과거 Production 배포의 환경 스냅샷, 그리고 로컬 운영용 env 파일이다. 저장소에는 라이브 시크릿을 커밋하지 않는다. 테스트 키와 라이브 키는 이름과 저장 위치를 나눈다.

1. 결제 프록시의 `TOSS_PROXY_ALLOW_LIVE` 를 false로 두고 라이브 결제를 멈춘다.
2. 토스 개발자센터에서 라이브 시크릿을 재발급한다. 이전 키는 아직 폐기하지 않는다.
3. 새 라이브 시크릿과 라이브 HMAC은 `/etc/excload-toss-proxy.env` 에만 넣는다. Vercel에는 넣지 않는다.
4. Vercel → Settings → Environment Variables에서 Production의 `TOSS_SECRET_KEY` 를 삭제한다. Preview와 Development에 같은 이름이 있으면 함께 삭제한다.
5. 환경변수 삭제는 이미 만들어진 배포의 스냅샷을 지우지 않는다. Production을 새 배포로 올리고, Deployments에서 이전 배포를 Promote하지 않는다. 이전 배포를 즉시 롤백 대상으로 쓰지 않는다.
6. 새 프록시로 카드 등록 한 건이 `54.180.45.46` 에서 통과한 뒤 토스에서 이전 라이브 키를 폐기한다.
7. 토스 IP 허용 목록은 `54.180.45.46` 만 유지한다.
8. 폐기 전에는 `TOSS_PROXY_ALLOW_LIVE=false` 를 유지한다. 활성화는 프록시 env에만 새 키가 들어간 뒤 `true` 로 바꾼다.
