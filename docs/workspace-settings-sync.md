# 등록정보 동기화 (1단계)

기본값은 꺼져 있습니다. 주문 행, 미리보기, 원본 엑셀·스크린샷, 변환 내역은 이 기능으로 서버에 올리지 않습니다.

## 켜는 방법

두 값을 모두 `true`로 둔 뒤에만 동작합니다. 이 저장소에는 값을 넣지 않습니다.

- 서버: `WORKSPACE_SETTINGS_SYNC_ENABLED=true`
- 브라우저: `NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED=true`
- 암호 키: `EXCLOAD_WORKSPACE_SETTINGS_KEY`

키는 base64로 인코딩한 32바이트입니다. 쇼핑몰 연동 키 `EXCLOAD_INTEGRATION_ENCRYPTION_KEY`와 다른 값을 씁니다.

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

키가 없으면 API는 저장하지 않고 503을 반환합니다. 브라우저의 기존 localStorage는 지우지 않습니다.

## 암호화

- 알고리즘: AES-256-GCM
- 버전: `WORKSPACE_SETTINGS_KEY_VERSION` (현재 1)
- AAD: `workspace-setting:{userId}:{settingKey}`
- 사용자 ID나 설정 키를 바꿔 암호문을 옮기면 복호화되지 않습니다.
- 로그에는 본문, 키, 암호문을 남기지 않습니다.

## 키를 바꿀 때

1. 새 키를 만들고 버전 상수를 1 올립니다.
2. 이전 키로 읽히던 행은 버전이 달라 복호화에 실패합니다. 배포 전에 이전 키로 복호화하고 새 키로 다시 저장하는 일회성 스크립트를 로컬에서 실행합니다.
3. 스크립트에는 두 키를 환경변수로만 넣고, 출력에 본문을 찍지 않습니다.
4. 키를 잃으면 서버의 등록정보는 복구하지 못합니다. 각 브라우저의 localStorage에 남아 있는 값이 있으면 그 기기에서는 계속 보입니다. 서버 행을 지운 뒤 그 기기에서 다시 동기화하면 로컬 값이 올라갑니다.

## 롤백

환경변수 두 개를 제거하거나 `true`가 아니게 하면 화면은 다시 그 브라우저의 localStorage만 사용합니다. 테이블 데이터는 남아도 읽지 않습니다. 운영 적용 전이면 마이그레이션을 실행하지 않으면 됩니다.

다음 프로덕션 빌드 스크립트는 `prisma migrate deploy`를 포함합니다. 이 마이그레이션을 운영에 적용하지 않으려면 배포하지 않습니다.
