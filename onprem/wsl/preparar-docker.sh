#!/bin/bash
# Prepara la distro WSL OnPremDocker con Docker Engine (sin Docker Desktop). Idempotente. Correr como root:
#   wsl -d OnPremDocker -u root -- bash /mnt/c/JRM-OnPrem/app/onprem/wsl/preparar-docker.sh
# Los datos de Docker quedan en ext4 dentro de la distro (/var/lib/docker), nunca en /mnt/c.
set -euo pipefail

cat > /etc/wsl.conf <<'EOF'
[boot]
systemd=true
[user]
default=root
[interop]
appendWindowsPath=false
[network]
hostname=onpremdocker
EOF

export DEBIAN_FRONTEND=noninteractive
# Se mira el paquete y no `command -v docker`: con el PATH de Windows aparece el docker.exe de Docker Desktop.
if ! dpkg -s docker-ce >/dev/null 2>&1; then
  apt-get update -q
  apt-get install -y -q ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
# Sin actualizaciones automáticas de Docker en horario laboral (reiniciarían dockerd y Supabase).
apt-mark hold docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null

mkdir -p /etc/docker
cat > /etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "live-restore": true
}
EOF
systemctl enable docker containerd >/dev/null 2>&1 || true
echo "PREPARAR_OK $(docker --version)"
