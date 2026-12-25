#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Full backup of the QIDI Q2 printer (rootfs tar + raw boot partitions + metadata).
# Run on the host (needs sshpass + ssh). The printer SSH/sudo password MUST be
# supplied via PRINTER_PW in the environment; it is never defaulted, never put
# Set MODE=metadata for a fast metadata+partition-table only smoke test.
# on a command line (sshpass -e reads SSHPASS), and is fed to sudo on stdin.
# Host keys use the normal known_hosts store (accept-new = TOFU, no disabling).
set -euo pipefail
umask 077

PRINTER="${PRINTER:-}"
STAMP="${STAMP:-$(date -u +%Y%m%d-%H%M)}"
OUT="${OUT:-$HOME/backups/qidi-q2/$STAMP}"

if [ -z "${PRINTER_PW:-}" ]; then
  echo "PRINTER_PW is required (export PRINTER_PW='...' before running)" >&2
  exit 2
fi
if [ -z "$PRINTER" ]; then
  echo "PRINTER is required (export PRINTER=<printer address>)" >&2
  exit 2
fi
command -v sshpass >/dev/null || { echo "sshpass is required" >&2; exit 1; }
export SSHPASS="$PRINTER_PW"
SSHOPT=(-o StrictHostKeyChecking=accept-new -o ServerAliveInterval=15)
ssh_() { sshpass -e ssh "${SSHOPT[@]}" "mks@$PRINTER" "$@"; }
# sudo on the printer wants the password on stdin; never embed it in the remote command
sudo_() { printf '%s\n' "$PRINTER_PW" | sshpass -e ssh "${SSHOPT[@]}" "mks@$PRINTER" "sudo -S -p '' $*"; }

# Detect the eMMC block device (device name varies by boot/enumeration).
# Override with EMMC=mmcblk0 if needed.
EMMC="${EMMC:-}"
if [ -z "$EMMC" ]; then
  ROOT_SRC=$(ssh_ "findmnt -n -o SOURCE / 2>/dev/null || true" 2>/dev/null | tr -d '\r')
  case "$ROOT_SRC" in
    /dev/mmcblk[0-9]*) EMMC=$(printf '%s' "$ROOT_SRC" | sed -E 's#^/dev/(mmcblk[0-9]+).*#\1#') ;;
  esac
fi
if [ -z "$EMMC" ]; then
  echo "Could not detect eMMC device (set EMMC=mmcblkX)" >&2
  exit 1
fi
echo "== eMMC device: /dev/$EMMC"

mkdir -p "$OUT"
echo "== backup to $OUT"

INCOMPLETE=""

echo "== metadata"
{
  echo "# QIDI Q2 backup metadata  $(date -u +%FT%TZ)  host=$(hostname)"
  sudo_ "sh -c 'iso=\$(grep -aE \"Add (QD|Q2|KLP)\" /home/qidi/iso_version.txt | tail -n1); echo firmware_iso_last_line=\$iso; echo ---; cat /proc/cmdline; echo ---; lsblk -o NAME,SIZE,FSTYPE,LABEL,MOUNTPOINT,UUID; echo ---; fdisk -l /dev/$EMMC 2>/dev/null; echo ---; blkid; echo ---; cat /etc/fstab; echo ---; uname -a; echo ---; systemctl list-units --type=service --state=running --no-pager --no-legend; echo ---; dpkg-query -W -f=\"\${Package} \${Version}\n\" | sort'"
} > "$OUT/metadata.txt" 2>&1 || { echo "metadata (partial)" >> "$OUT/metadata.txt"; INCOMPLETE="$INCOMPLETE metadata"; }

echo "== partition table"
sudo_ "sfdisk -d /dev/$EMMC" > "$OUT/$EMMC.sfdisk" || true
if [ ! -s "$OUT/$EMMC.sfdisk" ]; then
  echo "[WARN] partition table NOT saved ($EMMC.sfdisk is empty)" >&2
  INCOMPLETE="$INCOMPLETE partition-table"
fi

finish() {
  if [ -n "$INCOMPLETE" ]; then
    echo "[ERROR] backup is INCOMPLETE, missing:$INCOMPLETE" >&2
    exit 3
  fi
}

if [ "${MODE:-full}" = "metadata" ]; then
  echo "== checksums (metadata-only)"
  ( cd "$OUT" && sha256sum metadata.txt "$EMMC.sfdisk" > SHA256SUMS )
  du -sh "$OUT"; ls -l "$OUT"
  finish
  echo "[OK] metadata-only backup complete (MODE=metadata)"
  exit 0
fi

echo "== raw boot partitions"
for p in "${EMMC}p1" "${EMMC}p2" "${EMMC}p3" "${EMMC}p4" "${EMMC}p5" "${EMMC}boot0" "${EMMC}boot1"; do
  echo "  $p"
  sudo_ "dd if=/dev/$p bs=1M status=none" | gzip -1 > "$OUT/$p.img.gz"
done

echo "== root filesystem (tar over ssh, gzip -1 on the host)"
# Printer CPU is the bottleneck (4 slow cores): tar uncompressed on the printer,
# compress locally. Excludes kernel pseudo-filesystems and volatile data.
# tar exits 1 on "file changed as we read it" (normal for a live rootfs); any
# other status is fatal. sudo also exits 1, so the content is checked as well.
TARLOG="$OUT/rootfs.stderr.log"
rc=0
printf '%s\n' "$PRINTER_PW" | sshpass -e ssh "${SSHOPT[@]}" "mks@$PRINTER" "sudo -S -p '' nice -n 19 ionice -c2 -n7 tar --numeric-owner --xattrs --acls -cf - --one-file-system \
    --exclude=/proc --exclude=/sys --exclude=/dev --exclude=/run --exclude=/tmp \
    --exclude=/mnt --exclude=/media --exclude=/lost+found \
    --exclude=/var/cache/apt/archives --exclude=/var/tmp /" 2> "$TARLOG" \
  | gzip -1 > "$OUT/rootfs.tar.gz" || rc=$?
if [ "$rc" -gt 1 ]; then
  tail -n 20 "$TARLOG" >&2
  echo "root filesystem backup failed (status $rc, log: $TARLOG)" >&2
  exit 1
fi
[ "$rc" -eq 0 ] || echo "   tar status 1: files changed while reading (normal on a live filesystem)"
gzip -t "$OUT/rootfs.tar.gz" || { echo "rootfs.tar.gz is corrupt" >&2; exit 1; }
tar -tzf "$OUT/rootfs.tar.gz" \
  | awk '$0 == "etc/fstab" { ok = 1 } END { print "   entries:", NR; exit !ok }' || {
    tail -n 20 "$TARLOG" >&2
    echo "rootfs.tar.gz has no etc/fstab: the root filesystem was not captured" >&2
    exit 1
  }

echo "== checksums"
( cd "$OUT" && sha256sum ./*.gz ./*.sfdisk metadata.txt > SHA256SUMS )

cat > "$OUT/RESTORE.md" <<EOF
# QIDI Q2 full backup — $STAMP

Drive: eMMC /dev/$EMMC (29.1 GB). Layout recorded in $EMMC.sfdisk:
p1 2M (u-boot/SPL), p2 2M, p3 1M, p4 20M, p5 9M, p6 29.1G ext4 (root).

Contents:
  rootfs.tar.gz       full ext4 root filesystem (live snapshot, excludes pseudo-fs + apt cache)
  ${EMMC}p1..p5.img.gz raw boot partitions
  ${EMMC}boot0/1.img.gz raw eMMC boot partitions (4 MB each)
  $EMMC.sfdisk         partition table
  metadata.txt        firmware version, cmdline, fstab, blkid, package list
  SHA256SUMS

## A. eMMC attached to another Linux computer

Device names differ there. Find the eMMC with lsblk (29.1 GB) and replace
/dev/CHANGE_ME below: a wrong name overwrites another disk. Partition 6 is
${EMMC}p6 on the printer; it may show up under another name, e.g. sdb6.

  sudo fsck -f /dev/CHANGE_ME_partition6
  sudo mkdir -p /mnt/qidi-root
  sudo mount /dev/CHANGE_ME_partition6 /mnt/qidi-root
  mountpoint -q /mnt/qidi-root && sudo tar --numeric-owner --xattrs --acls -xzpf rootfs.tar.gz -C /mnt/qidi-root
  sudo umount /mnt/qidi-root

Only if they are damaged:
  partition table:  sudo sfdisk /dev/CHANGE_ME < $EMMC.sfdisk
  raw partition N:  zcat ${EMMC}pN.img.gz | sudo dd of=/dev/CHANGE_ME_partitionN bs=1M
  boot0/boot1:      zcat ${EMMC}bootN.img.gz | sudo dd of=/dev/CHANGE_ME_bootN bs=1M

## B. On the printer itself (fresh image, same partition table)

Copy rootfs.tar.gz to the printer, log in over SSH and run this ONLY in the
printer's shell. On any other computer it overwrites that computer's system.

  sudo tar --numeric-owner --xattrs --acls -xzpf rootfs.tar.gz -C / # printer only

Note: tar of a live rootfs can race with writes — stop klipper/moonraker/qidi-client
before a restore-critical backup if you want a fully quiesced image.
EOF

du -sh "$OUT"; ls -l "$OUT"
finish
