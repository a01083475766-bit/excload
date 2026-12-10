#!/usr/bin/env bash
# 결제 프록시만 내린다. 주문연동 프록시는 중지하지 않는다.
set -euo pipefail

if [[ "${CONFIRM_TOSS_PROXY_ROLLBACK:-}" != "yes" ]]; then
  echo "CONFIRM_TOSS_PROXY_ROLLBACK=yes 가 없어 롤백을 중단합니다."
  exit 1
fi

systemctl disable --now excload-toss-proxy || true
rm -f /etc/systemd/system/excload-toss-proxy.service
systemctl daemon-reload
echo "excload-toss-proxy 를 내렸습니다. /opt/excload-toss-proxy 와 env 파일은 남겨 둡니다."
echo "주문연동 서비스 상태:"
systemctl is-active excload-coupang-proxy || true
echo "Caddy 에서 pay-proxy.excload.com 블록만 제거한 뒤 reload 하세요."
