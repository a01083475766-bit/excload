#!/usr/bin/env bash
# 결제 프록시 설치. 주문연동 프록시 파일·서비스는 건드리지 않는다.
# 운영 서버에서는 별도 승인 후에만 실행한다.
set -euo pipefail

if [[ "${CONFIRM_TOSS_PROXY_INSTALL:-}" != "yes" ]]; then
  echo "CONFIRM_TOSS_PROXY_INSTALL=yes 가 없어 설치를 중단합니다."
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="$ROOT/services/toss-proxy"
if ! id excload-toss >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin --user-group excload-toss
fi
install -d -m 700 -o excload-toss -g excload-toss /var/lib/excload-toss-proxy
install -d -m 755 -o root -g root /opt/excload-toss-proxy
install -m 644 "$SRC/server.mjs" /opt/excload-toss-proxy/server.mjs
if [[ ! -f /etc/excload-toss-proxy.env ]]; then
  install -m 600 -o root -g root "$SRC/toss-proxy.env.example" /etc/excload-toss-proxy.env
  echo "환경 파일을 만들었으니 값을 채운 뒤 서비스를 시작하세요: /etc/excload-toss-proxy.env"
fi
install -m 644 "$SRC/excload-toss-proxy.service.example" /etc/systemd/system/excload-toss-proxy.service
systemctl daemon-reload
echo "Caddy 에는 services/toss-proxy/Caddyfile.snippet 만 추가하세요. 기존 사이트 블록은 바꾸지 않습니다."
echo "값 확인 후: sudo systemctl enable --now excload-toss-proxy"
echo "주문연동 서비스 상태:"
systemctl is-active excload-coupang-proxy || true
