#!/usr/bin/env bash
# 2026-12-17: places the issues filed since 12-01 on project 9 (status, priority, area, from
# their labels), and moves the two closed ones (#6, #40) to Done. Reruns are harmless: each
# edit sets a value, it does not add one.
set -euo pipefail

P=PVT_kwHOEksGhs4BtEmH
STATUS=PVTSSF_lAHOEksGhs4BtEmHzhrPwSY
PRIO=PVTSSF_lAHOEksGhs4BtEmHzhrQA4A
AREA=PVTSSF_lAHOEksGhs4BtEmHzhrQA4o

declare -A S=([Backlog]=1ec6d9e1 [Ready]=f52e7417 [Done]=61cc3ad6)
declare -A PR=([P0]=ab425240 [P1]=43578f52 [P2]=b01584c8)
declare -A A=([Engine]=760f226e [Server]=77396414 [Web]=d0bb7768 [Kit]=56ce86cf)

set_one() { gh project item-edit --project-id "$P" --id "$1" --field-id "$2" --single-select-option-id "$3" >/dev/null; }

# item id, status, priority (or -), area (or -), issue number for the log
while read -r item status prio area n; do
  set_one "$item" "$STATUS" "${S[$status]}"
  [ "$prio" = - ] || set_one "$item" "$PRIO" "${PR[$prio]}"
  [ "$area" = - ] || set_one "$item" "$AREA" "${A[$area]}"
  echo "#$n: $status $prio $area"
done <<'EOF'
PVTI_lAHOEksGhs4BtEmHzhLkdVo Done - - 6
PVTI_lAHOEksGhs4BtEmHzhRh5Hc Done P1 Engine 40
PVTI_lAHOEksGhs4BtEmHzhNa-bY Backlog P2 Kit 31
PVTI_lAHOEksGhs4BtEmHzhRh5Es Ready P0 Engine 39
PVTI_lAHOEksGhs4BtEmHzhSRjK0 Ready P1 Engine 48
PVTI_lAHOEksGhs4BtEmHzhSRjMo Backlog P1 Web 49
PVTI_lAHOEksGhs4BtEmHzhSRjNM Backlog P1 Engine 50
PVTI_lAHOEksGhs4BtEmHzhSTMTE Backlog P2 Engine 51
PVTI_lAHOEksGhs4BtEmHzhSTMUk Backlog P2 Engine 52
PVTI_lAHOEksGhs4BtEmHzhSTMVQ Backlog P2 Engine 53
PVTI_lAHOEksGhs4BtEmHzhSTMWM Backlog P1 Engine 54
PVTI_lAHOEksGhs4BtEmHzhSTMYE Backlog P2 Engine 55
PVTI_lAHOEksGhs4BtEmHzhSTMYs Backlog P2 Engine 56
PVTI_lAHOEksGhs4BtEmHzhSTMZM Backlog P1 Engine 57
EOF
