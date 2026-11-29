#!/usr/bin/env bash
# Studio Review installeren of bijwerken op een Ubuntu 24.04-server (als root). Zie LIVEGANG.md.
#
#   bash Review-tool-<versie>/deploy/installeer.sh review.studiobrutaal.nl
#
# Eerste keer: installeert Docker, zet de firewall (alleen SSH, 80 en 443), maakt de instellingen aan en
# start app + Caddy (HTTPS via Let's Encrypt). Daarna, met een nieuwe ZIP: zelfde opdracht = bijwerken.
# Gegevens (video's, database, back-ups) staan in Docker-volumes en blijven bij bijwerken staan.
set -euo pipefail

DOMAIN="${1:-}"
CONF_DIR=/etc/studio-review
CONF="$CONF_DIR/review.env"
HERE="$(cd "$(dirname "$0")" && pwd)"
COMPOSE=(docker compose -p studio-review -f "$HERE/compose.yaml" --env-file "$HERE/.env")

stop() { echo; echo "FOUT: $*" >&2; exit 1; }
stap() { echo; echo "==> $*"; }

[ "$(id -u)" = 0 ] || stop "Draai dit als root (log in met: ssh root@<ip-adres>)."
[ -f "$HERE/compose.yaml" ] || stop "compose.yaml niet gevonden naast dit script."
if [ -z "$DOMAIN" ] && [ -f "$CONF" ]; then DOMAIN="$(sed -n 's/^DOMAIN=//p' "$CONF")"; fi
[ -n "$DOMAIN" ] || stop "Geef het domein mee, bijvoorbeeld: bash deploy/installeer.sh review.studiobrutaal.nl"
[[ "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || stop "\"$DOMAIN\" is geen geldig domein (alleen kleine letters, cijfers, punten en streepjes)."

stap "Controle: wijst $DOMAIN naar deze server?"
DNS_IP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1 {print $1}' || true)"
if [ -z "$DNS_IP" ]; then
  stop "$DOMAIN bestaat nog niet in de DNS. Maak bij Mijndomein het A-record aan (zie LIVEGANG.md, stap 3) en wacht tot het werkt."
fi
if ! hostname -I | tr ' ' '\n' | grep -qx "$DNS_IP"; then
  stop "$DOMAIN wijst naar $DNS_IP, maar deze server heeft $(hostname -I | awk '{print $1}'). Pas het A-record aan of wacht tot de wijziging overal bekend is (kan tot een paar uur duren)."
fi
echo "OK: $DOMAIN → $DNS_IP"

stap "Docker"
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -q
  apt-get install -y -q ca-certificates curl
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || stop "Docker Compose ontbreekt na de installatie."
echo "OK: $(docker --version)"

stap "Firewall (alleen SSH, http en https)"
if command -v ufw >/dev/null 2>&1; then
  ufw allow OpenSSH >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw --force enable >/dev/null
  echo "OK: $(ufw status | head -1)"
else
  echo "ufw niet aanwezig; sla over (zet eventueel de firewall in het Hetzner-paneel)."
fi

stap "Instellingen ($CONF)"
mkdir -p "$CONF_DIR"
chmod 700 "$CONF_DIR"
if [ ! -f "$CONF" ]; then
  sed -e "s/^DOMAIN=.*/DOMAIN=$DOMAIN/" -e "s/^SETUP_TOKEN=.*/SETUP_TOKEN=$(openssl rand -hex 16)/" "$HERE/voorbeeld.env" > "$CONF"
  echo "Nieuw aangemaakt."
else
  sed -i "s/^DOMAIN=.*/DOMAIN=$DOMAIN/" "$CONF"
  echo "Bestaande instellingen gebruikt (bijwerken)."
fi
chmod 600 "$CONF"
cp "$CONF" "$HERE/.env"
chmod 600 "$HERE/.env"

stap "App bouwen en starten (eerste keer enkele minuten)"
"${COMPOSE[@]}" up -d --build --remove-orphans

stap "Wachten tot https://$DOMAIN bereikbaar is (certificaat aanvragen kan een minuut duren)"
ok=""
for _ in $(seq 1 60); do
  if curl -fsS --max-time 5 "https://$DOMAIN/api/health" 2>/dev/null | grep -q '"status":"ok"'; then ok=1; break; fi
  sleep 5
done
[ -n "$ok" ] || stop "https://$DOMAIN reageert nog niet. Bekijk de meldingen met: ${COMPOSE[*]} logs --tail 50"
echo "OK: $(curl -fsS "https://$DOMAIN/api/health" | sed 's/.*"label":"\([^"]*\)".*/Studio Review \1/')"

echo
echo "============================================================"
echo " Studio Review draait op https://$DOMAIN"
if curl -fsS "https://$DOMAIN/api/session" | grep -q '"needsSetup":true'; then
  echo
  echo " Maak nu het eerste (beheerders)account aan via deze link:"
  echo "   https://$DOMAIN/?setup=$(sed -n 's/^SETUP_TOKEN=//p' "$CONF")"
  echo " De link werkt maar één keer; daarna is de installatiepagina dicht."
fi
echo "============================================================"
